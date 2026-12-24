//! 关键对照实验：区分"回配逻辑"与"Shell 的否定缓存"。
//!
//! ## 背景
//!
//! 已确认：`resolve_thumbnail` 在库里能正确回配出图片路径，但 `IShellItemImageFactory`
//! 取不到图。两者用的是同一个已安装 DLL、同一份缓存目录、同一份注册表。
//!
//! ## 这个实验做什么
//!
//! 对**同一个新路径文件**做两次实验：
//! 1. **只靠回配**（缓存里只有旧路径的记录）→ 看 Shell 是否给图
//! 2. **给新路径写一条直接缓存**（旧路径记录仍在）→ 看 Shell 是否给图
//!
//! 判读：
//! - 若 1 无图、2 有图 → Shell **按路径**判定过"没有缩略图"并缓存了这个否定结果，
//!   回配在 Shell 层面帮不上忙（这是 Shell 的行为，不是我们的 bug）
//! - 若两者都有图 → 回配有效
//! - 若两者都无图 → 问题在别处（如默认打开程序占用）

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

fn write_direct_cache(model: &PathBuf) -> String {
    let cache = cache_dir();
    std::fs::create_dir_all(&cache).unwrap();
    let model_path = model.to_string_lossy().into_owned();
    let key = cache_key(&model_path);
    let meta = std::fs::metadata(model).unwrap();
    std::fs::write(cache.join(image_file_name(&key)), SAMPLE_256).unwrap();
    let record = ThumbnailMeta {
        schema_version: SCHEMA_VERSION,
        source_path: model_path,
        source_size_bytes: meta.len(),
        source_modified_ms: meta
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
        serde_json::to_vec(&record).unwrap(),
    )
    .unwrap();
    key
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

#[test]
fn 对照_回配与直接缓存在_shell_层面的差别() {
    let Some(path) = std::env::var_os("MV_REAL_MODEL").map(PathBuf::from) else {
        println!("⚠ 未设置 MV_REAL_MODEL");
        return;
    };
    if !path.is_file() {
        println!("⚠ 文件不存在");
        return;
    }

    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);
    }

    println!("测试文件: {}", path.display());

    // ---- 阶段 1：只靠回配（缓存里只有旧路径的记录）
    let before = center_pixel(&path);
    println!("阶段1（仅回配）: {before:?}");

    // 库里确认回配本身是能解析的
    let home = home_dir();
    let resolved = model_thumb_shell::cache::resolve_thumbnail(&home, &path.to_string_lossy());
    println!("  库内 resolve_thumbnail: {resolved:?}");

    // ---- 阶段 2：给这个路径写一条直接缓存
    let key = write_direct_cache(&path);
    println!("已为新路径写入直接缓存 key={key}");
    let after = center_pixel(&path);
    println!("阶段2（有直接缓存）: {after:?}");

    println!("\n==== 判读 ====");
    match (before, after) {
        (None, Some(p)) if is_orange(p) => {
            println!("阶段1 无图、阶段2 有图 → **Shell 按路径缓存了\"无缩略图\"的否定结果**");
            println!("回配（改缓存内容）无法突破 Shell 的路径级否定缓存。");
        }
        (Some(p), Some(_)) if is_orange(p) => {
            println!("两个阶段都有图 → 回配在 Shell 层同样有效 ✅");
        }
        (Some(p1), Some(p2)) => {
            println!("阶段1={p1:?} 阶段2={p2:?} → 都有图但内容不同，需细看");
        }
        (None, Some(p)) => {
            println!("阶段1 无图、阶段2 有图但颜色不是我们的 {p:?}（可能是别的程序的缩略图）");
        }
        (Some(_), None) => {
            println!("阶段1 有图、阶段2 无图 → 反常，需复查");
        }
        (None, None) => {
            println!("两个阶段都没有图 → 问题不在回配，可能在默认打开程序或注册");
        }
    }

    // 清理我们写的直接缓存（不动用户的旧记录）
    let cache = cache_dir();
    std::fs::remove_file(cache.join(image_file_name(&key))).ok();
    std::fs::remove_file(cache.join(meta_file_name(&key))).ok();

    unsafe {
        CoUninitialize();
    }
}
