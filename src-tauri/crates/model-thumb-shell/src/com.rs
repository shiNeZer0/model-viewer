//! COM 实现：`IThumbnailProvider` + `IInitializeWithFile` + `IClassFactory` + DLL 导出。
//!
//! ## 为什么实现 `IInitializeWithFile` 而不是 `IPersistFile`
//!
//! 资源管理器为**文件**取缩略图时按可用初始化接口依次尝试，最常用的是
//! `IInitializeWithFile`（直接把文件路径交给我们）。`IPersistFile::Load` 是更早的方案，
//! 部分宿主也会走它。两者都实现，覆盖度最高；`IInitializeWithStream` 刻意**不实现** ——
//! 它要求我们从流里读，而缓存查找本质上是"按路径算键"，拿到流反而要先落盘，没有意义。
//!
//! ## 崩溃边界
//!
//! 这个模块的代码会被加载进资源管理器的缩略图宿主进程。任何 panic 都会让资源管理器
//! 卡顿甚至重启，因此这里**没有任何 unwrap/expect**，所有失败路径都返回错误码，
//! 由资源管理器回退默认图标。

use std::path::PathBuf;

use windows::core::{
    implement, Interface, Ref, Result as WinResult, BOOL, GUID, HRESULT, PCWSTR,
};
use windows::Win32::Foundation::{
    CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_FAIL, E_NOINTERFACE, E_POINTER, S_OK,
};
use windows::Win32::Graphics::Gdi::{
    CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
};
use windows::Win32::Graphics::GdiPlus::{
    GdipBitmapLockBits, GdipBitmapUnlockBits, GdipCreateBitmapFromFile, GdipDisposeImage,
    GdipGetImageHeight, GdipGetImageWidth, GdiplusShutdown, GdiplusStartup, GdiplusStartupInput,
    BitmapData, GpBitmap, ImageLockModeRead, Ok as GdiplusOk, Rect,
};
use windows::Win32::System::Com::{CoTaskMemFree, IClassFactory, IClassFactory_Impl};
use windows::Win32::UI::Shell::PropertiesSystem::{IInitializeWithFile, IInitializeWithFile_Impl};
use windows::Win32::UI::Shell::{
    IThumbnailProvider, IThumbnailProvider_Impl, SHGetKnownFolderPath, FOLDERID_Profile,
    WTSAT_ARGB, WTS_ALPHATYPE,
};

use windows::core::IUnknown;

use crate::CLSID_THUMBNAIL_PROVIDER;

/// 从字节数组构造 GUID（与 lib.rs 里那份定义保持一致，避免两处手写字面量）
fn clsid() -> GUID {
    let b = CLSID_THUMBNAIL_PROVIDER;
    GUID::from_u128(u128::from_be_bytes(b))
}

/// 资源管理器要的位图：把缓存 PNG 读成 HBITMAP。
///
/// **必须返回 32bpp DIB section，不能返回 DDB。**
///
/// 这是实测出来的硬要求（真机 e2e 曾因此失败）：`IThumbnailProvider::GetThumbnail` 的调用方
/// 是 Shell 的缩略图管线，它要求 `HBITMAP` 是**设备无关位图（DIB section）**且带 alpha。
/// 用 `GdipCreateHBITMAPFromBitmap` 得到的是设备相关位图（DDB），Shell 会直接判为无效，
/// 表现在 `IShellItemImageFactory::GetImage` 返回 `WTS_E_FAILEDEXTRACTION`（0x8004B200）——
/// 而这个错误码同时也会出现在"根本没找到处理程序"的情形里，非常容易误判。
///
/// 因此流程是：GDI+ 解码 PNG → `CreateDIBSection` 申请 32bpp 顶朝下的 DIB →
/// 用 `GdipBitmapLockBits` 把 GDI+ 位图画进 DIB 的像素缓冲 → 返回该 DIB。
///
/// 自己解 PNG 再填 DIB 也能做，但要处理调色板/位深/alpha 预乘，任何一处错都只表现为
/// "图糊了/透明反了"；这里把"像素搬运"交给 GDI+，只手工控制 DIB 的格式。
fn png_to_hbitmap(path: &PathBuf) -> Option<HBITMAP> {
    let wide: Vec<u16> = path
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let mut token = 0usize;
        let input = GdiplusStartupInput {
            GdiplusVersion: 1,
            ..Default::default()
        };
        if GdiplusStartup(&mut token, &input, std::ptr::null_mut()) != GdiplusOk {
            return None;
        }

        let mut bitmap: *mut GpBitmap = std::ptr::null_mut();
        let loaded = GdipCreateBitmapFromFile(PCWSTR::from_raw(wide.as_ptr()), &mut bitmap);
        if loaded != GdiplusOk || bitmap.is_null() {
            GdiplusShutdown(token);
            return None;
        }

        let result = copy_to_dib(bitmap);

        GdipDisposeImage(bitmap as *mut _);
        GdiplusShutdown(token);
        result
    }
}

/// 把 GDI+ 位图搬进一块新建的 32bpp DIB section 并返回它的 HBITMAP。
///
/// 单独抽出来是为了让失败路径的清理集中在同一处：任何一步失败都必须
/// `DeleteObject` 掉已经创建的 DIB，否则缩略图宿主进程里会持续泄漏 GDI 句柄
/// （资源管理器会长时间驻留，泄漏几百次就可能耗尽 GDI 配额）。
unsafe fn copy_to_dib(bitmap: *mut GpBitmap) -> Option<HBITMAP> {
    unsafe {
        let mut width = 0u32;
        let mut height = 0u32;
        if GdipGetImageWidth(bitmap as *mut _, &mut width) != GdiplusOk
            || GdipGetImageHeight(bitmap as *mut _, &mut height) != GdiplusOk
            || width == 0
            || height == 0
        {
            return None;
        }

        // 32bpp 顶朝下（负高度）DIB：Shell 期望的格式，alpha 通道原样保留
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let Ok(hbitmap) = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0) else {
            return None;
        };
        if bits.is_null() {
            let _ = DeleteObject(hbitmap.into());
            return None;
        }

        // 把 GDI+ 位图按 32bppARGB 读出，再逐行拷进 DIB。
        // 用 LockBits 而不是 GetPixel：后者是逐像素 COM 调用，256×256 要 6 万多次，太慢。
        let rect = Rect {
            X: 0,
            Y: 0,
            Width: width as i32,
            Height: height as i32,
        };
        let mut data = BitmapData::default();
        // PixelFormat32bppARGB = 0x0026200A
        const PIXEL_FORMAT_32BPP_ARGB: i32 = 0x0026_200A;
        if GdipBitmapLockBits(
            bitmap,
            &rect,
            ImageLockModeRead.0 as u32,
            PIXEL_FORMAT_32BPP_ARGB,
            &mut data,
        ) != GdiplusOk
        {
            let _ = DeleteObject(hbitmap.into());
            return None;
        }

        // 按行拷：Stride 可能包含对齐填充，不能整块 memcpy
        let dst_stride = (width * 4) as usize;
        let src_stride = data.Stride.unsigned_abs() as usize;
        let src = data.Scan0 as *const u8;
        let dst = bits as *mut u8;
        for row in 0..height as usize {
            std::ptr::copy_nonoverlapping(
                src.add(row * src_stride),
                dst.add(row * dst_stride),
                dst_stride,
            );
        }

        let _ = GdipBitmapUnlockBits(bitmap, &mut data);
        Some(hbitmap)
    }
}

/// 给"Shell 到底有没有调用我们"留证据。
///
/// 为什么需要它：`IShellItemImageFactory::GetImage` 失败时统一返回 `WTS_E_FAILEDEXTRACTION`
/// （0x8004B200），而**无论**是我们的扩展返回失败、还是 Shell 根本没找到我们的扩展，
/// 拿到的都是同一个码。写一行临时记录就能把两种情形分开。
///
/// 仅 debug 构建生效（release 里整段被 `cfg` 摘掉，正式行为不往磁盘写任何东西）。
fn trace(stage: &str, detail: &str) {
    #[cfg(debug_assertions)]
    {
        // 写进用户主目录而不是 %TEMP%：Shell 可能把我们加载进 dllhost 代理进程，
        // 那个进程的 TEMP 未必与调用方一致，写进去就找不到证据了。
        let dir = home_dir()
            .map(|home| home.join(".model-viewer").join("app"))
            .unwrap_or_else(std::env::temp_dir);
        std::fs::create_dir_all(&dir).ok();
        let path = dir.join("thumb-trace.log");
        let line = format!("[pid {}] {stage} {detail}\n", std::process::id());
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
        {
            use std::io::Write;
            let _ = file.write_all(line.as_bytes());
        }
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = (stage, detail);
    }
}

/// 取用户主目录。
///
/// 用 `SHGetKnownFolderPath(FOLDERID_Profile)` 而不是 `USERPROFILE` 环境变量：
/// 环境变量在受限进程里可能为空或被改写，而这里必须与应用侧解析出**同一个**路径，
/// 否则就会出现"应用写进了 A，扩展去 B 里找"这种完全静默的失败。
fn home_dir() -> Option<PathBuf> {
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Profile, Default::default(), None).ok()?;
        let text = raw.to_string().ok()?;
        CoTaskMemFree(Some(raw.as_ptr() as *const _));
        let path = PathBuf::from(text);
        if path.as_os_str().is_empty() {
            None
        } else {
            Some(path)
        }
    }
}

/// 缩略图提供器实例。资源管理器每次请求新建一个，用完即释放。
#[implement(IThumbnailProvider, IInitializeWithFile)]
struct ThumbnailProvider {
    /// 由 `Initialize` 写入的模型路径。用 `Mutex` 是因为 COM 对象可能被跨线程 QI 使用。
    model_path: std::sync::Mutex<Option<String>>,
}

impl ThumbnailProvider {
    fn new() -> Self {
        Self {
            model_path: std::sync::Mutex::new(None),
        }
    }

    /// 解析出可用的缓存图片路径
    fn resolve(&self) -> Option<PathBuf> {
        let model_path = self.model_path.lock().ok()?.clone()?;
        let home = home_dir()?;
        let key = model_thumb_core::cache_key(&model_path);
        let identity = crate::cache::source_identity(std::path::Path::new(&model_path));
        match identity {
            Some(identity) => {
                let lookup = crate::cache::lookup_in_cache(
                    &crate::cache::thumbnail_dir(&home),
                    &model_path,
                    identity,
                );
                trace("resolve", &format!("key={key} home={:?} lookup={lookup:?}", home));
                match lookup {
                    // `Relinked` 是"用户移动/重命名了模型，按文件身份找回了旧路径的图"，
                    // 对调用方与命中等价 —— 这里若只认 `Hit`，回配就白做了
                    // （真机踩过：库里的 resolve_thumbnail 能命中，但资源管理器仍无图）。
                    crate::cache::Lookup::Hit(path) | crate::cache::Lookup::Relinked(path) => {
                        Some(path)
                    }
                    _ => None,
                }
            }
            None => {
                trace("resolve", &format!("key={key} source-identity-failed path={model_path}"));
                None
            }
        }
    }

}

impl IThumbnailProvider_Impl for ThumbnailProvider_Impl {
    fn GetThumbnail(
        &self,
        _cx: u32,
        phbmp: *mut HBITMAP,
        pdwalpha: *mut WTS_ALPHATYPE,
    ) -> WinResult<()> {
        if phbmp.is_null() || pdwalpha.is_null() {
            return Err(E_POINTER.into());
        }
        // SAFETY: 两个出参由资源管理器保证可写
        unsafe {
            *phbmp = HBITMAP::default();
            *pdwalpha = WTSAT_ARGB;
        }

        // 没有缓存 / 已过期：返回失败让资源管理器用系统默认图标。
        // 这里刻意不写日志文件：缩略图宿主进程里没有合适的日志位置，写文件反而引入 IO 风险。
        let Some(image) = self.resolve() else {
            trace("GetThumbnail", "miss");
            return Err(E_FAIL.into());
        };

        match png_to_hbitmap(&image) {
            Some(hbitmap) => {
                trace("GetThumbnail", "hit");
                unsafe { *phbmp = hbitmap };
                Ok(())
            }
            None => {
                trace("GetThumbnail", "gdiplus-failed");
                Err(E_FAIL.into())
            }
        }
    }
}

impl IInitializeWithFile_Impl for ThumbnailProvider_Impl {
    fn Initialize(&self, pszfilepath: &PCWSTR, _grfmode: u32) -> WinResult<()> {
        if pszfilepath.is_null() {
            return Err(E_POINTER.into());
        }
        let path = unsafe { pszfilepath.to_string() }.map_err(|_| E_FAIL)?;
        // 这里**不校验扩展名**。
        //
        // 早期版本在这里拒绝非 7 种模型后缀，实测是个缺陷：Shell 一旦 `Initialize` 失败，
        // 就会判定整个处理程序不可用并放弃（连 `GetThumbnail` 都不会调），
        // 于是"某扩展名没挂上我们的 shellex、却被别的路径复用同一实例"时会被无谓地拖垮。
        // 扩展名范围本来就由注册表（shellex 挂在哪几个扩展名上）决定，
        // 而"不是模型"的情况 `resolve_thumbnail` 内部还有一层 `is_supported_path` 兜底。
        let mut guard = self.model_path.lock().map_err(|_| E_FAIL)?;
        *guard = Some(path);
        trace("Initialize", "ok");
        Ok(())
    }
}

/// 类工厂：`DllGetClassObject` 返回它，资源管理器再据此创建实例。
#[implement(IClassFactory)]
struct ThumbnailClassFactory;

impl IClassFactory_Impl for ThumbnailClassFactory_Impl {
    fn CreateInstance(
        &self,
        punkouter: Ref<'_, IUnknown>,
        riid: *const GUID,
        ppvobject: *mut *mut core::ffi::c_void,
    ) -> WinResult<()> {
        if !punkouter.is_null() {
            // 不支持聚合：这是标准做法，宿主据此改为直接实例化
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        if riid.is_null() || ppvobject.is_null() {
            return Err(E_POINTER.into());
        }

        // 按宿主请求的接口返回实例（它可能先要 IInitializeWithFile，再 QI 到 IThumbnailProvider）
        let provider: IUnknown = {
            let thumb: IThumbnailProvider = ThumbnailProvider::new().into();
            thumb.cast()?
        };
        // QI 失败必须把失败码交回宿主：这里吞掉会得到一个"成功但空指针"的实例
        if unsafe { provider.query(riid, ppvobject) }.is_err() {
            return Err(E_NOINTERFACE.into());
        }
        Ok(())
    }

    fn LockServer(&self, _flock: BOOL) -> WinResult<()> {
        // 我们不在内存里持有任何需要保活的全局状态，无需真正实现锁定
        Ok(())
    }
}

/// COM 入口：注册表 `InprocServer32` 指向本 DLL 后，资源管理器通过它拿类工厂。
///
/// # Safety
/// 由 COM 调用；指针有效性由调用方保证。
#[no_mangle]
pub unsafe extern "system" fn DllGetClassObject(
    rclsid: *const GUID,
    riid: *const GUID,
    ppv: *mut *mut core::ffi::c_void,
) -> HRESULT {
    if rclsid.is_null() || riid.is_null() || ppv.is_null() {
        return E_POINTER;
    }
    unsafe {
        *ppv = std::ptr::null_mut();
        // 同一个 DLL 提供两个 CLSID：缩略图（抽屉小图）与预览窗格（右侧大图）。
        // 两者是不同接口，资源管理器分别按不同 IID 查找，因此不能共用一个 CLSID。
        let factory: IClassFactory = if *rclsid == clsid() {
            ThumbnailClassFactory.into()
        } else if *rclsid == crate::preview::preview_clsid() {
            crate::preview::class_factory()
        } else {
            return CLASS_E_CLASSNOTAVAILABLE;
        };
        // QI 失败时返回失败码（同时 *ppv 保持 null）：宿主据此判定"没有这个接口"，
        // 比返回 S_OK + 空指针更符合约定 —— 后者会让部分宿主直接解引用空指针
        if factory.query(riid, ppv).is_err() {
            return E_NOINTERFACE;
        }
        S_OK
    }
}

/// 本扩展不持有长期状态，随时可以随宿主进程卸载。
///
/// # Safety
/// 由 COM 调用，无参数依赖。
#[no_mangle]
pub unsafe extern "system" fn DllCanUnloadNow() -> HRESULT {
    // 始终返回"可卸载"：返回 S_FALSE 会让 DLL 常驻宿主进程，升级后旧版本反而更难被替换。
    S_OK
}
