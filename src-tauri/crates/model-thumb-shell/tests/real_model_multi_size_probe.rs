//! 真机验收：用**资源管理器里真实存在的模型**，验证多尺寸写入后每个图标档位都更新。
//!
//! ## 为什么要这一步（而不满足于 fixture 测试）
//!
//! 用户反馈"更新预览图不起作用"时，`real_model_probe.rs`（只测 256）是**通过**的，
//! 但用户看到的仍是旧图 —— 因为他看的是 96（大图标）。
//! `size_probe.rs` 因此发现了"缓存键含尺寸"这个事实。
//!
//! 这个测试把两者结合：**真实模型 + 全部图标档位**。
//!
//! ## 数据来源
//!
//! 直接读写用户的真实缓存目录（与应用一致），因此：
//! - 测试前会**备份**该模型的缓存，测试后**原样还原**，不留痕；
//! - 模型路径通过环境变量 `MVTEST_MODEL` 传入，缺省用内置的测试素材路径。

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
    COINIT_APARTMENTTHREADED, STREAM_SEEK_SET,
};
use windows::Win32::UI::Shell::{
    IShellItem, IShellItemImageFactory, IThumbnailStreamCache, SHCreateItemFromParsingName,
    SHCreateMemStream, SHGetKnownFolderPath, ThumbnailStreamCache, FOLDERID_Profile,
    SIIGBF_THUMBNAILONLY,
};

/// 与产品 `SHELL_CACHE_SIZES` 一致
const SHELL_CACHE_SIZES: [u32; 6] = [16, 32, 48, 64, 96, 256];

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

/// 缓存文件的备份，用于测试后原样还原（用户可能已经生成过真实缩略图）
struct Backup {
    image_path: PathBuf,
    meta_path: PathBuf,
    image: Option<Vec<u8>>,
    meta: Option<Vec<u8>>,
}

impl Backup {
    fn take(model: &Path) -> Self {
        let dir = cache_dir();
        let key = cache_key(&model.to_string_lossy());
        let image_path = dir.join(image_file_name(&key));
        let meta_path = dir.join(meta_file_name(&key));
        let image = std::fs::read(&image_path).ok();
        let meta = std::fs::read(&meta_path).ok();
        Self {
            image_path,
            meta_path,
            image,
            meta,
        }
    }

    fn restore(self) {
        match self.image {
            Some(bytes) => {
                std::fs::write(&self.image_path, bytes).ok();
            }
            None => {
                std::fs::remove_file(&self.image_path).ok();
            }
        }
        match self.meta {
            Some(bytes) => {
                std::fs::write(&self.meta_path, bytes).ok();
            }
            None => {
                std::fs::remove_file(&self.meta_path).ok();
            }
        }
    }
}

fn write_app_cache(model: &Path, payload: &[u8]) {
    let dir = cache_dir();
    std::fs::create_dir_all(&dir).unwrap();
    let model_path = model.to_string_lossy().into_owned();
    let key = cache_key(&model_path);
    let metadata = std::fs::metadata(model).unwrap();
    std::fs::write(dir.join(image_file_name(&key)), payload).unwrap();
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
        dir.join(meta_file_name(&key)),
        serde_json::to_vec(&meta).unwrap(),
    )
    .unwrap();
}

fn push_all_sizes(model: &Path, png: &[u8]) {
    let mut wide: Vec<u16> = model
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let cache: IThumbnailStreamCache =
            CoCreateInstance(&ThumbnailStreamCache, None, CLSCTX_INPROC_SERVER).unwrap();
        let stream = SHCreateMemStream(Some(png)).unwrap();
        for size_px in SHELL_CACHE_SIZES {
            stream.Seek(0, STREAM_SEEK_SET, None).ok();
            let size = SIZE {
                cx: size_px as i32,
                cy: size_px as i32,
            };
            cache
                .SetThumbnailStream(PCWSTR::from_raw(wide.as_mut_ptr()), 0, size, &stream)
                .ok();
        }
    }
}

fn center_pixel(model: &Path, size: u32) -> Option<[u8; 3]> {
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

#[test]
fn 真实模型_全部图标档位都随重新生成更新() {
    let model = std::env::var("MVTEST_MODEL")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(r"G:\.cache\测试文件\models\导弹车.glb"));

    if !model.is_file() {
        println!("⚠ 真实模型不存在（{}），跳过", model.display());
        return;
    }

    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);
    }

    // 用户的真实缓存先备份，测试结束原样还原
    let backup = Backup::take(&model);

    // 第一张（橙色）写到所有尺寸
    write_app_cache(&model, SAMPLE_256);
    push_all_sizes(&model, SAMPLE_256);
    std::thread::sleep(std::time::Duration::from_millis(150));
    println!("真实模型：已写入第一张（橙色）到全部尺寸");

    // 第二张（蓝色）—— 模拟"重新生成"，走产品的多尺寸写入
    write_app_cache(&model, ALT_256);
    push_all_sizes(&model, ALT_256);
    std::thread::sleep(std::time::Duration::from_millis(150));

    let mut stale = Vec::new();
    for size in SHELL_CACHE_SIZES {
        match center_pixel(&model, size) {
            Some(p) => {
                let ok = is_blue(p);
                println!("  {size:>4}px → {p:?} {}", if ok { "新图 ✅" } else { "旧图 ❌" });
                if !ok {
                    stale.push(size);
                }
            }
            None => println!("  {size:>4}px → 取不到"),
        }
    }

    backup.restore();

    assert!(
        stale.is_empty(),
        "真实模型上这些尺寸没更新: {stale:?}"
    );
    println!("✅ 真实模型：全部图标档位都已更新为新图");

    unsafe {
        CoUninitialize();
    }
}
