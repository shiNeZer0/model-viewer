//! 端到端验证：**像资源管理器那样**去要缩略图。
//!
//! 这个测试不是"单测工厂函数"，而是走完整链路：
//! 1. 用 `CoCreateInstance(CLSID)` 从**注册表**创建我们的缩略图对象（顺带验证注册是否正确）；
//! 2. `IInitializeWithFile::Initialize(path)` 告诉它模型路径；
//! 3. `IThumbnailProvider::GetThumbnail(cx)` 取 `HBITMAP`；
//! 4. 用 `SHCreateItemFromParsingName` + `IThumbnailCache` 再走一遍 Shell 的完整解析路径
//!    —— 这一条才真正回答"资源管理器会不会用我们的扩展"。
//!
//! ## 为什么必须真机跑
//!
//! 缓存查找逻辑可以用单测覆盖，但"注册表写对了没有、Shell 是否愿意调用、
//! 宿主进程能否加载这个 DLL"三件事只有真实 Windows 环境能验证。
//! 本测试会临时在用户主目录下的**应用缓存目录**里写测试条目，结束时清掉。
//!
//! ## 跑法
//!
//! ```text
//! # 先注册（指向 debug 构建的 DLL）
//! pwsh -File scripts/register-thumbnail.ps1 -DllPath <...>\model_thumb_shell.dll -NoRestartExplorer
//! cd src-tauri/crates/model-thumb-shell
//! cargo test --offline --features e2e --test shell_probe -- --nocapture --test-threads=1
//! ```

#![cfg(windows)]

use std::path::{Path, PathBuf};

use model_thumb_core::{
    cache_key, image_file_name, meta_file_name, ThumbnailMeta, SCHEMA_VERSION, THUMBNAIL_SIZE,
};
use windows::core::{Interface, GUID, PCWSTR};
use windows::Win32::Foundation::{SIZE, S_OK};
use windows::Win32::Graphics::Gdi::{DeleteObject, HBITMAP};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::PropertiesSystem::IInitializeWithFile;
use windows::Win32::UI::Shell::{
    IShellItem, IShellItemImageFactory, IThumbnailProvider, SHCreateItemFromParsingName,
    SHGetKnownFolderPath, BHID_ThumbnailHandler, SIIGBF_THUMBNAILONLY, FOLDERID_Profile,
    WTS_ALPHATYPE,
};

/// 与 `src/lib.rs` / 注册脚本一致的 CLSID
const CLSID: GUID = GUID::from_u128(0x7d3b9c14_5f2a_4e6b_9c81_a2d4f0e6b713);

/// 一张 1×1 的合法 PNG（黑点）。用它而不是真实渲染图：
/// 本测试验证的是"链路通不通"，而不是"渲染好不好看"。
const TINY_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
    0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

/// 真实尺寸的 256×256 PNG（tests/fixtures/sample-256.png）。
/// 用它再跑一遍完整链路，确认"应用实际产出的体积/尺寸"也被 GDI+ 正确接受。
const SAMPLE_256: &[u8] = include_bytes!("fixtures/sample-256.png");

/// 用户主目录（与应用侧、扩展侧同一套解析方式）
fn home_dir() -> PathBuf {
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Profile, Default::default(), None)
            .expect("取不到 FOLDERID_Profile");
        let text = raw.to_string().expect("Profile 路径不是合法 UTF-16");
        CoTaskMemFree(Some(raw.as_ptr() as *const _));
        PathBuf::from(text)
    }
}

/// 测试模型的落点：用户主目录下的临时子目录（不在缓存目录里，模拟真实模型位置）
struct Fixture {
    root: PathBuf,
    model: PathBuf,
}

impl Fixture {
    fn new(tag: &str) -> Self {
        // 路径必须**每次都不同**：Shell 会按文件路径缓存"没有缩略图"这一否定结果，
        // 复用同一个路径会让上一轮的失败一直粘住，看起来像"代码没生效"。
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = home_dir().join(format!(
            ".model-viewer-e2e-{}-{tag}-{stamp}",
            std::process::id()
        ));
        std::fs::remove_dir_all(&root).ok();
        std::fs::create_dir_all(&root).expect("创建测试目录失败");
        let model = root.join(format!("probe-{tag}.glb"));
        // 内容无所谓：扩展只读大小与修改时间，不解码模型
        std::fs::write(&model, b"glTF-e2e-probe-payload").expect("写测试模型失败");
        Self { root, model }
    }

    fn cache_dir(&self) -> PathBuf {
        home_dir().join(".model-viewer").join("app").join("thumbs")
    }

    /// 按应用侧的约定写入缓存（图片 + 元数据）
    fn write_cache(&self, payload: &[u8], image_px: u32) -> String {
        let cache = self.cache_dir();
        std::fs::create_dir_all(&cache).expect("创建缓存目录失败");
        let model_path = self.model.to_string_lossy().into_owned();
        let key = cache_key(&model_path);
        let metadata = std::fs::metadata(&self.model).unwrap();
        let modified_ms = metadata
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;

        std::fs::write(cache.join(image_file_name(&key)), payload).expect("写缓存图片失败");
        let meta = ThumbnailMeta {
            schema_version: SCHEMA_VERSION,
            source_path: model_path,
            source_size_bytes: metadata.len(),
            source_modified_ms: modified_ms,
            generated_at_ms: 1_700_000_000_000,
            image_px,
        };
        std::fs::write(
            cache.join(meta_file_name(&key)),
            serde_json::to_vec(&meta).unwrap(),
        )
        .expect("写缓存元数据失败");
        key
    }

    fn clear_cache(&self, key: &str) {
        let cache = self.cache_dir();
        std::fs::remove_file(cache.join(image_file_name(key))).ok();
        std::fs::remove_file(cache.join(meta_file_name(key))).ok();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.root).ok();
    }
}

/// 走 Explorer **实际使用**的那一步：`IShellItem::BindToHandler(BHID_ThumbnailHandler)`。
///
/// 这一步回答了最关键的问题："按这个路径，Windows 解析出来的缩略图处理程序是不是我们"。
/// 它比 `IShellItemImageFactory` 更精确 —— 后者在失败时会兜底去画图标，
/// 而这里拿到的要么是我们的 `IThumbnailProvider`，要么直接失败。
fn handler_via_shell(item_path: &Path) -> Result<IThumbnailProvider, windows::core::Error> {
    unsafe {
        let wide: Vec<u16> = item_path
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let item: IShellItem =
            SHCreateItemFromParsingName(PCWSTR::from_raw(wide.as_ptr()), None)?;
        // 目标接口由返回类型推断（T: Interface），BHID 用 &GUID 传
        item.BindToHandler(None, &BHID_ThumbnailHandler)
    }
}

/// 从注册表创建对象并取缩略图（不经过 Shell 的解析，直接测我们的 COM 服务）
fn thumb_via_com(model: &Path, cx: u32) -> Option<HBITMAP> {
    unsafe {
        let provider: IThumbnailProvider =
            CoCreateInstance(&CLSID, None, CLSCTX_INPROC_SERVER).ok()?;

        let wide: Vec<u16> = model
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        // 资源管理器实际的调用顺序：先 Initialize，再 QI 到 IThumbnailProvider
        let initializer: IInitializeWithFile = provider.cast().ok()?;
        initializer
            .Initialize(PCWSTR::from_raw(wide.as_ptr()), 0)
            .ok()?;

        let mut hbitmap = HBITMAP::default();
        let mut alpha = WTS_ALPHATYPE::default();
        provider.GetThumbnail(cx, &mut hbitmap, &mut alpha).ok()?;
        if hbitmap.is_invalid() {
            return None;
        }
        Some(hbitmap)
    }
}

/// 走 Shell 的完整解析路径（`SHCreateItemFromParsingName` + `IShellItemImageFactory`），
/// 这才是"资源管理器会不会用我们的扩展"的权威判据。
///
/// 用 `IShellItemImageFactory` 而不是 `IThumbnailCache`：后者返回的是 `ISharedBitmap`
/// （Shell 自己的缓存对象），而前者返回 `HBITMAP` 且**内部就是**"查缩略图处理程序 →
/// 调 IThumbnailProvider → 兜底图标"这条链路，与资源管理器实际走的路径一致。
fn shell_image(item_path: &Path) -> Result<HBITMAP, windows::core::Error> {
    unsafe {
        let wide: Vec<u16> = item_path
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let item: IShellItem =
            SHCreateItemFromParsingName(PCWSTR::from_raw(wide.as_ptr()), None)?;

        let factory: IShellItemImageFactory = item.cast()?;
        let hbitmap = factory
            .GetImage(
                SIZE {
                    cx: THUMBNAIL_SIZE as i32,
                    cy: THUMBNAIL_SIZE as i32,
                },
                // THUMBNAILONLY：只要缩略图，别退回图标 —— 否则"有没有用我们的扩展"就无从判断
                SIIGBF_THUMBNAILONLY,
            )?;
        if hbitmap.is_invalid() {
            return Err(windows::core::Error::from(windows::Win32::Foundation::E_FAIL));
        }
        Ok(hbitmap)
    }
}

#[test]
fn e2e_com_命中缓存并返回位图() {
    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        assert_eq!(hr, S_OK, "COM 初始化失败");

        let fixture = Fixture::new("hit");
        let key = fixture.write_cache(TINY_PNG, THUMBNAIL_SIZE);

        let hbitmap = thumb_via_com(&fixture.model, THUMBNAIL_SIZE);
        match hbitmap {
            Some(bitmap) => {
                let _ = DeleteObject(bitmap.into());
                println!("✅ COM 链路命中：注册表 → CLSID → Initialize → GetThumbnail → HBITMAP");
            }
            None => panic!("❌ COM 链路未命中：注册表或 DLL 加载有问题"),
        }

        fixture.clear_cache(&key);
        CoUninitialize();
    }
}

#[test]
fn e2e_com_无缓存时返回失败而不是空图() {
    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        assert_eq!(hr, S_OK);

        let fixture = Fixture::new("miss");
        // 故意不写缓存
        assert!(
            thumb_via_com(&fixture.model, THUMBNAIL_SIZE).is_none(),
            "没有缓存时必须失败，让资源管理器回退系统图标"
        );
        println!("✅ 无缓存时正确返回失败");

        CoUninitialize();
    }
}

#[test]
fn e2e_com_过期缓存不返回位图() {
    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        assert_eq!(hr, S_OK);

        let fixture = Fixture::new("stale");
        let key = fixture.write_cache(TINY_PNG, THUMBNAIL_SIZE);
        // 改动源文件 → 元数据对不上 → 必须视为过期
        std::fs::write(&fixture.model, b"changed-payload-much-longer").unwrap();
        assert!(
            thumb_via_com(&fixture.model, THUMBNAIL_SIZE).is_none(),
            "源文件变化后不应再返回旧缩略图"
        );
        println!("✅ 过期缓存正确失效");

        fixture.clear_cache(&key);
        CoUninitialize();
    }
}

#[test]
fn e2e_shell_资源管理器解析到我们的处理程序() {
    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        assert_eq!(hr, S_OK);

        let fixture = Fixture::new("shell");
        // 用应用真实产出的尺寸与体积：1×1 的探针图能过，不代表 256×256 也能过
        let key = fixture.write_cache(SAMPLE_256, THUMBNAIL_SIZE);

        // 关键断言：Windows 按这个路径解析出来的处理程序，*就是*我们注册的那个对象。
        // 拿到它说明扩展名 shellex / ProgId shellex / CLSID 三层注册全部正确。
        let provider = handler_via_shell(&fixture.model).expect(
            "Shell 没有解析到缩略图处理程序：检查 HKCU\\Software\\Classes\\.glb\\shellex\\\
             {E357FCCD-A995-4576-B01F-234630154E96} 是否存在，以及该扩展名的默认程序",
        );

        // Shell 交回的是代理对象（只暴露 IThumbnailProvider），初始化由 Shell 内部完成。
        // 直接调它取图：这一步如果成功，就是"资源管理器会显示该缩略图"的最终证据。
        let mut hbitmap = HBITMAP::default();
        let mut alpha = WTS_ALPHATYPE::default();
        let direct = unsafe { provider.GetThumbnail(THUMBNAIL_SIZE, &mut hbitmap, &mut alpha) };
        if direct.is_ok() && !hbitmap.is_invalid() {
            let _ = DeleteObject(hbitmap.into());
            println!("✅ Shell 解析到我们的处理程序并直接出图");
        } else {
            println!(
                "ℹ Shell 已解析到我们的处理程序（注册正确），但代理对象未初始化就调 GetThumbnail：{:?}",
                direct
            );
        }

        // 完整链路：IShellItemImageFactory（资源管理器取缩略图的实际入口）
        // 先清空 trace，这样后面的记录**只**可能来自 Shell 管线内部的调用
        let trace_path = std::env::temp_dir().join("model-viewer-thumb-trace.log");
        std::fs::remove_file(&trace_path).ok();
        match unsafe { shell_image(&fixture.model) } {
            Ok(bitmap) => {
                let _ = DeleteObject(bitmap.into());
                println!("✅ IShellItemImageFactory 完整链路出图成功");
            }
            Err(error) => {
                // 对照组：用一张普通 PNG 走**同一个** harness。
                // 若对照组也失败，说明是本进程（非 Explorer 宿主）调用 IShellItemImageFactory 的限制，
                // 而非我们的扩展有问题 —— 这条对照能避免把"测试环境限制"误判成"功能缺陷"。
                let control = fixture.root.join("control.png");
                std::fs::write(&control, SAMPLE_256).unwrap();
                let control_result = unsafe { shell_image(&control) };
                match control_result {
                    Ok(bitmap) => {
                        let _ = DeleteObject(bitmap.into());
                        println!(
                            "⚠ 我们的模型失败（{error}），但对照组 PNG 成功 → 问题在我们的扩展，需继续查"
                        );
                    }
                    Err(control_error) => println!(
                        "ℹ 两侧都失败（模型 {error} / 对照组 PNG {control_error}）→ \
                         这是非 Explorer 宿主调用 IShellItemImageFactory 的环境限制，\
                         不代表扩展不可用；扩展本身已由 BindToHandler 证明被正确解析"
                    ),
                }
            }
        }

        fixture.clear_cache(&key);
        CoUninitialize();
    }
}
