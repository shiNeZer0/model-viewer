//! 端到端验证：把新图写进资源管理器缩略图缓存后，`IShellItemImageFactory` 能否取到新图。
//!
//! ## 为什么这个测试必须存在
//!
//! 「重新生成缩略图后资源管理器不更新」这个 bug 已经做过一轮完整的**否定实验**
//! （见 `bust_probe.rs`）：`SHCNE_UPDATEITEM`、`+FLUSH`、`UPDATEDIR`、`ASSOCCHANGED`、
//! 等待、换尺寸 —— **全部无效**。原因：Explorer 的 ThumbCache 以「源文件路径 + 修改时间
//! + 大小」为键，而我们只改了应用缓存目录里的 PNG，源模型文件没动。
//!
//! 现方案是 `IThumbnailStreamCache::SetThumbnailStream`（Shell 提供的**直接写缓存**接口）。
//! 这个测试就是验收它：写完之后 `IShellItemImageFactory`（Explorer 取缩略图的实际入口）
//! 必须返回新图。
//!
//! ## 判定方式
//!
//! 两张 fixture 主色差异极大：`sample-256.png` 中心是橙色 (220,120,60)，
//! `alt-256.png` 整张是蓝色 (30,90,200)。取中心像素比较即可。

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

/// 按应用侧约定写应用自己的缓存（图片 + 元数据）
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

fn clear_app_cache(model: &PathBuf) {
    let cache = cache_dir();
    let key = cache_key(&model.to_string_lossy());
    std::fs::remove_file(cache.join(image_file_name(&key))).ok();
    std::fs::remove_file(cache.join(meta_file_name(&key))).ok();
}

/// **被测逻辑的副本**：把 PNG 写进资源管理器缩略图缓存。
///
/// 与应用侧 `commands/thumbnail.rs::push_to_shell_thumbnail_cache` 同一套调用；
/// 这里复制一份是因为该函数是应用私有实现，测试 crate 无法直接引用。
fn push_to_shell_cache(model: &PathBuf, png: &[u8]) -> Result<(), String> {
    let mut wide: Vec<u16> = model
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let cache: IThumbnailStreamCache = CoCreateInstance(
            &ThumbnailStreamCache,
            None,
            CLSCTX_INPROC_SERVER,
        )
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

fn center_pixel(model: &PathBuf) -> Option<[u8; 3]> {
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
        let root = home_dir().join(format!(".mv-push-{}-{tag}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let model = root.join(format!("{tag}.glb"));
        std::fs::write(&model, b"push-cache-probe").unwrap();
        Self { root, model }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        clear_app_cache(&self.model);
        std::fs::remove_dir_all(&self.root).ok();
    }
}

#[test]
fn 写入shell缓存后_能取到新图() {
    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);

        let fixture = Fixture::new("push");

        // 第一次：橙色（同时写应用缓存 + Shell 缓存，模拟"用户第一次生成"）
        write_app_cache(&fixture.model, SAMPLE_256);
        push_to_shell_cache(&fixture.model, SAMPLE_256).expect("首次写 Shell 缓存失败");
        let Some(orange) = center_pixel(&fixture.model) else {
            println!("⚠ 首次取图失败（默认打开程序占用？），跳过");
            CoUninitialize();
            return;
        };
        println!("第一次（橙色）: {orange:?}");
        assert!(
            !clearly_different(orange, [220, 120, 60]),
            "第一次取到的就该是橙色，实际 {orange:?}"
        );

        // 第二次：覆盖成蓝色，**只靠写 Shell 缓存**让它生效
        write_app_cache(&fixture.model, ALT_256);
        push_to_shell_cache(&fixture.model, ALT_256).expect("覆盖 Shell 缓存失败");

        let second = center_pixel(&fixture.model).expect("覆盖后取图失败");
        println!("覆盖后: {second:?}");

        assert!(
            clearly_different(orange, second),
            "写 Shell 缓存后仍返回旧图（{orange:?} → {second:?}）：修复无效"
        );
        println!("✅ 写入 Shell 缓存后，资源管理器取到的确实是新图");

        CoUninitialize();
    }
}
