//! Windows 资源管理器缩略图扩展（`IThumbnailProvider`）。
//!
//! 这个 DLL 的职责**只有一件事**：资源管理器问"这个模型文件的缩略图呢"，
//! 它就按缓存约定去 `<用户主目录>/.model-viewer/app/thumbs/` 找应用生成的 PNG，
//! 校验元数据仍与当前源文件一致，然后转成 `HBITMAP` 返回。命中失败一律返回错误码，
//! 让资源管理器回退系统默认图标。
//!
//! ## 为什么这里不做渲染
//!
//! 缩略图**由应用在用户手里生成**（打开模型 → 调到满意角度 → 点「生成缩略图」）。
//! 这个 DLL 被加载进资源管理器的缩略图宿主进程里，如果它自己去解码彩模型、跑渲染，
//! 一旦某个模型卡住或崩溃，表现就是"资源管理器卡死/重启" —— 那是任何用户都无法接受的。
//! 因此渲染留在应用里，这里只做"读一张已经写好的小图"。
//!
//! ## 缓存约定（必须与 `model_thumb_core` 完全一致）
//!
//! - 缓存目录：`<用户主目录>/.model-viewer/app/thumbs`
//! - 文件名：`{路径的 FNV-1a 64 哈希，16 位十六进制小写}.png` / `.json`
//! - 元数据 `sourceSizeBytes` / `sourceModifiedMs` 与当前文件不一致 → 视为过期
//!
//! ## 注册
//!
//! 由 `scripts/register-thumbnail.ps1`（或安装器的 NSIS 钩子）写入：
//!
//! ```text
//! HKCR\CLSID\{<CLSID>}\InprocServer32 = <dll 绝对路径>   ThreadingModel=Apartment
//! HKCR\.glb\shellex\{E357FCCD-...} = {<CLSID>}
//! ```
//!
//! ## 边界（明确不做的事）
//!
//! - 不渲染、不解析模型、不联网；
//! - 不修改用户文件、不写缓存（只读）；
//! - 不弹任何 UI（Shell 扩展里弹窗是明确的禁忌）。
//!
//! ## 模块划分
//!
//! `cache` 只做路径推导与缓存查找（纯逻辑、跨平台可单测）；
//! `com` / `preview` 才是真正与 Windows 打交道的部分（`cfg(windows)`）。
//!
//! ## 同一个 DLL 提供两个能力
//!
//! | 能力 | 接口 | CLSID | 注册位置 |
//! |---|---|---|---|
//! | 缩略图（抽屉里的小图） | `IThumbnailProvider` | `CLSID_THUMBNAIL_PROVIDER` | `HKCR\.ext\shellex\{E357FCCD-…}` |
//! | 预览窗格（右侧大图） | `IPreviewHandler` | `CLSID_PREVIEW_HANDLER` | `HKCR\.ext\shellex\{8895b1c6-…}` |
//!
//! 两个能力**共用同一份缓存与同一套新鲜度判定**（都走 `cache` 模块），
//! 只是取到图之后的呈现方式不同：缩略图返回 `HBITMAP`，预览窗格把它画进宿主给的窗口。

pub mod cache;

#[cfg(windows)]
mod com;
#[cfg(windows)]
mod preview;

/// 本扩展的 CLSID。**不能改**：注册表与安装器都按它挂载/卸载。
///
/// 选固定值而不是运行时生成，是为了让"卸载时能删干净"与"升级时能覆盖同一个 CLSID"
/// 成为确定行为。
pub const CLSID_THUMBNAIL_PROVIDER: [u8; 16] = [
    0x7d, 0x3b, 0x9c, 0x14, 0x5f, 0x2a, 0x4e, 0x6b, 0x9c, 0x81, 0xa2, 0xd4, 0xf0, 0xe6, 0xb7, 0x13,
];

/// CLSID 的字符串形式（注册表与脚本里直接用这个）
pub fn clsid_string() -> String {
    clsid_to_string(CLSID_THUMBNAIL_PROVIDER)
}

/// 资源管理器查找缩略图处理程序的固定接口 ID（`IThumbnailProvider`，不是我们的 CLSID）
pub const IID_THUMBNAIL_PROVIDER_STRING: &str = "{E357FCCD-A995-4576-B01F-234630154E96}";

/// 预览窗格（`IPreviewHandler`）的 CLSID。
///
/// 与缩略图**必须分开**：两者是不同接口，资源管理器分别按不同 IID 去 `shellex` 下查找，
/// 同一个 CLSID 无法同时满足（`DllGetClassObject` 只能返回一个能 QI 到对应接口的对象）。
pub const CLSID_PREVIEW_HANDLER: [u8; 16] = [
    0x4a, 0x8c, 0x2f, 0x91, 0x3d, 0x57, 0x4c, 0x0a, 0xb2, 0xe4, 0x61, 0x9f, 0x8d, 0x35, 0xc0, 0x72,
];

/// 资源管理器查找预览处理程序的固定接口 ID（`IPreviewHandler`，不是我们的 CLSID）
pub const IID_PREVIEW_HANDLER_STRING: &str = "{8895B1C6-B41F-4C1C-A562-0D564250836F}";

/// 预览处理程序 CLSID 的字符串形式
pub fn preview_clsid_string() -> String {
    clsid_to_string(CLSID_PREVIEW_HANDLER)
}

/// 任意 16 字节 CLSID → 注册表格式字符串
pub fn clsid_to_string(bytes: [u8; 16]) -> String {
    format!(
        "{{{:02X}{:02X}{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}}}",
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8],
        bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clsid_字符串格式正确() {
        let text = clsid_string();
        assert_eq!(text, "{7D3B9C14-5F2A-4E6B-9C81-A2D4F0E6B713}");
        // 长度：8+4+4+4+12 十六进制 + 4 连字符 + 2 花括号
        assert_eq!(text.len(), 38);
        assert!(text.starts_with('{') && text.ends_with('}'));
    }

    #[test]
    fn iid_字符串是缩略图接口而不是clsid() {
        // 这两个值混淆会导致"注册表写了但资源管理器永不调用"，且毫无报错
        assert_ne!(IID_THUMBNAIL_PROVIDER_STRING.to_uppercase(), clsid_string());
        assert_eq!(IID_THUMBNAIL_PROVIDER_STRING.len(), 38);
    }

    #[test]
    fn 预览处理程序clsid与缩略图clsid必须不同() {
        // 同一个 CLSID 无法同时满足两个不同接口，混用会让其中一个能力永久失效且无报错
        assert_ne!(CLSID_PREVIEW_HANDLER, CLSID_THUMBNAIL_PROVIDER);
        assert_ne!(preview_clsid_string(), clsid_string());
        assert_eq!(preview_clsid_string(), "{4A8C2F91-3D57-4C0A-B2E4-619F8D35C072}");
        assert_eq!(preview_clsid_string().len(), 38);
    }

    #[test]
    fn 两个接口iid都是38位花括号格式且互不相同() {
        for iid in [IID_THUMBNAIL_PROVIDER_STRING, IID_PREVIEW_HANDLER_STRING] {
            assert_eq!(iid.len(), 38);
            assert!(iid.starts_with('{') && iid.ends_with('}'));
        }
        // 两个 IID 相同会让资源管理器两个能力都找不到处理程序
        assert_ne!(IID_THUMBNAIL_PROVIDER_STRING, IID_PREVIEW_HANDLER_STRING);
    }
}
