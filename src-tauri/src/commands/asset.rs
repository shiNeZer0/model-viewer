//! 文件探测与 asset 协议授权相关命令。
//!
//! 全部命令都是 `async`，文件 IO 通过 `spawn_blocking` 移到线程池，避免阻塞主线程；
//! 每个命令的关键节点都有日志，便于通过 `~/.model-viewer/app/app.log` 排障。

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::{
    app_state::{AppState, GrantRecord},
    asset_scope::{
        ensure_dir_grantable, extension_label, is_zip_container, plan_grant, sniff_format,
        GrantError, GrantMode, GrantPlan, ModelFormat, MAX_GRANTED_PATHS, PROBE_HEAD_BYTES,
    },
    paths::log_target,
};

/// 打开模型前的探测结果（前端 `probe_model_file` 的返回体）
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileProbe {
    pub path: String,
    pub file_name: String,
    pub exists: bool,
    pub format: Option<String>,
    pub sniffed_format: Option<String>,
    pub mismatched: bool,
    pub size_bytes: u64,
    pub modified_at_ms: Option<u64>,
    pub is_zip_container: bool,
}

/// 单条授权结果
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetGrant {
    pub path: String,
    pub file_name: String,
    pub format: String,
    pub size_bytes: u64,
    pub granted_directory: Option<String>,
    pub granted_recursive: bool,
    pub newly_granted: bool,
}

/// 单条授权失败（批量调用时不想因一个坏文件丢掉全部结果）
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantFailure {
    pub path: String,
    pub code: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AllowReport {
    pub grants: Vec<AssetGrant>,
    pub errors: Vec<GrantFailure>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantInfo {
    pub path: String,
    pub is_directory: bool,
    pub recursive: bool,
    pub granted_at_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevokeReport {
    pub revoked: usize,
}

/// 读取文件头部用于格式嗅探；一次 read 可能不足量，这里循环补齐
fn read_head(path: &Path, max_bytes: usize) -> Result<Vec<u8>, GrantError> {
    use std::io::Read;

    let mut file = std::fs::File::open(path).map_err(|error| GrantError::from_io(error, path))?;
    let mut buffer = vec![0u8; max_bytes];
    let mut filled = 0usize;
    while filled < max_bytes {
        match file.read(&mut buffer[filled..]) {
            Ok(0) => break,
            Ok(read) => filled += read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(GrantError::from_io(error, path)),
        }
    }
    buffer.truncate(filled);
    Ok(buffer)
}

fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn modified_at_ms(metadata: &std::fs::Metadata) -> Option<u64> {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
}

fn probe_blocking(path: &Path) -> Result<FileProbe, GrantError> {
    if !path.exists() {
        return Err(GrantError::FileNotFound(path.to_path_buf()));
    }
    let metadata = std::fs::metadata(path).map_err(|error| GrantError::from_io(error, path))?;
    if !metadata.is_file() {
        return Err(GrantError::NotAFile(path.to_path_buf()));
    }

    let declared = ModelFormat::from_path(path);
    if declared.is_none() {
        return Err(GrantError::UnsupportedFormat(extension_label(path)));
    }

    let head = read_head(path, PROBE_HEAD_BYTES)?;
    let sniffed = sniff_format(&head, metadata.len());
    let mismatched = matches!((declared, sniffed), (Some(a), Some(b)) if a != b);

    Ok(FileProbe {
        path: path.to_string_lossy().into_owned(),
        file_name: file_name_of(path),
        exists: true,
        format: declared.map(|format| format.as_str().to_string()),
        sniffed_format: sniffed.map(|format| format.as_str().to_string()),
        mismatched,
        size_bytes: metadata.len(),
        modified_at_ms: modified_at_ms(&metadata),
        is_zip_container: is_zip_container(&head),
    })
}

struct PreparedGrant {
    plan: GrantPlan,
    size_bytes: u64,
}

/// 测试里需要对 `prepare_grant` 的失败结果断言，因此要有 Debug
impl std::fmt::Debug for PreparedGrant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PreparedGrant")
            .field("plan", &self.plan)
            .field("size_bytes", &self.size_bytes)
            .finish()
    }
}

fn prepare_grant(path: &Path, mode: GrantMode) -> Result<PreparedGrant, GrantError> {
    if !path.exists() {
        return Err(GrantError::FileNotFound(path.to_path_buf()));
    }
    let metadata = std::fs::metadata(path).map_err(|error| GrantError::from_io(error, path))?;
    if !metadata.is_file() {
        return Err(GrantError::NotAFile(path.to_path_buf()));
    }

    let plan = plan_grant(path, mode)?;
    ensure_dir_grantable(&plan, dirs::home_dir().as_deref())?;

    Ok(PreparedGrant {
        plan,
        size_bytes: metadata.len(),
    })
}

/// 把授权计划落到 asset 协议 scope 上。已覆盖则跳过（幂等），返回是否新授予。
fn apply_grant(app: &AppHandle, state: &AppState, prepared: &PreparedGrant) -> Result<bool, GrantError> {
    let plan = &prepared.plan;
    let (target, is_dir, recursive) = match &plan.dir {
        Some(dir) => (dir.clone(), true, plan.recursive),
        None => (plan.file.clone(), false, false),
    };

    if state.covers(&target, is_dir, recursive) {
        return Ok(false);
    }
    if state.len() >= MAX_GRANTED_PATHS {
        return Err(GrantError::LimitExceeded(MAX_GRANTED_PATHS));
    }

    let scope = app.asset_protocol_scope();
    let applied = if is_dir {
        scope.allow_directory(&target, recursive)
    } else {
        scope.allow_file(&target)
    };
    applied.map_err(|error| GrantError::ScopeApply(error.to_string()))?;

    state.insert(GrantRecord::new(target, is_dir, recursive));
    Ok(true)
}

/// 探测模型文件：存在性、扩展名、真实格式（魔数）、大小与修改时间。
/// 失败时返回带错误码的字符串（如 `UNSUPPORTED_FORMAT: .txt`）。
#[tauri::command]
pub async fn probe_model_file(path: String) -> Result<FileProbe, String> {
    // 日志只记末段文件名（见 paths::log_target）：完整路径会暴露用户名与磁盘结构，
    // 而排障需要的只是"哪个文件、什么格式、多大"。
    log::info!("probe_model_file 开始: {}", log_target(Path::new(&path)));
    let target = PathBuf::from(&path);

    let probe = tauri::async_runtime::spawn_blocking(move || probe_blocking(&target))
        .await
        .map_err(|error| format!("PROBE_FAILED: 内部任务失败 {error}"))?
        .map_err(|error| {
            let code = error.code();
            log::warn!("probe_model_file 失败: {code}");
            code
        })?;

    log::info!(
        "probe_model_file 完成: {} 扩展名={:?} 嗅探={:?} 大小={} 字节",
        probe.file_name,
        probe.format,
        probe.sniffed_format,
        probe.size_bytes
    );
    Ok(probe)
}

/// 为用户选中的（或拖入的）模型文件授予 asset 协议读取权限。
///
/// 单文件调用时，若失败直接以 `Err(错误码)` 返回；批量调用（如启动时回灌历史授权）
/// 则逐条返回，避免一个坏路径让全部授权作废。
#[tauri::command]
pub async fn allow_asset_paths(
    app: AppHandle,
    paths: Vec<String>,
    grant_mode: Option<String>,
    state: State<'_, AppState>,
) -> Result<AllowReport, String> {
    let mode = GrantMode::parse(grant_mode.as_deref()).map_err(|error| error.code())?;
    let requested_count = paths.len();
    let targets: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
    log::info!("allow_asset_paths 开始: {requested_count} 个路径, 模式={mode:?}");

    let prepared = tauri::async_runtime::spawn_blocking(move || {
        targets
            .into_iter()
            .map(|path| {
                let result = prepare_grant(&path, mode);
                (path, result)
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|error| format!("GRANT_FAILED: 内部任务失败 {error}"))?;

    let mut report = AllowReport {
        grants: Vec::new(),
        errors: Vec::new(),
    };

    for (path, result) in prepared {
        match result {
            Err(error) => {
                let code = error.code();
                log::warn!("授权失败 {}: {code}", log_target(&path));
                report.errors.push(GrantFailure {
                    path: path.to_string_lossy().into_owned(),
                    code,
                });
            }
            Ok(prepared_grant) => match apply_grant(&app, &state, &prepared_grant) {
                Ok(newly_granted) => {
                    let plan = &prepared_grant.plan;
                    // 目录名也走 log_target：整树授权得到的是父目录，同样不该带出完整路径
                    log::info!(
                        "授权成功 {}: 目录={:?} 递归={} 新增={}",
                        log_target(&path),
                        plan.dir.as_deref().map(log_target),
                        plan.recursive,
                        newly_granted
                    );
                    report.grants.push(AssetGrant {
                        path: path.to_string_lossy().into_owned(),
                        file_name: file_name_of(&path),
                        format: plan.format.as_str().to_string(),
                        size_bytes: prepared_grant.size_bytes,
                        granted_directory: plan
                            .dir
                            .as_ref()
                            .map(|dir| dir.to_string_lossy().into_owned()),
                        granted_recursive: plan.dir.is_some() && plan.recursive,
                        newly_granted,
                    });
                }
                Err(error) => {
                    let code = error.code();
                    log::warn!("授权落地失败 {}: {code}", log_target(&path));
                    report.errors.push(GrantFailure {
                        path: path.to_string_lossy().into_owned(),
                        code,
                    });
                }
            },
        }
    }

    log::info!(
        "allow_asset_paths 完成: 成功 {} 条, 失败 {} 条",
        report.grants.len(),
        report.errors.len()
    );

    if requested_count == 1 && report.grants.is_empty() && report.errors.len() == 1 {
        return Err(report.errors.remove(0).code);
    }

    Ok(report)
}

/// 本次运行期间已授予的路径清单（供设置页展示）
#[tauri::command]
pub async fn list_asset_grants(state: State<'_, AppState>) -> Result<Vec<GrantInfo>, String> {
    let grants = state
        .snapshot()
        .into_iter()
        .map(|record| GrantInfo {
            path: record.path.to_string_lossy().into_owned(),
            is_directory: record.is_dir,
            recursive: record.recursive,
            granted_at_ms: record.granted_at_ms,
        })
        .collect::<Vec<_>>();
    log::info!("list_asset_grants: {} 条", grants.len());
    Ok(grants)
}

/// 撤销全部授权。
///
/// Tauri 的 scope 没有“清空”接口，但 `forbid_*` 的优先级高于 allow（见 tauri scope 源码注释），
/// 因此对每个已授权路径追加禁止规则即可达到撤销效果。
#[tauri::command]
pub async fn revoke_asset_grants(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RevokeReport, String> {
    let records = state.clear();
    let scope = app.asset_protocol_scope();
    let mut revoked = 0usize;

    for record in &records {
        let result = if record.is_dir {
            scope.forbid_directory(&record.path, record.recursive)
        } else {
            scope.forbid_file(&record.path)
        };
        match result {
            Ok(()) => revoked += 1,
            Err(error) => log::error!("撤销授权失败 {}: {error}", log_target(&record.path)),
        }
    }

    log::info!("revoke_asset_grants: 已撤销 {revoked}/{} 条", records.len());
    Ok(RevokeReport { revoked })
}

#[cfg(test)]
mod tests {
    //! 这一层是最敏感的 IPC 边界（命令直接由 WebView 调用），但此前 **0 测试**：
    //! `asset_scope` / `app_state` 的测试只覆盖纯路径与纯状态，`exists / is_file / 组装`
    //! 这些真正会因平台差异出错的分支没人守。
    //!
    //! 这里只测**不依赖 Tauri 运行时**的部分（`probe_blocking` / `prepare_grant`）；
    //! `apply_grant` 需要 `AppHandle`，其"幂等短路"逻辑由 `app_state::covers` 的测试间接覆盖。

    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_path(file_name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!("mv-asset-{}-{stamp}-{file_name}", std::process::id()))
    }

    /// 写一个内容自定义的临时文件，返回路径（调用方负责清理）
    fn write_temp(file_name: &str, payload: &[u8]) -> PathBuf {
        let path = temp_path(file_name);
        std::fs::write(&path, payload).unwrap();
        path
    }

    /// 测试收尾：断言失败时也要清理，否则 `%TEMP%` 会残留一堆 mv-asset-* 文件。
    /// 用 Drop 守卫而不是在每个用例末尾手写 `remove_file`。
    struct TempFile(PathBuf);

    impl TempFile {
        fn new(file_name: &str, payload: &[u8]) -> Self {
            Self(write_temp(file_name, payload))
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempFile {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    /// 目录版的 Drop 守卫（`probe` 的 NOT_A_FILE 分支需要它）
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(file_name: &str) -> Self {
            let path = temp_path(file_name);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn probe_对不存在的文件返回_file_not_found() {
        let path = temp_path("missing.glb");
        let error = probe_blocking(&path).unwrap_err();
        assert!(error.code().starts_with("FILE_NOT_FOUND:"));
    }

    #[test]
    fn probe_对目录返回_not_a_file() {
        let dir = TempDir::new("a-directory");
        let error = probe_blocking(dir.path()).unwrap_err();
        assert!(error.code().starts_with("NOT_A_FILE:"));
    }

    #[test]
    fn probe_无扩展名文件返回_unsupported_format() {
        // 覆盖 plain_file_name 早退分支：文件存在、是文件，但没有受支持的扩展名
        let file = TempFile::new("notes", b"hello");
        let error = probe_blocking(file.path()).unwrap_err();
        assert!(error.code().starts_with("UNSUPPORTED_FORMAT:"));
    }

    #[test]
    fn probe_扩展名与魔数不符时_mismatched_为真() {
        // 前端唯一的"格式不一致"告警信号就是这个字段。
        // 造一个声明为 .gltf、内容却是 GLB 魔数的文件（真实世界里的改名错误）。
        let file = TempFile::new("actually-glb.gltf", b"glTF\x02\x00\x00\x00");
        let probe = probe_blocking(file.path()).unwrap();
        assert_eq!(probe.format.as_deref(), Some("gltf"));
        assert_eq!(probe.sniffed_format.as_deref(), Some("glb"));
        assert!(probe.mismatched, "扩展名 gltf + 魔数 glb 必须标记为不一致");
    }

    #[test]
    fn probe_扩展名与魔数一致时_mismatched_为假() {
        let file = TempFile::new("real-glb.glb", b"glTF\x02\x00\x00\x00");
        let probe = probe_blocking(file.path()).unwrap();
        assert_eq!(probe.format.as_deref(), Some("glb"));
        assert_eq!(probe.sniffed_format.as_deref(), Some("glb"));
        assert!(!probe.mismatched);
    }

    #[test]
    fn probe_返回文件名与字节数() {
        let payload = b"solid test\nendsolid test\n";
        let file = TempFile::new("cube.stl", payload);
        let probe = probe_blocking(file.path()).unwrap();
        // 文件名应等于路径末段（临时文件名带 pid/时间戳前缀，所以拿 path 反推期望值）
        let expected = file
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_eq!(probe.file_name, expected);
        assert_eq!(probe.size_bytes, payload.len() as u64);
        assert!(probe.exists);
    }

    #[test]
    fn prepare_grant_拒绝目录与不存在的路径() {
        let missing = temp_path("missing.obj");
        assert!(prepare_grant(&missing, GrantMode::File)
            .unwrap_err()
            .code()
            .starts_with("FILE_NOT_FOUND:"));

        let dir = TempDir::new("obj-dir");
        assert!(prepare_grant(dir.path(), GrantMode::File)
            .unwrap_err()
            .code()
            .starts_with("NOT_A_FILE:"));
    }

    #[test]
    fn prepare_grant_普通目录可整树授权() {
        // 回归：受保护目录清单扩展后，普通盘符/临时目录下的文件仍必须能按 parent-recursive 授权，
        // 否则"打开模型"这条主链路会整条断掉。
        let file = TempFile::new("robot.glb", b"glTF\x02\x00\x00\x00");
        let prepared = prepare_grant(file.path(), GrantMode::ParentRecursive).unwrap();
        let dir = prepared.plan.dir.expect("递归模式应给出父目录");
        assert!(prepared.plan.recursive);
        assert!(!is_protected_dir_for_test(&dir), "临时目录不应被视为受保护目录");
    }

    /// 与 `prepare_grant` 内部使用同一判据，避免测试自己发明一套规则
    fn is_protected_dir_for_test(dir: &Path) -> bool {
        ensure_dir_grantable(
            &GrantPlan {
                file: dir.join("x.glb"),
                format: crate::asset_scope::AssetFormat::Model(ModelFormat::Glb),
                dir: Some(dir.to_path_buf()),
                recursive: true,
            },
            dirs::home_dir().as_deref(),
        )
        .is_err()
    }

    #[test]
    fn prepare_grant_环境贴图强制退化为单文件() {
        // HDR 永远只授权文件本身：避免为了一个贴图把整个下载目录开放出去
        let file = TempFile::new("studio.hdr", b"#?RADIANCE\n");
        let prepared = prepare_grant(file.path(), GrantMode::ParentRecursive).unwrap();
        assert!(prepared.plan.dir.is_none(), "环境贴图不允许整目录授权");
        assert!(!prepared.plan.recursive);
    }

    #[test]
    fn prepare_grant_无扩展名返回_unsupported_format() {
        let file = TempFile::new("noext", b"whatever");
        assert!(prepare_grant(file.path(), GrantMode::ParentRecursive)
            .unwrap_err()
            .code()
            .starts_with("UNSUPPORTED_FORMAT:"));
    }
}
