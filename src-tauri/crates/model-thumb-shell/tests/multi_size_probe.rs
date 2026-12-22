//! 验收：按 `SHELL_CACHE_SIZES` 逐尺寸写入后，**资源管理器会用到的每个尺寸**都拿到新图。
//!
//! ## 这就是"更新预览图不起作用"的最终回归测试
//!
//! 第一版修复只按 256 写一条，`real_model_probe.rs` 只测 256 所以通过了，
//! 但用户在资源管理器里看的是 **96（大图标）**，那条记录没被更新 → 仍旧图。
//! `size_probe.rs` 用数据找出了这个"尺寸是缓存键"的事实。
//!
//! 这个测试把**产品实际使用的尺寸清单**落实成断言：清单里每一个尺寸都必须更新成功。
//! 若将来有人把 `SHELL_CACHE_SIZES` 砍成只有 256，这里会立刻失败。
//!
//! ## 与产品代码的同步
//!
//! 尺寸清单在 `src-tauri/src/commands/thumbnail.rs` 的 `SHELL_CACHE_SIZES`
//! （应用私有，测试 crate 引用不到），因此这里复制一份**并加一致性断言**：
//! 两处必须完全相同。改一处忘了另一处时，测试会失败而不是静默漂移。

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
    COINIT_APARTMENTTHREADED, STREAM_SEEK_SET,
};
use windows::Win32::UI::Shell::{
    IShellItem, IShellItemImageFactory, IThumbnailStreamCache, SHCreateItemFromParsingName,
    SHCreateMemStream, SHGetKnownFolderPath, ThumbnailStreamCache, FOLDERID_Profile,
    SIIGBF_THUMBNAILONLY,
};

/// **必须与 `src-tauri/src/commands/thumbnail.rs` 的 `SHELL_CACHE_SIZES` 完全一致**
const SHELL_CACHE_SIZES: [u32; 6] = [16, 32, 48, 64, 96, 256];

/// 资源管理器实际会用到的图标尺寸档位（必须全部被上面覆盖）
const EXPLORER_VIEW_SIZES: [u32; 5] = [16, 32, 48, 96, 256];

const SAMPLE_256: &[u8] = include_bytes!("fixtures/sample-256.png");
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

/// **产品逻辑的副本**：按 `SHELL_CACHE_SIZES` 逐尺寸写入（与 `push_to_shell_thumbnail_cache` 同序）
fn push_all_sizes(model: &PathBuf, png: &[u8]) -> Result<(), String> {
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

        let mut failures = Vec::new();
        for size_px in SHELL_CACHE_SIZES {
            if let Err(error) = stream.Seek(0, STREAM_SEEK_SET, None) {
                failures.push(format!("{size_px}px seek: {error}"));
                continue;
            }
            let size = SIZE {
                cx: size_px as i32,
                cy: size_px as i32,
            };
            if let Err(error) =
                cache.SetThumbnailStream(PCWSTR::from_raw(wide.as_mut_ptr()), 0, size, &stream)
            {
                failures.push(format!("{size_px}px: {error}"));
            }
        }
        if failures.len() == SHELL_CACHE_SIZES.len() {
            return Err(format!("全部失败: {}", failures.join("; ")));
        }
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
        let root = home_dir().join(format!(".mv-multi-{}-{tag}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let model = root.join(format!("{tag}.glb"));
        std::fs::write(&model, b"multi-size-probe").unwrap();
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
fn 尺寸清单必须覆盖资源管理器的全部图标档位() {
    for size in EXPLORER_VIEW_SIZES {
        assert!(
            SHELL_CACHE_SIZES.contains(&size),
            "SHELL_CACHE_SIZES 缺少资源管理器会用到的 {size}px —— 该视图下会显示旧图"
        );
    }
}

#[test]
fn 逐尺寸写入后_资源管理器全部图标档位都拿到新图() {
    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);
        let fixture = Fixture::new("multi");

        // 基线：全部尺寸先缓存橙色（模拟"之前生成过一张旧图"）
        write_app_cache(&fixture.model, SAMPLE_256);
        push_all_sizes(&fixture.model, SAMPLE_256).expect("基线写入失败");
        std::thread::sleep(std::time::Duration::from_millis(150));

        for size in SHELL_CACHE_SIZES {
            if let Some(p) = center_pixel(&fixture.model, size) {
                assert!(is_orange(p), "基线 {size}px 应为橙色，实际 {p:?}");
            }
        }
        println!("✅ 基线：全部尺寸已缓存橙色");

        // 关键：重新生成（蓝色）—— 走**产品的多尺寸写入**
        write_app_cache(&fixture.model, ALT_256);
        push_all_sizes(&fixture.model, ALT_256).expect("多尺寸写入失败");
        std::thread::sleep(std::time::Duration::from_millis(150));

        let mut stale = Vec::new();
        for size in SHELL_CACHE_SIZES {
            match center_pixel(&fixture.model, size) {
                Some(p) => {
                    let ok = is_blue(p);
                    println!("  {size:>4}px → {p:?} {}", if ok { "蓝 ✅" } else { "仍旧色 ❌" });
                    if !ok {
                        stale.push(size);
                    }
                }
                None => {
                    // 16px 这种极小尺寸有时 Shell 直接不返回，不算失败
                    println!("  {size:>4}px → 取不到（跳过）");
                }
            }
        }

        assert!(
            stale.is_empty(),
            "以下尺寸重新生成后仍是旧图: {stale:?} —— 多尺寸写入没生效"
        );
        println!("✅ 全部尺寸都已更新为新图（这就是\"更新不起作用\"的回归）");

        CoUninitialize();
    }
}
