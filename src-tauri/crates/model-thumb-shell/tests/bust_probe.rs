//! 实验：**找出哪一种刷新手段能真正让 Shell 丢弃缩略图缓存**。
//!
//! ## 背景
//!
//! 已实测确认：覆盖 `~/.model-viewer/app/thumbs/<key>.png` 之后，`IShellItemImageFactory`
//! 仍然返回**旧图**。原因是 Explorer 的 ThumbCache 以「源文件路径 + 修改时间 + 大小」为键，
//! 而我们改的是应用缓存目录里的 PNG，**源模型文件没动**，所以它认为缓存仍有效。
//!
//! ## 这个测试做什么
//!
//! 依次尝试几种"通知/失效"手段，每种都实测"覆盖后能否取到新图"，把结果打印出来。
//! 结论写进设计文档，并据此决定产品代码用哪一种。
//!
//! 手段清单：
//! A. `SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW)` —— 只发通知（当前产品代码的做法）
//! B. `SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSH)` —— 通知并要求立即刷新
//! C. 覆盖后**等一段时间**再取 —— 排除"缓存刷新是异步的"
//! D. 用**不同的请求尺寸**取 —— 判断是不是尺寸维度的缓存键
//!
//! 刻意**不采用**"改动源模型文件修改时间"这种做法：那会改动用户文件，
//! 与本项目"绝不改动用户模型目录"的硬约束冲突。

#![cfg(windows)]

use std::path::PathBuf;
use std::time::Duration;

use model_thumb_core::{
    cache_key, image_file_name, meta_file_name, ThumbnailMeta, SCHEMA_VERSION, THUMBNAIL_SIZE,
};
use windows::core::{Interface, PCWSTR};
use windows::Win32::Foundation::{SIZE, S_OK};
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, ReleaseDC, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HBITMAP,
};
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    IShellItem, IShellItemImageFactory, SHChangeNotify, SHCreateItemFromParsingName,
    SHGetKnownFolderPath, FOLDERID_Profile, SHCNE_ASSOCCHANGED, SHCNE_UPDATEITEM,
    SHCNE_UPDATEDIR, SHCNF_FLUSH, SHCNF_PATHW, SIIGBF_THUMBNAILONLY,
};

/// 橙色（sample-256.png 中心）
const SAMPLE_256: &[u8] = include_bytes!("fixtures/sample-256.png");
/// 纯蓝（alt-256.png 整张）
const ALT_256: &[u8] = include_bytes!("fixtures/alt-256.png");

fn home_dir() -> PathBuf {
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Profile, Default::default(), None).unwrap();
        let text = raw.to_string().unwrap();
        CoTaskMemFree(Some(raw.as_ptr() as *const _));
        PathBuf::from(text)
    }
}

fn cache_dir() -> PathBuf {
    home_dir().join(".model-viewer").join("app").join("thumbs")
}

fn write_cache(model: &PathBuf, payload: &[u8]) {
    let cache = cache_dir();
    std::fs::create_dir_all(&cache).unwrap();
    let model_path = model.to_string_lossy().into_owned();
    let key = cache_key(&model_path);
    let metadata = std::fs::metadata(model).unwrap();
    std::fs::write(cache.join(image_file_name(&key)), payload).unwrap();
    let meta = ThumbnailMeta {
        schema_version: SCHEMA_VERSION,
        source_path: model_path,
        source_size_bytes: metadata.len(),
        source_modified_ms: metadata
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64,
        generated_at_ms: 1_700_000_000_000,
        image_px: THUMBNAIL_SIZE,
    };
    std::fs::write(
        cache.join(meta_file_name(&key)),
        serde_json::to_vec(&meta).unwrap(),
    )
    .unwrap();
}

fn clear_cache(model: &PathBuf) {
    let cache = cache_dir();
    let key = cache_key(&model.to_string_lossy());
    std::fs::remove_file(cache.join(image_file_name(&key))).ok();
    std::fs::remove_file(cache.join(meta_file_name(&key))).ok();
}

/// 取缩略图中心像素（RGB）；`size` 可指定，用于测试"尺寸是否是缓存键的一部分"
fn center_pixel(model: &PathBuf, size: u32) -> Option<[u8; 3]> {
    unsafe {
        let wide: Vec<u16> = model
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let item: IShellItem =
            SHCreateItemFromParsingName(PCWSTR::from_raw(wide.as_ptr()), None).ok()?;
        let factory: IShellItemImageFactory = item.cast().ok()?;
        let hbitmap: HBITMAP = factory
            .GetImage(
                SIZE {
                    cx: size as i32,
                    cy: size as i32,
                },
                SIIGBF_THUMBNAILONLY,
            )
            .ok()?;
        let pixel = read_center(&hbitmap, size as i32);
        let _ = DeleteObject(hbitmap.into());
        pixel
    }
}

fn read_center(hbitmap: &HBITMAP, size: i32) -> Option<[u8; 3]> {
    unsafe {
        let dc = GetDC(None);
        if dc.is_invalid() {
            return None;
        }
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: size,
                biHeight: -size,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pixels = vec![0u8; (size * size * 4) as usize];
        let lines = GetDIBits(
            dc,
            *hbitmap,
            0,
            size as u32,
            Some(pixels.as_mut_ptr() as *mut core::ffi::c_void),
            &mut info,
            DIB_RGB_COLORS,
        );
        ReleaseDC(None, dc);
        if lines == 0 {
            return None;
        }
        let center = ((size / 2) * size + size / 2) as usize * 4;
        Some([pixels[center + 2], pixels[center + 1], pixels[center]])
    }
}

fn notify(source: &PathBuf, flags: windows::Win32::UI::Shell::SHCNF_FLAGS) {
    let mut wide: Vec<u16> = source
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        SHChangeNotify(
            SHCNE_UPDATEITEM,
            flags,
            Some(wide.as_mut_ptr() as *const core::ffi::c_void),
            None,
        );
    }
}

/// 发送任意 SHCNE 事件（UPDATEDIR / ASSOCCHANGED 等）
fn notify_event(
    target: &PathBuf,
    event: windows::Win32::UI::Shell::SHCNE_ID,
    flags: windows::Win32::UI::Shell::SHCNF_FLAGS,
) {
    let mut wide: Vec<u16> = target
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        SHChangeNotify(
            event,
            flags,
            Some(wide.as_mut_ptr() as *const core::ffi::c_void),
            None,
        );
    }
}

/// 诊断：用 `IThumbnailCache` + `WTS_FORCEEXTRACTION` 强制重新提取，验证扩展侧是否正常。
///
/// 这条只用于**定位问题在哪一层**：如果它能拿到新图，而 `IShellItemImageFactory`
/// （Explorer 取缩略图的实际入口）拿到旧图，就证明卡点在 Explorer 的展示缓存。
fn forced_extract(model: &PathBuf) -> Option<[u8; 3]> {
    use windows::Win32::UI::Shell::{
        ISharedBitmap, IThumbnailCache, WTS_CACHEFLAGS, WTS_FLAGS, WTS_THUMBNAILID,
    };

    unsafe {
        let wide: Vec<u16> = model
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let item: IShellItem =
            SHCreateItemFromParsingName(PCWSTR::from_raw(wide.as_ptr()), None).ok()?;

        // CLSID_ThumbnailCache = {F676C15D-596A-4CE2-8234-33996F445DB1}
        let cache: IThumbnailCache = windows::Win32::System::Com::CoCreateInstance(
            &windows::core::GUID::from_u128(0xf676c15d_596a_4ce2_8234_33996f445db1),
            None,
            windows::Win32::System::Com::CLSCTX_INPROC_SERVER,
        )
        .ok()?;

        let mut shared: Option<ISharedBitmap> = None;
        let mut out_flags = WTS_CACHEFLAGS::default();
        let mut id = WTS_THUMBNAILID::default();
        cache
            .GetThumbnail(
                &item,
                THUMBNAIL_SIZE,
                // WTS_FORCEEXTRACTION = 4：忽略缓存，重新调用处理程序
                WTS_FLAGS(4),
                Some(&mut shared),
                Some(&mut out_flags),
                Some(&mut id),
            )
            .ok()?;
        let shared = shared?;
        // 返回的位图由 ISharedBitmap 持有，这里只读像素、不 DeleteObject
        let hbitmap = shared.GetSharedBitmap().ok()?;
        read_center(&hbitmap, THUMBNAIL_SIZE as i32)
    }
}

fn clearly_different(a: [u8; 3], b: [u8; 3]) -> bool {
    a.iter().zip(b.iter()).any(|(x, y)| x.abs_diff(*y) > 40)
}

struct Fixture {
    root: PathBuf,
    model: PathBuf,
}

impl Fixture {
    fn new(tag: &str) -> Self {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = home_dir().join(format!(".mv-bust-{}-{tag}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let model = root.join(format!("{tag}.glb"));
        std::fs::write(&model, b"bust-probe-payload").unwrap();
        Self { root, model }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        clear_cache(&self.model);
        std::fs::remove_dir_all(&self.root).ok();
    }
}

#[test]
#[ignore = "排除性实验，记录\"哪些通知手段无效\"的证据；结论已定，默认不跑"]
fn 实验_哪种刷新手段能生效() {
    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);

        // ---- 基线：写入橙色，确认能取到
        let a = Fixture::new("a");
        write_cache(&a.model, SAMPLE_256);
        let orange = match center_pixel(&a.model, THUMBNAIL_SIZE) {
            Some(pixel) => pixel,
            None => {
                println!("⚠ 基线取图失败（默认打开程序占用？），实验跳过");
                CoUninitialize();
                return;
            }
        };
        println!("基线（橙色）: {orange:?}");

        // ---- 手段 A：只发 SHCNE_UPDATEITEM
        write_cache(&a.model, ALT_256);
        notify(&a.model, SHCNF_PATHW);
        let after_a = center_pixel(&a.model, THUMBNAIL_SIZE);
        println!("A. SHCNE_UPDATEITEM          → {after_a:?}");

        // ---- 手段 B：UPDATEITEM + SHCNF_FLUSH
        notify(&a.model, pathw_with_flush());
        let after_b = center_pixel(&a.model, THUMBNAIL_SIZE);
        println!("B. UPDATEITEM + SHCNF_FLUSH  → {after_b:?}");

        // ---- 手段 C：等待一段时间（排除异步刷新）
        std::thread::sleep(Duration::from_millis(1500));
        let after_c = center_pixel(&a.model, THUMBNAIL_SIZE);
        println!("C. 等待 1.5s 后               → {after_c:?}");

        // ---- 手段 D：换一个请求尺寸
        let after_d = center_pixel(&a.model, 96);
        println!("D. 换尺寸 96 取              → {after_d:?}");

        // ---- 对照：换一个**全新的模型路径**（无历史缓存）
        let b = Fixture::new("b");
        write_cache(&b.model, ALT_256);
        let fresh = center_pixel(&b.model, THUMBNAIL_SIZE);
        println!("对照. 全新路径取蓝图          → {fresh:?}");

        // ---- 手段 E：通知**父目录**已变更（UPDATEDIR）
        //
        // 这是最有希望的一种：Explorer 对目录的重新枚举通常会连带丢弃该目录下条目的缩略图，
        // 而且**不需要改动用户的模型文件**（只读地发一个"目录内容可能变了"的信号）。
        let parent = a.model.parent().unwrap().to_path_buf();
        notify_event(&parent, SHCNE_UPDATEDIR, pathw_with_flush());
        let after_e = center_pixel(&a.model, THUMBNAIL_SIZE);
        println!("E. UPDATEDIR(父目录)+FLUSH    → {after_e:?}");

        // ---- 手段 F：ASSOCCHANGED（最重的通知，会连带刷新关联与图标）
        notify_event(&parent, SHCNE_ASSOCCHANGED, pathw_with_flush());
        let after_f = center_pixel(&a.model, THUMBNAIL_SIZE);
        println!("F. ASSOCCHANGED+FLUSH        → {after_f:?}");

        // ---- 手段 G：用 IThumbnailCache 强制重新提取（WTS_FORCEEXTRACTION）
        //
        // 诊断用：如果这条路能拿到新图，就证明"扩展侧完全正常，卡点纯粹在 Explorer 的展示缓存"。
        let forced = forced_extract(&a.model);
        println!("G. 强制重新提取(WTS_FORCEEXTRACTION) → {forced:?}");

        // ---- 结论汇总
        let works_a = after_a.map(|p| clearly_different(orange, p)).unwrap_or(false);
        let works_b = after_b.map(|p| clearly_different(orange, p)).unwrap_or(false);
        let works_c = after_c.map(|p| clearly_different(orange, p)).unwrap_or(false);
        let works_d = after_d.map(|p| clearly_different(orange, p)).unwrap_or(false);
        let works_e = after_e.map(|p| clearly_different(orange, p)).unwrap_or(false);
        let works_f = after_f.map(|p| clearly_different(orange, p)).unwrap_or(false);
        let works_g = forced.map(|p| clearly_different(orange, p)).unwrap_or(false);
        println!("\n==== 结论 ====");
        println!("A 只发通知: {}", if works_a { "有效 ✅" } else { "无效 ❌" });
        println!("B 通知+FLUSH: {}", if works_b { "有效 ✅" } else { "无效 ❌" });
        println!("C 等待后: {}", if works_c { "有效 ✅" } else { "无效 ❌" });
        println!("D 换请求尺寸: {}", if works_d { "有效 ✅" } else { "无效 ❌" });
        println!("E UPDATEDIR(父目录): {}", if works_e { "有效 ✅" } else { "无效 ❌" });
        println!("F ASSOCCHANGED: {}", if works_f { "有效 ✅" } else { "无效 ❌" });
        println!(
            "G 强制重新提取: {}（只用于诊断，不代表资源管理器界面会刷新）",
            if works_g { "能拿到新图 ✅" } else { "拿不到新图 ❌" }
        );
        println!(
            "对照（全新路径）拿到蓝色: {}",
            if fresh.map(|p| clearly_different(orange, p)).unwrap_or(false) {
                "是（说明扩展本身工作正常，问题纯粹在 Explorer 缓存）"
            } else {
                "否（扩展侧可能也有问题）"
            }
        );

        CoUninitialize();
    }
}

/// `SHCNF_PATHW | SHCNF_FLUSH`
fn pathw_with_flush() -> windows::Win32::UI::Shell::SHCNF_FLAGS {
    windows::Win32::UI::Shell::SHCNF_FLAGS(SHCNF_PATHW.0 | SHCNF_FLUSH.0)
}
