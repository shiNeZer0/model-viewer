//! 真机验收：**已在用户缓存中的真实模型**，移动到新位置后是否仍显示缩略图。
//!
//! 与 `relink_move_probe.rs` 的差别：那个测试自己造缓存（fixture），
//! 这个直接拿**用户机器上已有的缓存记录**（如 `导弹车.glb`）去验证，
//! 走的是完全真实的场景——用户已经生成过缩略图，然后把文件挪了位置。
//!
//! ## 前提
//!
//! - 真实模型路径由环境变量 `MV_REAL_MODEL` 指定（默认桌面测试目录）
//! - 该模型**之前已经生成过缩略图**（缓存里有一条对应旧路径的记录）
//! - 文件被复制到新位置，且 mtime 与旧记录一致（Windows 复制默认保留 mtime）

#![cfg(windows)]

use std::path::PathBuf;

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

fn home_dir() -> PathBuf {
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Profile, Default::default(), None).unwrap();
        let text = raw.to_string().unwrap();
        CoTaskMemFree(Some(raw.as_ptr() as *const _));
        PathBuf::from(text)
    }
}

/// 取缩略图中心像素；返回 None 表示 Shell 没有给我们图（会回退默认图标）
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

#[test]
fn 用户在真实场景下移动文件后仍显示缩略图() {
    let Some(path) = std::env::var_os("MV_REAL_MODEL").map(PathBuf::from) else {
        println!("⚠ 未设置 MV_REAL_MODEL，跳过");
        return;
    };
    if !path.is_file() {
        println!("⚠ 文件不存在：{}，跳过", path.display());
        return;
    }

    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);
    }

    println!("测试文件: {}", path.display());
    println!("大小: {} 字节", std::fs::metadata(&path).unwrap().len());

    // 256（巨图标）与 96（大图标）两个档位都验
    for size in [256u32, 96] {
        match center_pixel(&path, size) {
            Some(p) => println!("  {size:>4}px → 拿到缩略图 {p:?} ✅"),
            None => panic!("  {size:>4}px → 没有缩略图（回配没生效）"),
        }
    }

    println!("✅ 移动后的文件仍能显示缩略图");

    unsafe {
        CoUninitialize();
    }
}
