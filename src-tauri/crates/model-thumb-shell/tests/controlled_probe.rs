//! 受控实验：证明"注册机制本身有效"，并把失败归因到具体环节。
//!
//! ## 为什么需要这个测试
//!
//! `.glb` / `.gltf` / `.fbx` / `.obj` / `.ply` / `.stl` / `.3mf` 在本机都已被 Windows Store
//! 应用占用了默认打开程序（`UserChoice → AppX...`）。此时 `IShellItemImageFactory` 会优先走
//! **默认程序自带的缩略图处理程序**，从而完全跳过我们挂在扩展名 shellex 上的扩展 ——
//! 而它失败时返回的仍是 `WTS_E_FAILEDEXTRACTION`（0x8004B200），与"我们的扩展坏了"无法区分。
//!
//! 这个测试用一个**临时扩展名**（默认情况下无人占用）复现同一条 Shell 管线：
//! - 若它成功 → 我们的扩展与注册方式都没问题，.glb 失败纯粹是默认程序占用导致；
//! - 若它失败 → 说明扩展实现本身有问题，必须继续修。
//!
//! 测试结束会把临时扩展名的注册表项删干净。

#![cfg(windows)]

use std::path::PathBuf;

use model_thumb_core::{
    cache_key, image_file_name, meta_file_name, ThumbnailMeta, SCHEMA_VERSION, THUMBNAIL_SIZE,
};
use windows::core::{Interface, PCWSTR};
use windows::Win32::Foundation::{SIZE, S_OK};
use windows::Win32::Graphics::Gdi::DeleteObject;
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName, SHGetKnownFolderPath,
    SIIGBF_THUMBNAILONLY, FOLDERID_Profile,
};

/// 与 src/lib.rs、注册脚本一致的 CLSID
const CLSID_TEXT: &str = "{7D3B9C14-5F2A-4E6B-9C81-A2D4F0E6B713}";
const THUMBNAIL_PROVIDER_IID: &str = "{E357FCCD-A995-4576-B01F-234630154E96}";
/// 受控实验用的临时扩展名：正常系统上没有任何应用占用它
const PROBE_EXTENSION: &str = "mvprobe";

const SAMPLE_256: &[u8] = include_bytes!("fixtures/sample-256.png");

/// 测试失败时也必须把临时扩展名与缓存清干净。
///
/// 为什么用 `Drop` 而不是在测试末尾顺序调用：断言失败 / panic 会直接跳过后续清理语句，
/// 留下 `HKCU\...\.mvprobe` 与缓存文件；而残留会让**下一次**运行读到脏状态
/// （本轮真机排障时确实踩到：残留注册项让同一复现时好时坏）。
struct Cleanup {
    cache_key: Option<String>,
    root: Option<PathBuf>,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        if let Some(key) = self.cache_key.take() {
            clear_cache(&key);
        }
        // 无论测试成败都要撤掉临时扩展名的 shellex，否则它会一直挂在一个不存在的 DLL 上
        unregister_probe_extension();
        if let Some(root) = self.root.take() {
            std::fs::remove_dir_all(root).ok();
        }
    }
}

fn home_dir() -> PathBuf {
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Profile, Default::default(), None).unwrap();
        let text = raw.to_string().unwrap();
        CoTaskMemFree(Some(raw.as_ptr() as *const _));
        PathBuf::from(text)
    }
}

/// 用 `reg.exe` 写/删注册表项。
///
/// 不引 winreg 依赖：这里只在测试里用几次，而 `reg add/delete` 的行为完全确定、
/// 且能把"实际写了什么"直接打印出来，便于排障时核对。
fn reg(args: &[&str]) -> bool {
    let output = std::process::Command::new("reg")
        .args(args)
        .output()
        .expect("无法执行 reg.exe");
    output.status.success()
}

fn register_probe_extension() {
    let shellex = format!(
        r"HKCU\Software\Classes\.{PROBE_EXTENSION}\shellex\{THUMBNAIL_PROVIDER_IID}"
    );
    assert!(
        reg(&["add", &shellex, "/ve", "/t", "REG_SZ", "/d", CLSID_TEXT, "/f"]),
        "写入临时扩展名的 shellex 失败"
    );
}

fn unregister_probe_extension() {
    let shellex = format!(
        r"HKCU\Software\Classes\.{PROBE_EXTENSION}\shellex\{THUMBNAIL_PROVIDER_IID}"
    );
    reg(&["delete", &shellex, "/f"]);
    // 顺手把空的 \shellex 与扩展名主键也删掉，不留垃圾
    reg(&[
        "delete",
        &format!(r"HKCU\Software\Classes\.{PROBE_EXTENSION}\shellex"),
        "/f",
    ]);
    reg(&[
        "delete",
        &format!(r"HKCU\Software\Classes\.{PROBE_EXTENSION}"),
        "/f",
    ]);
}

/// 与生产代码一致的缓存写入（应用侧产物结构）
fn write_cache(model: &PathBuf) -> String {
    let cache = home_dir().join(".model-viewer").join("app").join("thumbs");
    std::fs::create_dir_all(&cache).unwrap();

    let model_path = model.to_string_lossy().into_owned();
    let key = cache_key(&model_path);
    let metadata = std::fs::metadata(model).unwrap();
    let modified_ms = metadata
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;

    std::fs::write(cache.join(image_file_name(&key)), SAMPLE_256).unwrap();
    let meta = ThumbnailMeta {
        schema_version: SCHEMA_VERSION,
        source_path: model_path,
        source_size_bytes: metadata.len(),
        source_modified_ms: modified_ms,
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

#[test]
fn 受控实验_无默认程序占用时_shell_管线成功() {
    unsafe {
        assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);

        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = home_dir().join(format!(".mv-controled-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let model = root.join(format!("probe.{PROBE_EXTENSION}"));
        std::fs::write(&model, b"controlled-probe-payload").unwrap();

        register_probe_extension();
        let key = write_cache(&model);

        // 从这里开始，无论断言成败都由 Cleanup 负责撤掉注册与缓存
        let _cleanup = Cleanup {
            cache_key: Some(key.clone()),
            root: Some(root.clone()),
        };

        // 清空 trace：之后的记录只可能来自 Shell 管线内部
        // （处理程序的 trace 写在主目录下，与它保持同一位置）
        let trace_path = home_dir()
            .join(".model-viewer")
            .join("app")
            .join("thumb-trace.log");
        std::fs::remove_file(&trace_path).ok();

        let wide: Vec<u16> = model
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let item: IShellItem =
            SHCreateItemFromParsingName(PCWSTR::from_raw(wide.as_ptr()), None).unwrap();
        let factory: IShellItemImageFactory = item.cast().unwrap();
        let result = factory.GetImage(
            SIZE {
                cx: THUMBNAIL_SIZE as i32,
                cy: THUMBNAIL_SIZE as i32,
            },
            SIIGBF_THUMBNAILONLY,
        );

        let trace = std::fs::read_to_string(&trace_path).unwrap_or_default();
        match result {
            Ok(hbitmap) => {
                let _ = DeleteObject(hbitmap.into());
                println!("✅ 受控实验：无默认程序占用的扩展名可通过 Shell 管线出图");
                println!("   Shell 侧 trace：{}", trace.trim());
                println!("   → 结论：扩展实现与注册方式均正确；.glb 等格式失败源于默认程序占用");
            }
            Err(error) => {
                println!("❌ 受控实验失败：{error}");
                println!("   Shell 侧 trace：{}", trace.trim());
                panic!(
                    "连无人占用的扩展名也失败，说明扩展实现本身有问题（不是默认程序占用导致）"
                );
            }
        }

        clear_cache(&key);
        CoUninitialize();
    }
}
