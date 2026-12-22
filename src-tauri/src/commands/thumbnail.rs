//! 手动生成「模型缩略图」的落盘命令。
//!
//! 用户打开模型、调到满意角度后点一下按钮，前端把**当前视角**渲染成一张正方形 PNG 传进来，
//! 这里把它写进应用数据目录的缩略图缓存，并附一份元数据。
//! Windows 资源管理器随后通过 Shell 扩展（`crates/model-thumb-shell`）读这份缓存。
//!
//! 三条硬约束：
//! 1. **绝不改动用户的模型目录**：缓存只写 `<应用数据目录>/thumbs`；
//! 2. **写到哪里不由前端决定**：目标文件名是「模型路径的 FNV 哈希」，前端只提供模型路径；
//! 3. **元数据与图片必须同源**：元数据记录源文件的大小与修改时间，任一变化即视为过期，
//!    资源管理器据此回退系统默认图标（宁可没图，也不显示一张与文件不符的图）。
//!
//! 缓存契约（文件名、字段名、哈希算法）由 `model_thumb_core` 统一定义，
//! Shell 扩展侧读的是同一份定义，两边各有一套单测钉着。

use std::path::{Path, PathBuf};

use serde::Serialize;

use model_thumb_core::{
    ThumbnailMeta, cache_key, image_file_name, is_supported_path, meta_file_name, SCHEMA_VERSION,
};

use crate::{app_state::now_ms, commands::screenshot::decode_base64, paths};

/// 把新生成的缩略图**直接写进资源管理器自己的缩略图缓存**。
///
/// ## 为什么必须是"写缓存"而不是"发通知"
///
/// 这一点在真机上做了完整的对照实验（`crates/model-thumb-shell/tests/bust_probe.rs`），
/// 结论是**所有通知手段都无效**：
///
/// | 手段 | 结果 |
/// |---|---|
/// | `SHCNE_UPDATEITEM` | 仍返回旧图 |
/// | `SHCNE_UPDATEITEM \| SHCNF_FLUSH` | 仍返回旧图 |
/// | 等待 1.5 秒后再取 | 仍返回旧图（不是异步延迟） |
/// | 换请求尺寸 96 | 仍返回旧图 |
/// | `SHCNE_UPDATEDIR`（父目录） | 仍返回旧图 |
/// | `SHCNE_ASSOCCHANGED` | 仍返回旧图 |
/// | 对照：全新路径取同一张图 | **正常拿到新图** |
///
/// 原因很清楚：Explorer 的 ThumbCache 以「源文件路径 + 修改时间 + 大小」为键。
/// 我们改的是 `<应用数据目录>/thumbs/*.png`，**源模型文件一个字节都没动**，
/// 所以无论发什么通知，Explorer 都认为"这张缩略图仍然有效"。
/// 而"改动源文件的修改时间"与本项目「绝不改动用户模型目录」的硬约束直接冲突，不能做。
///
/// 因此正解是 `IThumbnailStreamCache::SetThumbnailStream` —— 这是 Shell 提供的
/// **直接往缩略图缓存里写一条记录**的接口。
///
/// ## 必须按多个尺寸各写一遍（第二轮实测结论）
///
/// 只写一条记录是不够的：**Shell 缩略图缓存的键包含尺寸**。
/// 实测（`crates/model-thumb-shell/tests/size_probe.rs`）——先让全部尺寸都缓存"橙色"，
/// 然后**只按 256 写一次蓝色**，再逐个尺寸取回：
///
/// | 请求尺寸 | 结果 |
/// |---|---|
/// | 16 / 32 / 48 / 96 | **仍是橙色（旧图）** |
/// | 256 | 蓝色（新图） |
///
/// 原因：资源管理器按**当前视图的图标尺寸**请求缩略图（小图标 16、大图标 96、
/// 超大图标 256……），每种尺寸在缓存里是**独立的一条记录**。
/// 只更新 256 时，按 96 请求的用户仍然看到旧图 —— 这正是"更新预览图不起作用"的真凶。
///
/// 逐尺寸都写一遍之后，各尺寸全部变成蓝色（`512` 取不到是另一回事：
/// 超出源图尺寸时 Shell 返回空/黑，属正常行为）。
///
/// ## 边界
///
/// - 只在 Windows 上做；其它平台是空操作。
/// - 属于"尽力而为"：写缓存失败不影响缩略图已正确落盘这一事实（我们的 Shell 扩展
///   仍会在缓存被清掉后读到新图），因此失败只记日志、不向上抛错。
#[cfg(windows)]
fn push_to_shell_thumbnail_cache(source: &Path, png_bytes: &[u8]) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::System::Com::{CoCreateInstance, STREAM_SEEK_SET};
    use windows::Win32::UI::Shell::{
        IThumbnailStreamCache, SHCreateMemStream, ThumbnailStreamCache,
    };

    if !source.is_file() {
        // 没有对应的 Shell 条目可写（文件已被移走/删除），不算错误
        return Ok(());
    }

    let mut wide: Vec<u16> = source
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        // CLSID {CBE0FED3-4B91-4E90-8354-8A8C84EC6872}（windows crate 里的常量名
        // 与接口同名，容易看混：这里用的是 CLSID，不是 IID）
        let cache: IThumbnailStreamCache =
            CoCreateInstance(&ThumbnailStreamCache, None, windows::Win32::System::Com::CLSCTX_INPROC_SERVER)
                .map_err(|error| format!("COM 创建失败: {error}"))?;

        // 把 PNG 字节包成 IStream。SHCreateMemStream 会复制一份数据，因此
        // 传进去的切片在函数返回后即可释放。**流只建一次、反复使用**：
        // SetThumbnailStream 会把它读完，下次用之前需要 Seek 回开头。
        let stream = SHCreateMemStream(Some(png_bytes))
            .ok_or_else(|| "创建内存流失败".to_string())?;

        // 逐个尺寸各写一条。**不能只写 256**：资源管理器按当前视图的图标尺寸
        // （16/32/48/96/256…）分别请求，每种尺寸是缓存里独立的一条记录。
        // 实测只写 256 时，按 96 请求仍读到旧图 —— 那正是用户看到的"更新不起作用"。
        let mut failures: Vec<String> = Vec::new();
        for size_px in SHELL_CACHE_SIZES {
            // 每轮都要把流读回开头：上一轮 SetThumbnailStream 已把它读到末尾
            if let Err(error) = stream.Seek(0, STREAM_SEEK_SET, None) {
                failures.push(format!("{size_px}px 重置流失败: {error}"));
                continue;
            }

            let size = SIZE {
                cx: size_px as i32,
                cy: size_px as i32,
            };
            // cacheid = 0：不绑定特定缓存 ID（系统按路径 + 尺寸做键）
            if let Err(error) =
                cache.SetThumbnailStream(PCWSTR::from_raw(wide.as_mut_ptr()), 0, size, &stream)
            {
                failures.push(format!("{size_px}px: {error}"));
            }
        }

        // 全部尺寸都失败才算这次写缓存失败（部分成功仍能让部分视图刷新）
        if failures.len() == SHELL_CACHE_SIZES.len() {
            return Err(format!("全部尺寸写入失败: {}", failures.join("; ")));
        }
        if !failures.is_empty() {
            log::debug!("部分尺寸写入缩略图缓存失败（其余已成功）: {failures:?}");
        }
    }
    Ok(())
}

/// 需要写进资源管理器缩略图缓存的尺寸。
///
/// 取值依据资源管理器的图标尺寸档位（小 16 / 中 32 / 大 48 / 超大 96 / 巨 256），
/// 外加 64（部分视图与第三方程序会用）。全部写一遍成本很低（每个尺寸只是复制一份 PNG），
/// 但能保证**任何视图档位**都立刻看到新图。
///
/// 不写更大尺寸（如 512）：源图只有 256，超出源尺寸时 Shell 本来就取不到
/// （实测返回空/黑），写了没有意义。
#[cfg(windows)]
const SHELL_CACHE_SIZES: [u32; 6] = [16, 32, 48, 64, 96, 256];

#[cfg(not(windows))]
fn push_to_shell_thumbnail_cache(_source: &Path, _png_bytes: &[u8]) -> Result<(), String> {
    // 非 Windows 没有资源管理器的缩略图缓存
    Ok(())
}

/// PNG 文件头（8 字节）
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// IHDR 块在 PNG 里的固定位置：8 字节签名 + 4 字节长度 + 4 字节类型
const IHDR_OFFSET: usize = 16;

/// 落盘结果（前端 `save_model_thumbnail` 的返回体）
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedThumbnail {
    /// 缩略图 PNG 的绝对路径（便于界面提示"已生成到哪里"，也方便排障）
    pub path: String,
    /// 缓存键（十六进制），与元数据文件名一致
    pub key: String,
    pub bytes: usize,
    pub image_px: u32,
    /// true = 覆盖了同一模型的旧缩略图
    pub replaced: bool,
}

/// 源模型的"身份"：大小 + 修改时间（Unix 毫秒）。
/// 单独抽出来是因为它同时被"写入"和"判定过期"两处使用，必须口径一致。
fn source_identity(source: &Path) -> Result<(u64, u64), String> {
    let metadata = std::fs::metadata(source)
        .map_err(|error| format!("THUMBNAIL_SOURCE_UNREADABLE: 读取模型信息失败（{error}）"))?;
    if !metadata.is_file() {
        return Err("THUMBNAIL_SOURCE_INVALID: 目标不是文件".to_string());
    }
    let size = metadata.len();
    let modified_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        // 取不到修改时间的文件系统极少见；退化成 0 只影响"是否过期"的判定，
        // 不会让生成失败 —— 但这一条**必须**与读取侧保持一致（读取侧同样退化成 0）。
        .unwrap_or(0);
    Ok((size, modified_ms))
}

/// 解析 PNG 的 IHDR，取出宽高（纯函数，便于单测）。
///
/// 只读文件头的 24 字节，不做完整解码：这里的目的仅仅是"确认前端传来的是正方形 PNG"
/// 以及"记进元数据的边长是真的"，引入一个完整 PNG 解码器不值得。
pub fn png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < IHDR_OFFSET + 8 {
        return None;
    }
    if bytes[..8] != PNG_SIGNATURE {
        return None;
    }
    // IHDR 必须是第一个块
    if &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if width == 0 || height == 0 {
        return None;
    }
    Some((width, height))
}

/// 校验源模型路径：必须存在、是文件、且是受支持的模型格式。
///
/// 为什么强制校验扩展名：这条命令只该为"用户确实打开的模型"服务。
/// 不校验的话，前端（或一次错误的调用）就能借它往缓存目录里塞任意命名的文件。
pub fn validate_source(source: &Path) -> Result<(), String> {
    if !source.exists() {
        return Err(format!("THUMBNAIL_SOURCE_MISSING: 模型文件不存在（{}）", paths::log_target(source)));
    }
    let is_file = std::fs::metadata(source)
        .map_err(|error| format!("THUMBNAIL_SOURCE_UNREADABLE: {error}"))?
        .is_file();
    if !is_file {
        return Err("THUMBNAIL_SOURCE_INVALID: 目标不是文件".to_string());
    }
    let path_text = source.to_string_lossy();
    if !is_supported_path(&path_text) {
        return Err("THUMBNAIL_SOURCE_INVALID: 只支持受支持的三维模型格式".to_string());
    }
    Ok(())
}

/// 校验图像数据：必须是 PNG，且必须是正方形。
///
/// 正方形是**契约的一部分**：资源管理器缩略图格子是方的，非方图要么被裁、要么留黑边，
/// 与其让系统替我们决定，不如在写入时就把关。
pub fn validate_image(bytes: &[u8]) -> Result<u32, String> {
    if bytes.is_empty() {
        return Err("THUMBNAIL_DECODE_FAILED: 图像数据为空".to_string());
    }
    let (width, height) = png_dimensions(bytes)
        .ok_or_else(|| "THUMBNAIL_DECODE_FAILED: 解码结果不是合法的 PNG 图像".to_string())?;
    if width != height {
        return Err(format!(
            "THUMBNAIL_NOT_SQUARE: 缩略图必须是正方形（收到 {width}×{height}）"
        ));
    }
    Ok(width)
}

/// 同步实现（命令层搬到 blocking 线程池）。
///
/// `cache_dir` 显式传入以便测试用临时目录；生产路径由 [`paths::thumbnail_dir`] 给出。
///
/// 生产路径走 [`save_decoded_blocking`]（命令层已经先解码过一次，同一份字节还要写进
/// 资源管理器缓存）；这个 base64 入口只供测试使用，保留它是为了测试能直接喂原始输入。
#[cfg(test)]
pub fn save_blocking(
    source: &Path,
    cache_dir: &Path,
    base64: &str,
) -> Result<SavedThumbnail, String> {
    let bytes = decode_base64(base64).map_err(|detail| format!("THUMBNAIL_DECODE_FAILED: {detail}"))?;
    save_decoded_blocking(source, cache_dir, &bytes)
}

/// 与 [`save_blocking`] 相同，但输入是**已解码的 PNG 字节**。
///
/// 拆出来的理由：命令层需要同一份字节去写资源管理器的缩略图缓存，
/// 若在那里再解码一次 base64，不仅慢，还会让"落盘的内容"与"写进 Shell 缓存的内容"
/// 存在两处来源（一旦不一致就是极难查的"两张图不一样"）。
pub fn save_decoded_blocking(
    source: &Path,
    cache_dir: &Path,
    bytes: &[u8],
) -> Result<SavedThumbnail, String> {
    validate_source(source)?;

    let image_px = validate_image(&bytes)?;

    let (size_bytes, modified_ms) = source_identity(source)?;
    let source_path = source.to_string_lossy().into_owned();
    let key = cache_key(&source_path);
    let image_path = cache_dir.join(image_file_name(&key));
    let meta_path = cache_dir.join(meta_file_name(&key));
    let replaced = image_path.is_file() || meta_path.is_file();

    paths::ensure_dir(cache_dir)?;

    // 先写图片再写元数据：元数据是"这张图有效"的宣告，必须最后落盘。
    // 反过来的话，中途失败会留下一份**指向不存在图片**的元数据，读取侧虽然会退化成
    // 默认图标，但会一直白跑 IO。
    std::fs::write(&image_path, &bytes).map_err(|error| {
        format!(
            "THUMBNAIL_WRITE_FAILED: 写入缩略图失败（{}）: {error}",
            paths::log_target(&image_path)
        )
    })?;

    let meta = ThumbnailMeta {
        schema_version: SCHEMA_VERSION,
        source_path,
        source_size_bytes: size_bytes,
        source_modified_ms: modified_ms,
        generated_at_ms: now_ms(),
        image_px,
    };
    let meta_json = serde_json::to_string(&meta)
        .map_err(|error| format!("THUMBNAIL_META_FAILED: 序列化元数据失败: {error}"))?;
    if let Err(error) = std::fs::write(&meta_path, meta_json.as_bytes()) {
        // 元数据没写成功时，图片留着也没人能认出来 —— 一并清掉，避免缓存目录堆积孤儿文件
        std::fs::remove_file(&image_path).ok();
        return Err(format!(
            "THUMBNAIL_META_FAILED: 写入元数据失败（{}）: {error}",
            paths::log_target(&meta_path)
        ));
    }

    Ok(SavedThumbnail {
        path: image_path.to_string_lossy().into_owned(),
        key,
        bytes: bytes.len(),
        image_px,
        replaced,
    })
}

/// 为当前打开的模型生成/更新缩略图。
///
/// 前端在**同一个同步任务**里渲染并读出像素后调用（见 `ViewerEngine.captureImage`），
/// 因此这里拿到的永远是"用户此刻看到的画面"。
#[tauri::command]
pub async fn save_model_thumbnail(model_path: String, base64: String) -> Result<SavedThumbnail, String> {
    // 日志只记末段文件名：模型常在用户目录下，完整路径会带出用户名与磁盘结构
    log::info!(
        "save_model_thumbnail 开始: {}（base64 {} 字符）",
        paths::log_target(Path::new(&model_path)),
        base64.len()
    );

    let source = PathBuf::from(&model_path);
    let cache_dir = paths::thumbnail_dir()?;

    // 先在阻塞线程池里解码一次：拿到**解码后的 PNG 字节**，后面写 Shell 缓存时要原样复用。
    // 不解码两遍：base64 一份可达数百 KB，重复解码既慢又容易在两次解码之间产生分歧。
    let decoded = tauri::async_runtime::spawn_blocking(move || decode_base64(&base64))
        .await
        .map_err(|error| format!("THUMBNAIL_DECODE_FAILED: 内部任务失败 {error}"))?
        .map_err(|detail| format!("THUMBNAIL_DECODE_FAILED: {detail}"))?;

    let png_bytes = decoded.clone();
    let cache_dir_for_save = cache_dir.clone();
    let source_for_save = source.clone();

    let saved = tauri::async_runtime::spawn_blocking(move || {
        save_decoded_blocking(&source_for_save, &cache_dir_for_save, &decoded)
    })
    .await
    .map_err(|error| format!("THUMBNAIL_WRITE_FAILED: 内部任务失败 {error}"))?
    .map_err(|error| {
        log::warn!("save_model_thumbnail 失败: {error}");
        error
    })?;

    log::info!(
        "save_model_thumbnail 完成: key={} {}×{} {} 字节（覆盖旧图={}）",
        saved.key,
        saved.image_px,
        saved.image_px,
        saved.bytes,
        saved.replaced
    );

    // 把新图**直接写进资源管理器自己的缩略图缓存**。
    //
    // 只发通知是不够的（真机对照实验证实所有 SHChangeNotify 变体都无效，见函数注释）：
    // Explorer 以「源文件路径 + 修改时间 + 大小」为缓存键，而我们只改了应用缓存目录里的
    // PNG，源模型文件没动，所以它永远认为旧图有效。
    //
    // 失败不影响缩略图本身已经正确落盘（我们的 Shell 扩展在缓存被清掉后仍会读到新图），
    // 因此只记日志、不返回错误。
    if let Err(error) = push_to_shell_thumbnail_cache(Path::new(&model_path), &png_bytes) {
        log::warn!("写入资源管理器缩略图缓存失败（不影响已生成的文件）: {error}");
    }

    Ok(saved)
}

/// 删除某个模型的缩略图缓存（供"清除缩略图"用；文件不存在不算错误）。
#[tauri::command]
pub async fn delete_model_thumbnail(model_path: String) -> Result<bool, String> {
    let cache_dir = paths::thumbnail_dir()?;
    let source = PathBuf::from(&model_path);
    let key = cache_key(&source.to_string_lossy());

    log::info!(
        "delete_model_thumbnail: {} key={key}",
        paths::log_target(&source)
    );

    let removed = tauri::async_runtime::spawn_blocking(move || {
        let image = cache_dir.join(image_file_name(&key));
        let meta = cache_dir.join(meta_file_name(&key));
        let mut removed = false;
        for path in [image, meta] {
            if path.is_file() {
                std::fs::remove_file(&path).map_err(|error| {
                    format!("THUMBNAIL_DELETE_FAILED: 删除失败（{}）: {error}", paths::log_target(&path))
                })?;
                removed = true;
            }
        }
        Ok::<bool, String>(removed)
    })
    .await
    .map_err(|error| format!("THUMBNAIL_DELETE_FAILED: 内部任务失败 {error}"))??;

    Ok(removed)
}

/// 列出缓存目录里的条目数（排障与设置页用；不返回具体路径）
#[tauri::command]
pub async fn thumbnail_cache_stats() -> Result<ThumbnailCacheStats, String> {
    let cache_dir = paths::thumbnail_dir()?;
    let stats = tauri::async_runtime::spawn_blocking(move || {
        let mut images = 0usize;
        let mut metas = 0usize;
        let mut bytes = 0u64;
        if let Ok(entries) = std::fs::read_dir(&cache_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                match path.extension().and_then(|value| value.to_str()) {
                    Some("png") => {
                        images += 1;
                        if let Ok(metadata) = entry.metadata() {
                            bytes += metadata.len();
                        }
                    }
                    Some("json") => metas += 1,
                    _ => {}
                }
            }
        }
        ThumbnailCacheStats { images, metas, bytes }
    })
    .await
    .map_err(|error| format!("THUMBNAIL_STATS_FAILED: 内部任务失败 {error}"))?;

    Ok(stats)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailCacheStats {
    pub images: usize,
    pub metas: usize,
    pub bytes: u64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mv-thumb-{}-{tag}-{}",
            std::process::id(),
            now_ms()
        ));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 最小合法 PNG：签名 + IHDR（含真实宽高）+ 一小段载荷。
    /// 只要求 `png_dimensions` 能解析，不做完整解码。
    fn png_bytes(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = PNG_SIGNATURE.to_vec();
        bytes.extend_from_slice(&13u32.to_be_bytes()); // IHDR 数据长度
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0]); // 位深/颜色类型/压缩/滤波/隔行
        bytes
    }

    fn base64_of(bytes: &[u8]) -> String {
        const ALPHABET: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let mut buffer = 0u32;
            for (index, byte) in chunk.iter().enumerate() {
                buffer |= (*byte as u32) << (16 - index * 8);
            }
            let padding = 3 - chunk.len();
            for group in 0..4 {
                if group >= 4 - padding {
                    out.push('=');
                } else {
                    let index = ((buffer >> (18 - group * 6)) & 0x3F) as usize;
                    out.push(ALPHABET[index] as char);
                }
            }
        }
        out
    }

    fn write_model(dir: &Path, name: &str, payload: &[u8]) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, payload).unwrap();
        path
    }

    #[test]
    fn png_dimensions_解析宽高() {
        assert_eq!(png_dimensions(&png_bytes(256, 256)), Some((256, 256)));
        assert_eq!(png_dimensions(&png_bytes(128, 64)), Some((128, 64)));
    }

    #[test]
    fn png_dimensions_拒绝非png与畸形数据() {
        assert_eq!(png_dimensions(b"GIF89a-not-a-png"), None);
        assert_eq!(png_dimensions(&[]), None);
        assert_eq!(png_dimensions(&PNG_SIGNATURE), None, "只有签名没有 IHDR 不够");

        // 非法：宽为 0
        assert_eq!(png_dimensions(&png_bytes(0, 10)), None);

        // 签名对但第一个块不是 IHDR
        let mut wrong_chunk = PNG_SIGNATURE.to_vec();
        wrong_chunk.extend_from_slice(&13u32.to_be_bytes());
        wrong_chunk.extend_from_slice(b"IDAT");
        wrong_chunk.extend_from_slice(&1u32.to_be_bytes());
        wrong_chunk.extend_from_slice(&1u32.to_be_bytes());
        wrong_chunk.extend_from_slice(&[8, 6, 0, 0, 0]);
        assert_eq!(png_dimensions(&wrong_chunk), None);
    }

    #[test]
    fn validate_image_要求正方形() {
        assert_eq!(validate_image(&png_bytes(256, 256)).unwrap(), 256);

        let not_square = validate_image(&png_bytes(320, 200)).unwrap_err();
        assert!(not_square.starts_with("THUMBNAIL_NOT_SQUARE"));
        assert!(not_square.contains("320×200"));

        assert!(validate_image(&[]).unwrap_err().contains("图像数据为空"));
        assert!(validate_image(b"not-a-png").unwrap_err().contains("不是合法的 PNG"));
    }

    #[test]
    fn validate_source_按扩展名与存在性把关() {
        let dir = temp_dir("validate");
        let glb = write_model(&dir, "cube.glb", b"glTF");
        assert!(validate_source(&glb).is_ok());

        // 大小写不敏感
        let upper = write_model(&dir, "CUBE.GLB", b"glTF");
        assert!(validate_source(&upper).is_ok());

        // 不支持的扩展名
        let png = write_model(&dir, "cube.png", b"\x89PNG");
        assert!(validate_source(&png).unwrap_err().contains("只支持"));

        // 不存在
        assert!(validate_source(&dir.join("missing.glb"))
            .unwrap_err()
            .starts_with("THUMBNAIL_SOURCE_MISSING"));

        // 目录而不是文件
        let sub = dir.join("sub.glb");
        std::fs::create_dir_all(&sub).unwrap();
        assert!(validate_source(&sub).unwrap_err().starts_with("THUMBNAIL_SOURCE_INVALID"));

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn save_blocking_写入图片与元数据() {
        let dir = temp_dir("save");
        let cache = dir.join("cache");
        let model = write_model(&dir, "cube.glb", b"glTF-payload");
        let payload = png_bytes(256, 256);

        let saved = save_blocking(&model, &cache, &base64_of(&payload)).unwrap();
        assert!(!saved.replaced);
        assert_eq!(saved.bytes, payload.len());
        assert_eq!(saved.image_px, 256);
        assert_eq!(saved.key.len(), 16);

        let image_path = cache.join(image_file_name(&saved.key));
        let meta_path = cache.join(meta_file_name(&saved.key));
        assert_eq!(std::fs::read(&image_path).unwrap(), payload);
        assert!(meta_path.is_file());

        // 元数据必须与源文件对得上
        let meta: ThumbnailMeta =
            serde_json::from_slice(&std::fs::read(&meta_path).unwrap()).unwrap();
        assert_eq!(meta.schema_version, SCHEMA_VERSION);
        assert_eq!(meta.image_px, 256);
        assert_eq!(meta.source_size_bytes, b"glTF-payload".len() as u64);
        assert_eq!(
            meta.source_modified_ms,
            std::fs::metadata(&model)
                .unwrap()
                .modified()
                .unwrap()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis() as u64
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn save_blocking_同一模型重复生成覆盖旧图() {
        let dir = temp_dir("overwrite");
        let cache = dir.join("cache");
        let model = write_model(&dir, "cube.glb", b"v1");

        let first = save_blocking(&model, &cache, &base64_of(&png_bytes(256, 256))).unwrap();
        assert!(!first.replaced);

        let second = save_blocking(&model, &cache, &base64_of(&png_bytes(200, 200))).unwrap();
        assert!(second.replaced, "同一路径必须落在同一个键上");
        assert_eq!(second.key, first.key);
        // 目录里只有一组文件，没有堆积
        assert_eq!(std::fs::read_dir(&cache).unwrap().count(), 2);
        assert_eq!(second.image_px, 200);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn save_blocking_拒绝非正方形与畸形输入且不留残文件() {
        let dir = temp_dir("reject");
        let cache = dir.join("cache");
        let model = write_model(&dir, "cube.glb", b"payload");

        let not_square = save_blocking(&model, &cache, &base64_of(&png_bytes(300, 200))).unwrap_err();
        assert!(not_square.starts_with("THUMBNAIL_NOT_SQUARE"));

        let bad_base64 = save_blocking(&model, &cache, "###").unwrap_err();
        assert!(bad_base64.starts_with("THUMBNAIL_DECODE_FAILED"));

        let empty = save_blocking(&model, &cache, "").unwrap_err();
        assert!(empty.starts_with("THUMBNAIL_DECODE_FAILED"));

        // 失败路径不应留下任何文件
        assert!(!cache.exists() || std::fs::read_dir(&cache).unwrap().count() == 0);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn save_blocking_源文件变化后元数据不再新鲜() {
        let dir = temp_dir("stale");
        let cache = dir.join("cache");
        let model = write_model(&dir, "cube.glb", b"v1");

        let saved = save_blocking(&model, &cache, &base64_of(&png_bytes(256, 256))).unwrap();
        let meta_path = cache.join(meta_file_name(&saved.key));
        let meta: ThumbnailMeta = serde_json::from_slice(&std::fs::read(&meta_path).unwrap()).unwrap();

        // 内容长度变化 → 大小对不上 → 过期
        std::fs::write(&model, b"v2-longer-payload").unwrap();
        assert!(!model_thumb_core::is_fresh(
            &meta,
            model_thumb_core::SourceIdentity {
                size_bytes: std::fs::metadata(&model).unwrap().len(),
                modified_ms: meta.source_modified_ms,
            }
        ));

        std::fs::remove_dir_all(&dir).ok();
    }
}
