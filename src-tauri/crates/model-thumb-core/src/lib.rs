//! 模型缩略图缓存的**共享契约**。
//!
//! 这个 crate 同时被两方引用，是"缓存长什么样"的唯一事实源：
//! 1. 应用侧（`src-tauri/src/commands/thumbnail.rs`）负责写入；
//! 2. Windows Shell 缩略图扩展（`src-tauri/crates/model-thumb-shell`）负责读取。
//!
//! 两边一旦对文件名、哈希算法或元数据字段的理解出现分歧，表现就是"点了生成但资源管理器
//! 里还是不显示"，而且极难定位 —— 因此这里只放纯函数与纯数据结构，不碰文件系统，
//! 由两侧共用的单测钉死行为（含跨端一致性用例）。
//!
//! 设计要点：
//! - **缓存键只看路径**，不看文件内容：同一路径重新生成会覆盖同一组文件，不会无限堆积；
//!   代价是"移动/重命名文件后缩略图失联"，由 [`pick_relink_candidate`] 在未命中时补救；
//! - **新鲜度看文件本身**：元数据里记录源文件的 `size_bytes` 与 `modified_ms`，任一不符即视为过期，
//!   资源管理器回退系统默认图标（而不是显示一张过时的图）；
//! - **不使用默认哈希器**：`std::collections::hash_map::DefaultHasher` 明确不保证跨版本稳定，
//!   一旦变化会让所有旧缓存失联。这里用 FNV-1a 64，与项目里环境贴图命名保持同一套做法。

use std::path::Path;

use serde::{Deserialize, Serialize};

/// 缓存目录相对应用数据目录的名字（`<home>/.model-viewer/app/thumbs`）
pub const CACHE_DIR_NAME: &str = "thumbs";

/// 缩略图边长（像素）。256 是资源管理器常见缩略图尺寸的 2 倍，
/// 高 DPI 下也不至于糊；再大对抽屉里的观感没有收益，只是白占体积。
pub const THUMBNAIL_SIZE: u32 = 256;

/// 回配时允许的修改时间偏差（毫秒）。
///
/// 取值 2000 的依据：这是**最粗的常见文件系统精度**（FAT/exFAT 的修改时间是 2 秒粒度）。
/// 跨文件系统复制、网络共享、压缩包解压都可能把时间戳舍入到这个量级附近。
///
/// 为什么不干脆放弃 mtime 只用大小：同一个模型的不同版本常常大小相近但不是完全不同，
/// 而"大小 + 时间窗"两个条件一起用，误配概率极低。2 秒窗内还要"大小完全相同"，
/// 才可能被当成同一文件。
///
/// 为什么不取更大（如 1 小时）：会显著提高"同尺寸且同时间段的另一个模型"被误认的概率，
/// 而那正是本项目最不想出现的错误（显示错误的图比不显示更误导）。
pub const RELINK_MTIME_TOLERANCE_MS: u64 = 2_000;

/// 元数据 schema 版本。字段含义变化时递增，旧版本元数据会被当作过期处理。
pub const SCHEMA_VERSION: u32 = 1;

/// 支持的模型扩展名（与 `src-tauri/src/asset_scope.rs`、前端 `constants/formats.js` 一致）
pub const SUPPORTED_EXTENSIONS: &[&str] = &["glb", "gltf", "fbx", "obj", "stl", "ply", "3mf"];

/// 单张缩略图 PNG 的体积上限：防止损坏/恶意元数据指向一个巨大的文件把资源管理器拖死。
pub const MAX_THUMBNAIL_BYTES: u64 = 8 * 1024 * 1024;

/// 缓存的元数据（与 PNG 同名、后缀 `.json`）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailMeta {
    /// schema 版本；与 [`SCHEMA_VERSION`] 不等即为过期
    pub schema_version: u32,
    /// 源模型的绝对路径（原样保存，用于大小写/软链接差异下的二次确认与排障）
    pub source_path: String,
    /// 源模型文件的字节数
    pub source_size_bytes: u64,
    /// 源模型文件的修改时间（Unix 毫秒）
    pub source_modified_ms: u64,
    /// 生成时间（Unix 毫秒）
    pub generated_at_ms: u64,
    /// 图像边长（像素）
    pub image_px: u32,
}

/// 缓存键的来源字符串：**统一小写 + 统一分隔符**。
///
/// Windows 路径大小写不敏感：`C:\Models\a.glb` 与 `c:\models\A.GLB` 指的是同一个文件，
/// 资源管理器请求缩略图时给出的写法未必与用户当初打开时一致，因此键必须归一化。
/// 分隔符统一成 `/` 是为了让 `\\?\C:\...` 这类扩展前缀与普通路径得到稳定的结果。
pub fn normalize_key(path: &str) -> String {
    path.trim()
        .trim_start_matches(r"\\?\")
        .replace('\\', "/")
        .to_lowercase()
}

/// FNV-1a 64 位哈希。实现短、结果完全确定、跨版本稳定。
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// 路径 → 缓存键（十六进制，定长 16 位，可直接做文件名）
pub fn cache_key(path: &str) -> String {
    format!("{:016x}", fnv1a64(normalize_key(path).as_bytes()))
}

/// PNG 文件名
pub fn image_file_name(key: &str) -> String {
    format!("{key}.png")
}

/// 元数据文件名
pub fn meta_file_name(key: &str) -> String {
    format!("{key}.json")
}

/// 该扩展名是否受支持（大小写不敏感；不认路径，只认最后一段的扩展名）
pub fn is_supported_path(path: &str) -> bool {
    let extension = Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    SUPPORTED_EXTENSIONS.contains(&extension.as_str())
}

/// 源文件当前的"身份"：大小 + 修改时间。两者都可能因为重新导出而变化。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SourceIdentity {
    pub size_bytes: u64,
    pub modified_ms: u64,
}

/// 元数据是否仍然对得上当前源文件。
///
/// 判定刻意**从严**：任一项对不上就当作过期，让资源管理器回退默认图标。
/// 反过来（宽松复用旧图）会让用户看到一张与文件内容无关的图，比没有图更误导。
pub fn is_fresh(meta: &ThumbnailMeta, current: SourceIdentity) -> bool {
    meta.schema_version == SCHEMA_VERSION
        && meta.image_px > 0
        && meta.source_size_bytes == current.size_bytes
        && meta.source_modified_ms == current.modified_ms
}

/// 未命中时的"回配"判定：这个模型的缩略图是不是只是**换了路径**？
///
/// ## 为什么需要
///
/// 缓存键是**路径**的哈希，因此用户把 `a.glb` 从 `D:\x\` 移动到 `D:\y\`（或改名）之后，
/// 扩展按新路径算出的键在缓存里找不到任何东西 —— 明明图还在磁盘上，却回退成系统默认图标。
/// 这是路径作键的固有代价。
///
/// 补救思路：**同一个文件，大小与修改时间几乎不可能同时被别的文件撞上**。
/// 于是未命中时去扫一遍缓存目录的元数据，找 `size_bytes` 与 `modified_ms` 都与当前文件
/// 完全相同的旧记录，把它的图片当作这个文件的缩略图。
///
/// ## 为什么"多条匹配就放弃"
///
/// 如果一个文件被复制成了两份（大小与修改时间常常完全相同），或者两个文件恰好同大小同时间，
/// 匹配会不唯一。这时**宁可没有图，也不显示一张可能属于别人的图** ——
/// 这与 [`is_fresh`] 从严判定的立场一致：错误的图比缺图更误导。
///
/// ## 边界
///
/// - 纯函数：只做筛选，不读文件系统。调用方负责遍历目录、读出元数据。
/// - `current` 必须来自**当前文件现场读取**，不能复用旧元数据里的值。
/// - 返回值是"被选中的那份旧元数据"，调用方据此定位它的图片文件。
/// - 只接受 `schema_version` 自洽（调用方通常已用 [`validate_meta`] 过滤过）；
///   这里再判一次是为了不依赖调用顺序。
///
/// ## 为什么修改时间要留容差
///
/// 实测过：把文件复制到另一个目录后，修改时间会与原来差 **1 毫秒**
/// （真机案例 `1755399687084` vs `1755399687085`）—— 不同文件系统/网络共享的
/// 时间戳精度不一样（FAT 是 2 秒、NTFS 是 100 纳秒、SMB 还有自己的舍入），
/// 精确相等判定会让"明明是同一个文件"回配失败。
///
/// 因此用 [`RELINK_MTIME_TOLERANCE_MS`]。**大小仍然必须精确相等**：
/// 大小是强约束，放宽它会让"同尺寸的另一版模型"混进来；
/// 而 mtime 只在"大小已相同"之后用于进一步区分，稍有偏差不影响判断。
pub fn pick_relink_candidate<'a>(
    candidates: impl IntoIterator<Item = &'a ThumbnailMeta>,
    current: SourceIdentity,
) -> Option<&'a ThumbnailMeta> {
    let mut found: Option<&ThumbnailMeta> = None;
    for meta in candidates {
        if meta.schema_version != SCHEMA_VERSION || meta.image_px == 0 {
            continue;
        }
        // 大小必须精确相同
        if meta.source_size_bytes != current.size_bytes {
            continue;
        }
        // 修改时间允许容差内的偏差（跨文件系统复制会损失精度，真机实测有 1ms 差）
        if meta.source_modified_ms.abs_diff(current.modified_ms) > RELINK_MTIME_TOLERANCE_MS {
            continue;
        }
        // 已经有一个不同的候选了 → 说明不唯一，直接放弃
        if let Some(previous) = found {
            if previous.source_path != meta.source_path {
                return None;
            }
            // 同一路径的重复记录（理论上不该出现）继续，不算冲突
            continue;
        }
        found = Some(meta);
    }
    found
}

/// 校验一份元数据本身是否自洽（用于读取侧，不依赖源文件是否存在）
pub fn validate_meta(meta: &ThumbnailMeta) -> Result<(), &'static str> {
    if meta.schema_version != SCHEMA_VERSION {
        return Err("SCHEMA_MISMATCH");
    }
    if meta.image_px == 0 {
        return Err("IMAGE_SIZE_INVALID");
    }
    if meta.source_path.trim().is_empty() {
        return Err("SOURCE_PATH_EMPTY");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta_of(path: &str, size: u64, modified_ms: u64) -> ThumbnailMeta {
        ThumbnailMeta {
            schema_version: SCHEMA_VERSION,
            source_path: path.to_string(),
            source_size_bytes: size,
            source_modified_ms: modified_ms,
            generated_at_ms: 1_700_000_000_000,
            image_px: THUMBNAIL_SIZE,
        }
    }

    #[test]
    fn fnv1a64_标准向量() {
        assert_eq!(fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(fnv1a64(b"a"), 0xaf63_dc4c_8601_ec8c);
        assert_ne!(fnv1a64(b"a"), fnv1a64(b"b"));
    }

    #[test]
    fn normalize_key_统一大小写与分隔符() {
        assert_eq!(normalize_key(r"C:\Models\Cube.GLB"), "c:/models/cube.glb");
        assert_eq!(normalize_key("C:/Models/Cube.GLB"), "c:/models/cube.glb");
        // 扩展长度前缀（资源管理器可能这么给路径）
        assert_eq!(normalize_key(r"\\?\C:\models\cube.glb"), "c:/models/cube.glb");
        assert_eq!(normalize_key("  c:/a.glb  "), "c:/a.glb");
    }

    #[test]
    fn cache_key_大小写与分隔符无关但保留路径差异() {
        let a = cache_key(r"C:\Models\Cube.GLB");
        let b = cache_key("c:/models/cube.glb");
        assert_eq!(a, b, "同一文件的不同写法必须得到同一个键");

        assert_ne!(cache_key(r"C:\Models\cube.glb"), cache_key(r"C:\Models\other.glb"));
        // 不能只按文件名算键：同名文件在不同目录下是不同模型
        assert_ne!(cache_key(r"C:\a\cube.glb"), cache_key(r"D:\a\cube.glb"));
    }

    #[test]
    fn cache_key_定长十六进制() {
        let key = cache_key(r"C:\Models\Cube.GLB");
        assert_eq!(key.len(), 16);
        assert!(key.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn file_name_约定() {
        let key = cache_key("x.glb");
        assert_eq!(image_file_name(&key), format!("{key}.png"));
        assert_eq!(meta_file_name(&key), format!("{key}.json"));
    }

    #[test]
    fn is_supported_path_按扩展名判定() {
        for extension in SUPPORTED_EXTENSIONS {
            assert!(is_supported_path(&format!("a.{extension}")));
            assert!(is_supported_path(&format!(r"C:\m\a.{}", extension.to_uppercase())));
        }
        assert!(!is_supported_path("a.png"));
        assert!(!is_supported_path("a"));
        assert!(!is_supported_path(""));
        // 只认最后一段：目录名里带 .glb 不算
        assert!(!is_supported_path(r"C:\a.glb\file.txt"));
    }

    #[test]
    fn is_fresh_大小与时间任一不符即过期() {
        let meta = meta_of(r"C:\m\a.glb", 1024, 1_700_000_000_000);
        assert!(is_fresh(&meta, SourceIdentity { size_bytes: 1024, modified_ms: 1_700_000_000_000 }));
        assert!(!is_fresh(&meta, SourceIdentity { size_bytes: 2048, modified_ms: 1_700_000_000_000 }));
        assert!(!is_fresh(&meta, SourceIdentity { size_bytes: 1024, modified_ms: 1_700_000_000_001 }));
    }

    #[test]
    fn is_fresh_schema_版本不符即过期() {
        let mut meta = meta_of("a.glb", 1, 1);
        meta.schema_version = SCHEMA_VERSION + 1;
        assert!(!is_fresh(&meta, SourceIdentity { size_bytes: 1, modified_ms: 1 }));
    }

    #[test]
    fn is_fresh_边长为零视为无效() {
        let mut meta = meta_of("a.glb", 1, 1);
        meta.image_px = 0;
        assert!(!is_fresh(&meta, SourceIdentity { size_bytes: 1, modified_ms: 1 }));
    }

    #[test]
    fn validate_meta_各类畸形() {
        assert!(validate_meta(&meta_of("a.glb", 1, 1)).is_ok());

        let mut wrong_version = meta_of("a.glb", 1, 1);
        wrong_version.schema_version = 0;
        assert_eq!(validate_meta(&wrong_version), Err("SCHEMA_MISMATCH"));

        let mut zero_size = meta_of("a.glb", 1, 1);
        zero_size.image_px = 0;
        assert_eq!(validate_meta(&zero_size), Err("IMAGE_SIZE_INVALID"));

        let mut empty_path = meta_of("", 1, 1);
        empty_path.source_path = "  ".to_string();
        assert_eq!(validate_meta(&empty_path), Err("SOURCE_PATH_EMPTY"));
    }

    #[test]
    fn meta_json_字段名与往返() {
        let meta = meta_of(r"C:\m\a.glb", 1024, 1_700_000_000_000);
        let json = serde_json::to_string(&meta).unwrap();
        // 字段名是**跨端契约**：写成 snake_case 或改名字会让旧缓存全部失效
        assert!(json.contains("\"schemaVersion\""));
        assert!(json.contains("\"sourcePath\""));
        assert!(json.contains("\"sourceSizeBytes\""));
        assert!(json.contains("\"sourceModifiedMs\""));
        assert!(json.contains("\"generatedAtMs\""));
        assert!(json.contains("\"imagePx\""));
        assert_eq!(serde_json::from_str::<ThumbnailMeta>(&json).unwrap(), meta);
    }

    /// 跨端一致性：Shell 扩展侧只认这些常量，改任何一项都要两边同步
    #[test]
    fn 契约常量稳定() {
        assert_eq!(THUMBNAIL_SIZE, 256);
        assert_eq!(SCHEMA_VERSION, 1);
        assert_eq!(CACHE_DIR_NAME, "thumbs");
        assert_eq!(SUPPORTED_EXTENSIONS.len(), 7);
    }

    /// 回配：唯一匹配时应当选中它（用户移动/重命名文件后的救命通道）
    #[test]
    fn 回配_唯一匹配时选中旧记录() {
        let old = meta_of(r"D:\old\plane.glb", 37643204, 1_791_334_178_816);
        let other = meta_of(r"D:\old\other.glb", 12345, 1_700_000_000_000);
        let candidates = vec![old.clone(), other];

        // 当前文件（新路径）与原记录同大小同修改时间
        let current = SourceIdentity {
            size_bytes: 37643204,
            modified_ms: 1_791_334_178_816,
        };
        let picked = pick_relink_candidate(candidates.iter(), current).unwrap();
        assert_eq!(picked.source_path, r"D:\old\plane.glb");
    }

    /// 回配：两条记录都匹配时**必须放弃**（宁可没图，也不显示错误的图）
    #[test]
    fn 回配_多条匹配时放弃() {
        // 典型的"同一个文件复制成两份"：大小与修改时间完全相同
        let a = meta_of(r"D:\a\plane.glb", 37643204, 1_791_334_178_816);
        let b = meta_of(r"D:\b\plane-copy.glb", 37643204, 1_791_334_178_816);
        let candidates = vec![a, b];

        let current = SourceIdentity {
            size_bytes: 37643204,
            modified_ms: 1_791_334_178_816,
        };
        assert_eq!(pick_relink_candidate(candidates.iter(), current), None);
    }

    /// 回配：修改时间相差超过容差则不匹配（避免"同尺寸的另一版模型"串图）
    #[test]
    fn 回配_修改时间差异超出容差则不匹配() {
        let old = meta_of(r"D:\old\plane.glb", 37643204, 1_791_334_178_816);
        let candidates = vec![old];

        // 超出容差（容差是 2 秒，这里差 5 秒）
        let current = SourceIdentity {
            size_bytes: 37643204,
            modified_ms: 1_791_334_178_816 + 5_000,
        };
        assert!(pick_relink_candidate(candidates.iter(), current).is_none());
    }

    /// 回配：修改时间在容差内视为同一文件（跨文件系统复制会损失精度）
    ///
    /// 真机案例：复制到另一目录后 mtime 差了 1 毫秒，精确相等会误判成"不同文件"。
    #[test]
    fn 回配_修改时间在容差内视为同一文件() {
        let old = meta_of(r"D:\old\plane.glb", 37643204, 1_791_334_178_816);
        let candidates = vec![old.clone()];

        for delta in [1u64, 100, RELINK_MTIME_TOLERANCE_MS] {
            let current = SourceIdentity {
                size_bytes: 37643204,
                modified_ms: old.source_modified_ms + delta,
            };
            assert!(
                pick_relink_candidate(candidates.iter(), current).is_some(),
                "差 {delta}ms 在容差内，应视为同一文件"
            );
        }
    }

    /// 回配：大小不同时，即使时间完全一样也不匹配（大小是强约束）
    #[test]
    fn 回配_大小不同则绝不匹配() {
        let old = meta_of(r"D:\old\plane.glb", 37643204, 1_791_334_178_816);
        let candidates = vec![old];

        let current = SourceIdentity {
            size_bytes: 37643205, // 只差 1 字节
            modified_ms: 1_791_334_178_816,
        };
        assert!(pick_relink_candidate(candidates.iter(), current).is_none());
    }

    /// 回配：什么都没有时返回 None（不是 panic）
    #[test]
    fn 回配_空目录返回空() {
        let empty: Vec<ThumbnailMeta> = vec![];
        let current = SourceIdentity {
            size_bytes: 1,
            modified_ms: 2,
        };
        assert!(pick_relink_candidate(empty.iter(), current).is_none());
    }

    /// 回配：schema 版本不符的记录不参与（旧版本字段含义可能已变）
    #[test]
    fn 回配_忽略过期_schema() {
        let mut stale = meta_of(r"D:\old\plane.glb", 37643204, 1_791_334_178_816);
        stale.schema_version = SCHEMA_VERSION + 1;
        let candidates = vec![stale];

        let current = SourceIdentity {
            size_bytes: 37643204,
            modified_ms: 1_791_334_178_816,
        };
        assert!(pick_relink_candidate(candidates.iter(), current).is_none());
    }
}
