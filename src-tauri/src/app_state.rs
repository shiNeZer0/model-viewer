//! 运行时状态：本进程内已授予 asset 协议访问权的路径集合。
//!
//! 设计取舍：授权**只在本次运行内有效**，不落库。
//!
//! 早期设计文档曾计划把授权目录写进 `granted_dirs` 表、启动时回灌（§5.2），
//! 但该表从未被任何代码读写（2026-12-10 核实：表内 0 行），已由迁移 0003 删除。
//! 不实现"启动自动回灌"的理由：那等于进程一启动就把上次用过的目录整树开放给 WebView，
//! 而用户没有在本次运行里同意过，与"只对用户主动打开的文件开放"的安全承诺冲突。
//! 现在按路径重开（最近文件 / 双击关联文件）时会**重新走一遍** `allow_asset_paths`，
//! 权限来源始终是"用户这次确实点了这个文件"。

use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

/// 一条授权记录。`is_dir` 决定撤销时调用 forbid_directory 还是 forbid_file。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrantRecord {
    pub path: PathBuf,
    pub is_dir: bool,
    pub recursive: bool,
    pub granted_at_ms: u64,
}

impl GrantRecord {
    pub fn new(path: PathBuf, is_dir: bool, recursive: bool) -> Self {
        Self {
            path,
            is_dir,
            recursive,
            granted_at_ms: now_ms(),
        }
    }
}

/// 当前 UNIX 时间戳（毫秒）。取不到系统时间时回退 0，避免因时钟问题让授权失败。
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Default)]
pub struct AppState {
    grants: Mutex<Vec<GrantRecord>>,
}

impl AppState {
    /// 互斥锁被 poison 时继续取用内部数据：授权状态不值得让整个进程 panic。
    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<GrantRecord>> {
        self.grants.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn snapshot(&self) -> Vec<GrantRecord> {
        self.lock().clone()
    }

    pub fn len(&self) -> usize {
        self.lock().len()
    }

    /// 幂等插入；已存在同路径同语义的记录时返回 false。
    pub fn insert(&self, record: GrantRecord) -> bool {
        let mut grants = self.lock();
        let duplicated = grants
            .iter()
            .any(|g| g.path == record.path && g.is_dir == record.is_dir && g.recursive == record.recursive);
        if duplicated {
            return false;
        }
        grants.push(record);
        true
    }

    /// 是否已存在“覆盖”该请求的授权：
    /// 1) 同路径且已有授权的递归能力不弱于请求；
    /// 2) 或该路径位于某个已递归授权目录之下（避免同一目录下多个文件占满额度）。
    pub fn covers(&self, path: &Path, is_dir: bool, recursive: bool) -> bool {
        self.lock().iter().any(|grant| {
            if grant.path == path && grant.is_dir == is_dir && (grant.recursive || !recursive) {
                return true;
            }
            grant.is_dir && grant.recursive && path.starts_with(&grant.path)
        })
    }

    /// 清空并返回原记录，供撤销时逐条 forbid。
    pub fn clear(&self) -> Vec<GrantRecord> {
        std::mem::take(&mut *self.lock())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 测试用路径构造器：**按平台生成带正确分隔符的路径**。
    ///
    /// 为什么不能用 `E:\models` 字面量：`covers` 用的是 `Path::starts_with`，
    /// 它按**路径分量**比较。在 Unix 上 `"E:\models\sub\a.glb"` 是单个分量
    /// （反斜杠只是普通字符），于是"子目录是否被覆盖"这类断言在 Linux/macOS 上
    /// 会全部失败或全部变成恒真 —— 测试套件实际不可跨平台运行。
    #[cfg(windows)]
    fn p(parts: &[&str]) -> PathBuf {
        let mut path = PathBuf::from(r"E:\");
        for part in parts {
            path.push(part);
        }
        path
    }

    #[cfg(not(windows))]
    fn p(parts: &[&str]) -> PathBuf {
        let mut path = PathBuf::from("/");
        for part in parts {
            path.push(part);
        }
        path
    }

    fn rec_of(parts: &[&str], is_dir: bool, recursive: bool) -> GrantRecord {
        GrantRecord::new(p(parts), is_dir, recursive)
    }

    #[test]
    fn insert_is_idempotent() {
        let state = AppState::default();
        assert!(state.insert(rec_of(&["models"], true, true)));
        assert!(!state.insert(rec_of(&["models"], true, true)));
        assert_eq!(state.len(), 1);
    }

    #[test]
    fn same_path_with_different_recursive_is_distinct() {
        let state = AppState::default();
        assert!(state.insert(rec_of(&["models"], true, false)));
        assert!(state.insert(rec_of(&["models"], true, true)));
        assert_eq!(state.len(), 2);
    }

    #[test]
    fn covers_accepts_weaker_request() {
        let state = AppState::default();
        state.insert(rec_of(&["models"], true, true));
        assert!(state.covers(&p(&["models"]), true, false));
        assert!(state.covers(&p(&["models"]), true, true));
    }

    #[test]
    fn recursive_grant_covers_descendants() {
        let state = AppState::default();
        state.insert(rec_of(&["models"], true, true));
        assert!(state.covers(&p(&["models", "sub", "a.glb"]), false, false));
        assert!(state.covers(&p(&["models", "a.obj"]), false, false));
        // 前缀相同但不是子目录（models2 与 models 是兄弟），不能算覆盖
        assert!(!state.covers(&p(&["models2", "a.glb"]), false, false));
    }

    #[test]
    fn non_recursive_grant_does_not_cover_descendants() {
        let state = AppState::default();
        state.insert(rec_of(&["models"], true, false));
        assert!(!state.covers(&p(&["models", "sub", "a.glb"]), false, false));
        assert!(!state.covers(&p(&["models", "a.obj"]), false, false));
    }

    #[test]
    fn covers_rejects_stronger_request_and_other_kind() {
        let state = AppState::default();
        state.insert(rec_of(&["models"], true, false));
        // 已有授权不是递归的，无法覆盖递归请求
        assert!(!state.covers(&p(&["models"]), true, true));
        // 目录授权不覆盖同名文件授权
        assert!(!state.covers(&p(&["models"]), false, false));
        assert!(!state.covers(&p(&["other"]), true, false));
    }

    #[test]
    fn clear_drains_records() {
        let state = AppState::default();
        state.insert(rec_of(&["a"], true, true));
        state.insert(rec_of(&["b"], false, false));
        let cleared = state.clear();
        assert_eq!(cleared.len(), 2);
        assert_eq!(state.len(), 0);
    }
}
