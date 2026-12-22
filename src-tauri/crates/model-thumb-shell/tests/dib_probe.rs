//! 诊断：**同一进程内**对"我们返回的 HBITMAP"做严格检查。
//!
//! `IShellItemImageFactory` 失败可能有三种原因，这个测试用来把它们分开：
//! 1. 位图格式不对（不是 32bpp DIB section）→ `GetObjectW` 能看出来；
//! 2. 位图没被正确填充（全透明/全黑）→ 逐像素取样能看出来；
//! 3. Shell 侧解析/加载问题 → 本测试不涉及，由 `shell_probe` 覆盖。
//!
//! 只在真机 Windows 上跑，属于排障用的专项测试。

#![cfg(windows)]

use std::path::PathBuf;

use model_thumb_core::{
    cache_key, image_file_name, meta_file_name, ThumbnailMeta, SCHEMA_VERSION, THUMBNAIL_SIZE,
};
use windows::core::{Interface, GUID, PCWSTR};
use windows::Win32::Foundation::S_OK;
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::PropertiesSystem::IInitializeWithFile;
use windows::Win32::UI::Shell::{IThumbnailProvider, SHGetKnownFolderPath, FOLDERID_Profile, WTS_ALPHATYPE};

const CLSID: GUID = GUID::from_u128(0x7d3b9c14_5f2a_4e6b_9c81_a2d4f0e6b713);
const SAMPLE_256: &[u8] = include_bytes!("fixtures/sample-256.png");

fn home_dir() -> PathBuf {
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Profile, Default::default(), None).unwrap();
        let text = raw.to_string().unwrap();
        CoTaskMemFree(Some(raw.as_ptr() as *const _));
        PathBuf::from(text)
    }
}

#[test]
fn 位图格式与像素内容诊断() {
    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);

        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = home_dir().join(format!(".mv-dibprobe-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let model = root.join("dib.glb");
        std::fs::write(&model, b"dib-probe-payload").unwrap();

        // 写缓存
        let cache = home_dir().join(".model-viewer").join("app").join("thumbs");
        std::fs::create_dir_all(&cache).unwrap();
        let model_path = model.to_string_lossy().into_owned();
        let key = cache_key(&model_path);
        let metadata = std::fs::metadata(&model).unwrap();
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

        // 取图
        let provider: IThumbnailProvider =
            CoCreateInstance(&CLSID, None, CLSCTX_INPROC_SERVER).expect("创建失败");
        let wide: Vec<u16> = model
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let init: IInitializeWithFile = provider.cast().expect("没有 IInitializeWithFile");
        init.Initialize(PCWSTR::from_raw(wide.as_ptr()), 0).expect("Initialize 失败");

        let mut hbitmap = HBITMAP::default();
        let mut alpha = WTS_ALPHATYPE::default();
        provider
            .GetThumbnail(THUMBNAIL_SIZE, &mut hbitmap, &mut alpha)
            .expect("GetThumbnail 失败");
        assert!(!hbitmap.is_invalid());
        println!("alpha type = {:?}", alpha);

        // --- 检查 1：位图结构（是否为 DIB section、位深多少）
        let mut bitmap = BITMAP::default();
        let copied = GetObjectW(
            hbitmap.into(),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bitmap as *mut _ as *mut core::ffi::c_void),
        );
        assert!(copied > 0, "GetObjectW 失败");
        println!(
            "位图: {}×{}  bmBitsPixel={}  bmPlanes={}  bmBits={:?}",
            bitmap.bmWidth, bitmap.bmHeight, bitmap.bmBitsPixel, bitmap.bmPlanes, bitmap.bmBits
        );
        assert_eq!(bitmap.bmWidth, 256, "宽度应为 256");
        assert_eq!(bitmap.bmBitsPixel, 32, "必须是 32bpp");
        assert!(
            !bitmap.bmBits.is_null(),
            "bmBits 为空 → 这不是 DIB section（Shell 会拒收 DDB）"
        );

        // --- 检查 2：像素内容（确认不是全透明/全黑）
        let dc: HDC = GetDC(None);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: 256,
                biHeight: -256,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pixels = vec![0u8; 256 * 256 * 4];
        // 第一次 GetDIBits 只查信息头（bits 传 None），确认格式后第二次才读像素。
        // 直接一步读像素时若 bmiHeader 被系统改写，写入长度可能与缓冲区不符 —— 实测会导致
        // 访问冲突（STATUS_ACCESS_VIOLATION），因此这里分两步，把缓冲区大小交给系统回填。
        let probe_lines = GetDIBits(dc, hbitmap, 0, 0, None, &mut info, DIB_RGB_COLORS);
        // 返回值是实现细节（本机会给 1），这里只关心它不改坏信息头
        assert!(probe_lines >= 0, "查询模式不应返回负值");
        assert_eq!(info.bmiHeader.biBitCount, 32, "系统识别出的位深应为 32");
        assert_eq!(info.bmiHeader.biWidth, 256);
        assert_eq!(info.bmiHeader.biHeight.abs(), 256);

        let lines = GetDIBits(
            dc,
            hbitmap,
            0,
            256,
            Some(pixels.as_mut_ptr() as *mut core::ffi::c_void),
            &mut info,
            DIB_RGB_COLORS,
        );
        ReleaseDC(None, dc);
        assert_eq!(lines, 256, "GetDIBits 读取行数不对");

        // 中心点（圆心在 128,128 附近）应当是不透明的橙色
        let center = (128 * 256 + 128) * 4;
        println!(
            "中心像素 BGRA = [{}, {}, {}, {}]",
            pixels[center],
            pixels[center + 1],
            pixels[center + 2],
            pixels[center + 3]
        );
        assert!(
            pixels[center + 3] > 128,
            "中心像素 alpha 过低（{}）→ 位图内容没有正确搬过来",
            pixels[center + 3]
        );
        // 角落应当是深色底（fillEllipse 之外的区域）
        let corner = 0;
        println!(
            "角落像素 BGRA = [{}, {}, {}, {}]",
            pixels[corner],
            pixels[corner + 1],
            pixels[corner + 2],
            pixels[corner + 3]
        );

        // 先放掉 provider / init 这两个 COM 引用，再删位图、再反初始化。
        // 顺序反了会让 WebView/Shell 的 COM 对象在 GDI 位图已释放后仍持有它（实测 ACCESS_VIOLATION）。
        drop(init);
        drop(provider);
        let _ = DeleteObject(hbitmap.into());

        std::fs::remove_dir_all(&root).ok();
        CoUninitialize();
    }
}
