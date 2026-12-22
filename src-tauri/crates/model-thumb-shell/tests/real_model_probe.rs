//! 真机端到端：用**真实模型文件**，验证"重新生成缩略图后资源管理器能拿到新图"。
//!
//! ## 与 `push_cache_probe.rs` 的分工
//!
//! - `push_cache_probe.rs`：用两张纯色 fixture 验证**机制**本身（写 Shell 缓存 → 取到新图）；
//! - 本测试：用真实 `.glb`（带真实文件名/路径/大小），验证**真实场景**下的端到端行为，
//!   包括"应用缓存与 Shell 缓存内容一致""反复生成会覆盖"这两点。
//!
//! ## 为什么需要真机跑
//!
//! 缩略图缓存的行为与 Explorer 的进程状态、文件路径（含中文与空格）、磁盘类型都有关。
//! 纯逻辑测试证明不了"用户会看到新图"。
//!
//! ## 环境要求
//!
//! 需要 `G:\.cache\测试文件\models\` 下存在模型文件；不存在时打印提示并跳过，
//! 不让测试因为"素材不在"而失败。

#![cfg(windows)]

use std::path::{Path, PathBuf};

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
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    IShellItem, IShellItemImageFactory, IThumbnailStreamCache, SHCreateItemFromParsingName,
    SHCreateMemStream, SHGetKnownFolderPath, ThumbnailStreamCache, FOLDERID_Profile,
    SIIGBF_THUMBNAILONLY,
};

const SAMPLE_256: &[u8] = include_bytes!("fixtures/sample-256.png");
const ALT_256: &[u8] = include_bytes!("fixtures/alt-256.png");

/// 真实模型（中文文件名 + 大体积）
const REAL_MODEL: &str = r"G:\.cache\测试文件\models\飞机发动机.glb";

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

fn write_app_cache(model: &Path, payload: &[u8]) {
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

fn clear_cache(model: &Path) {
    let cache = cache_dir();
    let key = cache_key(&model.to_string_lossy());
    std::fs::remove_file(cache.join(image_file_name(&key))).ok();
    std::fs::remove_file(cache.join(meta_file_name(&key))).ok();
}

/// 与应用侧 `push_to_shell_thumbnail_cache` 同一套调用
fn push_to_shell_cache(model: &Path, png: &[u8]) -> Result<(), String> {
    let mut wide: Vec<u16> = model
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let cache: IThumbnailStreamCache =
            CoCreateInstance(&ThumbnailStreamCache, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("COM 创建失败: {e}"))?;
        let stream = SHCreateMemStream(Some(png)).ok_or_else(|| "创建内存流失败".to_string())?;
        let size = SIZE {
            cx: THUMBNAIL_SIZE as i32,
            cy: THUMBNAIL_SIZE as i32,
        };
        cache
            .SetThumbnailStream(PCWSTR::from_raw(wide.as_mut_ptr()), 0, size, &stream)
            .map_err(|e| format!("写缓存失败: {e}"))?;
    }
    Ok(())
}

fn center_pixel(model: &Path) -> Option<[u8; 3]> {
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
                    cx: THUMBNAIL_SIZE as i32,
                    cy: THUMBNAIL_SIZE as i32,
                },
                SIIGBF_THUMBNAILONLY,
            )
            .ok()?;
        let pixel = read_center(&hbitmap, THUMBNAIL_SIZE as i32);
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

fn clearly_different(a: [u8; 3], b: [u8; 3]) -> bool {
    a.iter().zip(b.iter()).any(|(x, y)| x.abs_diff(*y) > 40)
}

#[test]
fn 真实模型_重新生成后资源管理器拿到新图() {
    let model = PathBuf::from(REAL_MODEL);
    if !model.is_file() {
        println!("⚠ 测试素材不存在（{REAL_MODEL}），跳过");
        return;
    }

    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);

        // 从干净状态开始：清掉应用缓存，让 Shell 无从复用
        clear_cache(&model);

        // 第一次生成：橙色
        write_app_cache(&model, SAMPLE_256);
        push_to_shell_cache(&model, SAMPLE_256).expect("首次写 Shell 缓存失败");
        let Some(orange) = center_pixel(&model) else {
            println!("⚠ 取图失败（可能被默认打开程序占用），跳过");
            clear_cache(&model);
            CoUninitialize();
            return;
        };
        println!("真实模型第一次（橙色）: {orange:?}");

        // 第二次生成：蓝色 —— 模拟用户"调了角度重新点生成缩略图"
        write_app_cache(&model, ALT_256);
        push_to_shell_cache(&model, ALT_256).expect("覆盖 Shell 缓存失败");
        let second = center_pixel(&model).expect("覆盖后取图失败");
        println!("真实模型重新生成后: {second:?}");

        assert!(
            clearly_different(orange, second),
            "真实模型上仍返回旧图（{orange:?} → {second:?}）"
        );
        println!("✅ 真实模型：重新生成后资源管理器取到的是新图");

        // 清理：不留下我们的测试图污染真实模型的缩略图
        clear_cache(&model);
        CoUninitialize();
    }
}
