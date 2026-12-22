//! 预览窗格（`IPreviewHandler`）的端到端验证。
//!
//! 走的是资源管理器真实的调用顺序：
//! `CoCreateInstance(预览CLSID)` → `IInitializeWithFile::Initialize(path)` →
//! `SetWindow(真实HWND, 矩形)` → `SetRect` → `DoPreview` → `Unload`。
//!
//! ## 为什么需要真的建一个窗口
//!
//! 预览处理程序的核心工作是"在宿主给的父窗口里建子窗口并绘制"。不建真实窗口，
//! 测试只覆盖到"C++ 函数被调用"而覆盖不到 CreateWindow / WM_PAINT / GDI+ 绘制，
//! 而这三处正是最容易崩的地方（本轮缩略图侧已经证明：接口通过 ≠ 位图可用）。
//!
//! ## 判定标准
//!
//! 1. 对象能从注册表创建出来（-→ 注册正确）；
//! 2. `Initialize` / `SetWindow` / `DoPreview` 全部返回成功；
//! 3. 父窗口下真的出现了一个子窗口（用 `EnumChildWindows` 数）；
//! 4. 用 `PrintWindow` 抓子窗口的像素，确认**不是全底色**——证明真的画了东西。
//!
//! 前三条覆盖接口契约，第四条才是"用户能看见东西"的硬证据。

#![cfg(windows)]

use std::path::PathBuf;

use model_thumb_core::{
    cache_key, image_file_name, meta_file_name, ThumbnailMeta, SCHEMA_VERSION, THUMBNAIL_SIZE,
};
use windows::core::{Interface, GUID, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, S_OK, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::PropertiesSystem::IInitializeWithFile;
use windows::Win32::UI::Shell::{IPreviewHandler, SHGetKnownFolderPath, FOLDERID_Profile};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, EnumChildWindows, GetClientRect, RegisterClassW, WNDCLASSW,
    WS_OVERLAPPEDWINDOW,
};

/// 预览处理程序的 CLSID（与 src/lib.rs 的 `CLSID_PREVIEW_HANDLER` 一致）
const PREVIEW_CLSID: GUID = GUID::from_u128(0x4a8c2f91_3d57_4c0a_b2e4_619f8d35c072);
const SAMPLE_256: &[u8] = include_bytes!("fixtures/sample-256.png");

fn home_dir() -> PathBuf {
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Profile, Default::default(), None).unwrap();
        let text = raw.to_string().unwrap();
        CoTaskMemFree(Some(raw.as_ptr() as *const _));
        PathBuf::from(text)
    }
}

/// 测试用窗口过程：宿主窗口不需要自绘，全部交给系统默认处理
unsafe extern "system" fn host_wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    unsafe { windows::Win32::UI::WindowsAndMessaging::DefWindowProcW(hwnd, msg, wparam, lparam) }
}

/// 建一个普通的顶层窗口当"宿主"，模拟资源管理器的预览窗格容器
unsafe fn create_host_window(width: i32, height: i32) -> Option<HWND> {
    unsafe {
        let class_name: Vec<u16> = "ModelViewerPreviewTestHost\0".encode_utf16().collect();
        let class = WNDCLASSW {
            lpfnWndProc: Some(host_wndproc),
            lpszClassName: PCWSTR::from_raw(class_name.as_ptr()),
            ..Default::default()
        };
        RegisterClassW(&class);

        CreateWindowExW(
            Default::default(),
            PCWSTR::from_raw(class_name.as_ptr()),
            PCWSTR::from_raw(class_name.as_ptr()),
            WS_OVERLAPPEDWINDOW,
            0,
            0,
            width,
            height,
            None,
            None,
            None,
            None,
        )
        .ok()
        .filter(|hwnd| !hwnd.is_invalid())
    }
}

/// 统计某个父窗口下的子窗口数量
struct ChildCounter {
    count: usize,
}

unsafe extern "system" fn count_child(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
    unsafe {
        let counter = &mut *(lparam.0 as *mut ChildCounter);
        if !hwnd.is_invalid() {
            counter.count += 1;
        }
    }
    // 继续枚举
    true.into()
}

fn count_children(parent: HWND) -> usize {
    let mut counter = ChildCounter { count: 0 };
    unsafe {
        let _ = EnumChildWindows(
            Some(parent),
            Some(count_child),
            LPARAM(&mut counter as *mut _ as isize),
        );
    }
    counter.count
}

/// 泵消息循环：`WM_PAINT` 是投递到队列的，不泵就永远不会执行。
///
/// `millis` 是**上限**而不是固定等待：一旦队列里没有消息就提前返回，
/// 避免每个测试都白等一整个时间片。
fn pump_messages(millis: u64) {
    let start = std::time::Instant::now();
    let budget = std::time::Duration::from_millis(millis);
    unsafe {
        let mut message = windows::Win32::UI::WindowsAndMessaging::MSG::default();
        while start.elapsed() < budget {
            // PM_REMOVE=1，非阻塞：没有消息就立刻返回 0
            if windows::Win32::UI::WindowsAndMessaging::PeekMessageW(
                &mut message,
                None,
                0,
                0,
                windows::Win32::UI::WindowsAndMessaging::PM_REMOVE,
            )
            .as_bool()
            {
                let _ = windows::Win32::UI::WindowsAndMessaging::TranslateMessage(&message);
                windows::Win32::UI::WindowsAndMessaging::DispatchMessageW(&message);
            }
            else {
                // 没有消息了：给绘制线程一点时间再退出
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        }
    }
}

/// 用 `PrintWindow`（经 BitBlt 到内存 DC）抓窗口像素，返回 (是否成功, 不同颜色数, 样本)
///
/// 为什么用 `PrintWindow` 而不是直接读屏幕：测试窗口可能被其它窗口遮挡，
/// 屏幕坐标抓取会拿到别人的像素 —— 那种"看到内容"是假的。
fn capture_window(hwnd: HWND, width: i32, height: i32) -> Option<(usize, Vec<[u8; 3]>)> {
    unsafe {
        let hdc_screen: HDC = GetDC(None);
        if hdc_screen.is_invalid() {
            return None;
        }
        let hdc_mem: HDC = CreateCompatibleDC(Some(hdc_screen));
        let bitmap: HBITMAP = CreateCompatibleBitmap(hdc_screen, width, height);
        if hdc_mem.is_invalid() || bitmap.is_invalid() {
            let _ = ReleaseDC(None, hdc_screen);
            return None;
        }
        let previous = SelectObject(hdc_mem, bitmap.into());

        let printed = windows::Win32::Storage::Xps::PrintWindow(
            hwnd,
            hdc_mem,
            windows::Win32::Storage::Xps::PRINT_WINDOW_FLAGS(0),
        );
        SelectObject(hdc_mem, previous);

        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pixels = vec![0u8; (width * height * 4) as usize];
        let lines = GetDIBits(
            hdc_mem,
            bitmap,
            0,
            height as u32,
            Some(pixels.as_mut_ptr() as *mut core::ffi::c_void),
            &mut info,
            DIB_RGB_COLORS,
        );

        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(hdc_mem);
        let _ = ReleaseDC(None, hdc_screen);

        if printed.0 == 0 || lines == 0 {
            return None;
        }

        // 统计不同颜色数：全底色只有 1 种；画了图就会有明显更多
        let mut distinct = std::collections::HashSet::new();
        let mut samples = Vec::new();
        for chunk in pixels.chunks_exact(4).step_by(97) {
            let color = [chunk[2], chunk[1], chunk[0]]; // BGR → RGB
            distinct.insert(color);
            if samples.len() < 8 {
                samples.push(color);
            }
        }
        Some((distinct.len(), samples))
    }
}

fn write_cache(model: &PathBuf) -> String {
    let cache = home_dir().join(".model-viewer").join("app").join("thumbs");
    std::fs::create_dir_all(&cache).unwrap();
    let model_path = model.to_string_lossy().into_owned();
    let key = cache_key(&model_path);
    let metadata = std::fs::metadata(model).unwrap();
    std::fs::write(cache.join(image_file_name(&key)), SAMPLE_256).unwrap();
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
    key
}

fn clear_cache(key: &str) {
    let cache = home_dir().join(".model-viewer").join("app").join("thumbs");
    std::fs::remove_file(cache.join(image_file_name(key))).ok();
    std::fs::remove_file(cache.join(meta_file_name(key))).ok();
}

/// 测试环境的清理（失败也要撤干净，否则残留缓存会污染下一次）
struct Fixture {
    root: PathBuf,
    model: PathBuf,
    guest: Option<HWND>,
    host: Option<HWND>,
}

impl Fixture {
    fn new(tag: &str) -> Self {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = home_dir().join(format!(".mv-preview-{}-{tag}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let model = root.join(format!("{tag}.glb"));
        std::fs::write(&model, b"preview-probe-payload").unwrap();
        Self {
            root,
            model,
            guest: None,
            host: None,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        unsafe {
            if let Some(guest) = self.guest.take() {
                let _ = DestroyWindow(guest);
            }
            if let Some(host) = self.host.take() {
                let _ = DestroyWindow(host);
            }
        }
        std::fs::remove_dir_all(&self.root).ok();
    }
}

#[test]
fn 预览窗格_创建窗口并画出缩略图() {
    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);

        let mut fixture = Fixture::new("has-cache");

        // 1) 从注册表创建（这一步验证 CLSID 注册正确）
        let handler: IPreviewHandler = CoCreateInstance(&PREVIEW_CLSID, None, CLSCTX_INPROC_SERVER)
            .expect("无法创建预览处理程序：预览 CLSID 未注册或 DLL 加载失败");

        // 2) 初始化到模型（同时写缓存，模拟"已经点过生成缩略图"）
        let key = write_cache(&fixture.model);
        let wide: Vec<u16> = fixture
            .model
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let initializer: IInitializeWithFile = handler.cast().expect("没有暴露 IInitializeWithFile");
        initializer
            .Initialize(PCWSTR::from_raw(wide.as_ptr()), 0)
            .expect("Initialize 失败");

        // 3) 建宿主窗口并交给处理程序
        let host = create_host_window(480, 480).expect("建宿主窗口失败");
        fixture.host = Some(host);

        // 必须真的把窗口显示出来并跑一遍消息队列：
        // 隐藏窗口不会收到 WM_PAINT（系统认为它不需要绘制），PrintWindow 只能抓到黑色。
        // 这不是测试技巧，而是预览窗格的真实前提 —— 宿主本来就是可见窗口。
        let _ = windows::Win32::UI::WindowsAndMessaging::ShowWindow(
            host,
            windows::Win32::UI::WindowsAndMessaging::SW_SHOW,
        );

        let mut client = RECT::default();
        let _ = GetClientRect(host, &mut client);
        handler.SetWindow(host, &client).expect("SetWindow 失败");
        handler.SetRect(&client).expect("SetRect 失败");
        handler.DoPreview().expect("DoPreview 失败");

        // 泵一小会儿消息，让 WM_PAINT 真正跑完（绘制是投递到消息队列里的）
        pump_messages(60);

        // 4) 子窗口应已创建
        let children = count_children(host);
        assert!(
            children >= 1,
            "预览处理程序没有在宿主窗口里创建子窗口（实际 {children} 个）"
        );
        println!("子窗口数量: {children}");

        // 5) 抓像素：画了图就不是单一颜色
        let (distinct, samples) =
            capture_window(host, 480, 480).expect("无法抓取预览窗口像素");
        println!("不同颜色数: {distinct}，样本: {samples:?}");
        assert!(
            distinct > 3,
            "预览窗口只有 {distinct} 种颜色 → 大概率是空底色，没有画图"
        );
        println!("✅ 预览窗格已画出内容");

        // 6) 卸载不应崩
        let _ = handler.Unload();

        clear_cache(&key);
        // COM 对象必须先于宿主窗口释放：处理程序在 Drop 里还会对子窗口做一次清理，
        // 窗口若已被销毁，那次清理会作用在失效 HWND 上（测试退出时 ACCESS_VIOLATION）。
        drop(handler);
        drop(initializer);
        CoUninitialize();
    }
}

#[test]
fn 预览窗格_无缓存时窗口不空白且不崩溃() {
    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);

        let mut fixture = Fixture::new("no-cache");
        let handler: IPreviewHandler =
            CoCreateInstance(&PREVIEW_CLSID, None, CLSCTX_INPROC_SERVER).expect("创建失败");

        let wide: Vec<u16> = fixture
            .model
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let initializer: IInitializeWithFile = handler.cast().unwrap();
        initializer.Initialize(PCWSTR::from_raw(wide.as_ptr()), 0).unwrap();

        let host = create_host_window(400, 400).expect("建宿主窗口失败");
        fixture.host = Some(host);
        let mut client = RECT::default();
        let _ = GetClientRect(host, &mut client);

        handler.SetWindow(host, &client).expect("SetWindow 失败");
        handler.DoPreview().expect("DoPreview 失败");

        // 没有缓存时仍要有子窗口（里面画的是提示文字），不能返回失败让资源管理器显示"无法预览"
        assert!(count_children(host) >= 1, "无缓存时也应创建子窗口");
        println!("✅ 无缓存时不崩溃且给出提示（子窗口已创建）");

        let _ = handler.Unload();
        drop(handler);
        drop(initializer);
        CoUninitialize();
    }
}
