//! 决定性问题：`SetThumbnailStream` 写入 256 之后，**不同请求尺寸**分别拿到什么？
//!
//! ## 为什么要问这个
//!
//! 真机上"重新生成缩略图后资源管理器不更新"仍然存在，而 `real_model_probe.rs`
//! （只测 256×256 一条路径）是通过的。二者唯一的差别就是**请求尺寸**：
//! - 我们的测试与 `push_to_shell_cache` 都按 256×256 写；
//! - 资源管理器实际按**图标尺寸**请求（大图标 96、超大 256、详情/预览更大）。
//!
//! 如果 Shell 缓存的键包含尺寸，那么只写 256 这一条记录，Explorer 按 96 请求时
//! 仍会读到旧的 96 那条 —— 表现就是"更新不起作用"。
//!
//! 这个测试把尺寸维度逐个打出来，用数据决定"是否需要按多个尺寸都写一遍"。

#![cfg(windows)]

use std::path::PathBuf;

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

/// 资源管理器/系统可能请求的尺寸：小图标 16 / 中 32 / 大 48 / 超大 96 / 巨 256 / 预览窗格更大
const SIZES: [u32; 6] = [16, 32, 48, 96, 256, 512];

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

fn write_app_cache(model: &PathBuf, payload: &[u8]) {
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

/// 按指定尺寸写进 Shell 缓存
fn push_at(model: &PathBuf, png: &[u8], size: u32) -> Result<(), String> {
    let mut wide: Vec<u16> = model
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let cache: IThumbnailStreamCache =
            CoCreateInstance(&ThumbnailStreamCache, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("COM: {e}"))?;
        let stream = SHCreateMemStream(Some(png)).ok_or_else(|| "stream".to_string())?;
        let sz = SIZE {
            cx: size as i32,
            cy: size as i32,
        };
        cache
            .SetThumbnailStream(PCWSTR::from_raw(wide.as_mut_ptr()), 0, sz, &stream)
            .map_err(|e| format!("set: {e}"))?;
    }
    Ok(())
}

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

fn is_blue(p: [u8; 3]) -> bool {
    p[2] > 150 && p[0] < 100
}

fn is_orange(p: [u8; 3]) -> bool {
    p[0] > 150 && p[2] < 120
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
        let root = home_dir().join(format!(".mv-size-{}-{tag}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let model = root.join(format!("{tag}.glb"));
        std::fs::write(&model, b"size-probe").unwrap();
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
fn 只写一个尺寸时其它尺寸拿到什么() {
    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);
        let fixture = Fixture::new("size");

        // 基线：先按 256 写橙色，让所有尺寸都先"记住"橙色
        write_app_cache(&fixture.model, SAMPLE_256);
        for size in SIZES {
            push_at(&fixture.model, SAMPLE_256, size).ok();
        }
        std::thread::sleep(std::time::Duration::from_millis(200));

        println!("\n--- 基线（全部尺寸都写成橙色）");
        for size in SIZES {
            match center_pixel(&fixture.model, size) {
                Some(p) => println!("  {size:>4} → {p:?} {}", if is_orange(p) { "橙 ✅" } else { "非橙 ⚠" }),
                None => println!("  {size:>4} → 取不到"),
            }
        }

        // 关键实验：**只按 256 写一次蓝色**，看其它尺寸是否跟着变
        write_app_cache(&fixture.model, ALT_256);
        push_at(&fixture.model, ALT_256, 256).ok();
        std::thread::sleep(std::time::Duration::from_millis(200));

        println!("\n--- 只按 256 写蓝色之后");
        let mut stale = Vec::new();
        for size in SIZES {
            match center_pixel(&fixture.model, size) {
                Some(p) => {
                    let state = if is_blue(p) { "蓝（已更新）✅" } else { "仍是旧色 ❌" };
                    println!("  {size:>4} → {p:?} {state}");
                    if !is_blue(p) {
                        stale.push(size);
                    }
                }
                None => println!("  {size:>4} → 取不到"),
            }
        }

        // 第二轮：**每个尺寸都写一遍**，看是否全部变新
        for size in SIZES {
            push_at(&fixture.model, ALT_256, size).ok();
        }
        std::thread::sleep(std::time::Duration::from_millis(200));

        println!("\n--- 每个尺寸都写蓝色之后");
        let mut still_stale = Vec::new();
        for size in SIZES {
            match center_pixel(&fixture.model, size) {
                Some(p) => {
                    let state = if is_blue(p) { "蓝 ✅" } else { "仍旧色 ❌" };
                    println!("  {size:>4} → {p:?} {state}");
                    if !is_blue(p) {
                        still_stale.push(size);
                    }
                }
                None => println!("  {size:>4} → 取不到"),
            }
        }

        println!("\n==== 结论 ====");
        if stale.is_empty() {
            println!("只写 256 就能覆盖所有请求尺寸 → 尺寸不是问题所在");
        } else {
            println!("只写 256 时有 {} 个尺寸仍是旧图: {stale:?}", stale.len());
            println!("→ Shell 缓存的键**包含尺寸**，必须按多个尺寸都写一遍");
        }
        if still_stale.is_empty() {
            println!("逐尺寸写入后全部更新 ✅");
        } else {
            println!("逐尺寸写入后仍有旧图: {still_stale:?}");
        }

        CoUninitialize();
    }
}
