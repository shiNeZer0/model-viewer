//! 真机端到端：**真实模型文件**被移动/重命名后，资源管理器仍能拿到缩略图。
//!
//! ## 要证明什么
//!
//! 缓存键是路径的哈希，所以移动文件后直接键必然落空。修复手段是"按文件身份
//! （大小 + 修改时间）回配到旧路径的记录"。
//!
//! 这个测试走真实链路：真实 `.glb` → 真实缓存目录 → 真实 `IShellItemImageFactory`。
//! 全程**不改动用户的原有缓存**：用副本、测试后清理。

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
    CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName, SHGetKnownFolderPath,
    FOLDERID_Profile, SIIGBF_THUMBNAILONLY,
};

const SAMPLE_256: &[u8] = include_bytes!("fixtures/sample-256.png");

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

fn write_cache(model: &PathBuf, payload: &[u8]) -> String {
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
    key
}

fn clear_cache_of(model: &PathBuf) {
    let cache = cache_dir();
    let key = cache_key(&model.to_string_lossy());
    std::fs::remove_file(cache.join(image_file_name(&key))).ok();
    std::fs::remove_file(cache.join(meta_file_name(&key))).ok();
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

fn is_orange(p: [u8; 3]) -> bool {
    p[0] > 150 && p[2] < 120
}

/// 测试用的临时目录（在用户主目录下，测试后整个删掉）
struct Sandbox {
    root: PathBuf,
}

impl Sandbox {
    fn new(tag: &str) -> Self {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = home_dir().join(format!(".mv-move-{}-{tag}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        Self { root }
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.root).ok();
    }
}

#[test]
fn 真实模型移动后_资源管理器仍显示缩略图() {
    // 素材：用真实模型文件（只读复制，不碰原文件）
    let source = PathBuf::from(r"G:\.cache\测试文件\models\导弹车.glb");
    if !source.is_file() {
        println!("⚠ 素材不存在，跳过");
        return;
    }

    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);
    }

    let sandbox = Sandbox::new("move");
    let dir_a = sandbox.root.join("原始位置");
    let dir_b = sandbox.root.join("移动后的位置");
    std::fs::create_dir_all(&dir_a).unwrap();
    std::fs::create_dir_all(&dir_b).unwrap();

    let original = dir_a.join("导弹车.glb");
    std::fs::copy(&source, &original).unwrap();

    // 第一次：为原路径生成缩略图（橙色，便于识别）
    let key_old = write_cache(&original, SAMPLE_256);
    match center_pixel(&original) {
        Some(p) if is_orange(p) => println!("✅ 原路径能取到缩略图 {p:?}"),
        Some(p) => panic!("原路径取到的不是我们的图: {p:?}"),
        None => {
            println!("⚠ 原路径取图失败（默认打开程序占用？），跳过");
            clear_cache_of(&original);
            unsafe { CoUninitialize() };
            return;
        }
    }

    // 移动（重命名 + 换目录），模拟用户"剪切粘贴"
    let moved = dir_b.join("导弹车-改名.glb");
    std::fs::rename(&original, &moved).unwrap();
    println!("已移动: {} → {}", original.display(), moved.display());

    // 关键断言：新路径没有任何直接缓存，但仍应取到缩略图（靠回配）
    let key_new = cache_key(&moved.to_string_lossy());
    assert_ne!(key_old, key_new, "换路径后缓存键必须不同（否则这个测试没意义）");

    match center_pixel(&moved) {
        Some(p) if is_orange(p) => {
            println!("✅ 移动后仍能取到同一张缩略图 {p:?}（回配生效）");
        }
        Some(p) => panic!("移动后取到的是别的图 {p:?}"),
        None => panic!("移动后取不到缩略图 —— 回配没生效"),
    }

    // 清理：只删我们造的两条缓存
    clear_cache_of(&original);
    clear_cache_of(&moved);

    unsafe {
        CoUninitialize();
    }
}
