//! 应用数据目录的唯一事实源。
//!
//! lib.rs 需要它来放日志与数据库，环境贴图导入需要它来放副本；
//! 两处各写一遍 `home/.model-viewer/app` 迟早会漂移，因此集中在这里。

use std::path::{Path, PathBuf};

/// 应用数据目录：`<用户主目录>/.model-viewer/app`
///
/// 约定：`~` 不参与拼接，统一走 `dirs::home_dir()`（见 CLAUDE.md 跨平台要求）。
pub fn app_dir() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "HOME_UNAVAILABLE: 无法定位用户主目录".to_string())?;
    Ok(home.join(".model-viewer").join("app"))
}

/// 把路径压成**可以安全写进日志**的短标识：只保留最后一段名字。
///
/// 为什么不能直接 `path.display()`：日志是明文文件（`~/.model-viewer/app/app.log`），
/// 而用户路径里带着用户名、磁盘结构和项目名。用户把日志贴给开发者排障时，
/// 等于连带交出了这些信息。排障真正需要的是"哪个文件、多大、什么格式"，
/// 而不是"I 盘还是 G 盘、在谁的家目录下"。
///
/// 完整路径仍保留在**返回给前端的错误信息**里（用户自己看得见自己的路径，没问题），
/// 需要时也可临时把日志级别调到 debug。
pub fn log_target(path: &Path) -> String {
    // 形如 `E:\` 或 `/` 这种没有末段的路径：`<根目录>` 本身已经说明了"这是个目录"，
    // 不再追加分隔符（否则会得到 `<根目录>\`，看着像转义没写对）。
    let Some(name) = path.file_name().map(|name| name.to_string_lossy().into_owned()) else {
        return "<根目录>".to_string();
    };

    // 目录在日志里加尾分隔符，避免和同名文件混淆（受保护目录的告警尤其需要区分）
    if path.is_dir() {
        format!("{name}{}", std::path::MAIN_SEPARATOR)
    } else {
        name
    }
}

/// 导入环境贴图的存放目录：`<应用数据目录>/env`
///
/// 为什么要复制一份：asset 协议的读取权限只在本次运行内有效，而主题要能跨会话复现；
/// 把 HDR 复制到应用自己的目录后，用户之后移动/删除原文件也不会让主题失效。
pub fn environment_dir() -> Result<PathBuf, String> {
    Ok(app_dir()?.join("env"))
}

/// 缩略图缓存目录：`<应用数据目录>/thumbs`
///
/// 为什么放在应用自己的目录而不是模型旁边：
/// 1. **不改动用户的模型目录** —— 往别人的项目文件夹里塞 PNG 是不可接受的副作用；
/// 2. 资源管理器要按"模型路径 → 缓存文件"查到它，必须有一个**跨会话固定**的位置；
/// 3. 卸载时随应用数据目录一起清理，不留孤儿文件。
///
/// 目录名与 `model_thumb_core::CACHE_DIR_NAME` 必须一致（Shell 扩展侧按同一约定查找）。
pub fn thumbnail_dir() -> Result<PathBuf, String> {
    Ok(app_dir()?.join("thumbs"))
}

/// 确保目录存在（仅用于应用自己的数据目录，用户选的路径一律不自动创建）
pub fn ensure_dir(dir: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|error| {
        format!(
            "IO_ERROR: 无法创建目录（{}）: {error}",
            dir.display()
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 应用数据目录在用户主目录下且不使用波浪号() {
        // 取不到 home 的极端环境下跳过（CI 容器一般不缺）
        let Ok(app) = app_dir() else { return };
        assert!(app.ends_with(PathBuf::from(".model-viewer").join("app")));
        assert!(!app.to_string_lossy().contains('~'));
        assert!(app.is_absolute());
    }

    #[test]
    fn 环境贴图目录是应用数据目录的子目录() {
        let Ok(app) = app_dir() else { return };
        let env = environment_dir().unwrap();
        assert_eq!(env, app.join("env"));
    }

    #[test]
    fn 缩略图目录是应用数据目录的子目录且与core约定一致() {
        let Ok(app) = app_dir() else { return };
        let thumbs = thumbnail_dir().unwrap();
        assert_eq!(thumbs, app.join("thumbs"));
        // 目录名必须与共享契约 crate 一致：Shell 扩展按同一个名字查找
        assert_eq!(
            thumbs.file_name().and_then(|name| name.to_str()),
            Some(model_thumb_core::CACHE_DIR_NAME)
        );
    }

    #[test]
    fn ensure_dir_可重复调用() {
        let target = std::env::temp_dir().join(format!("mv-paths-{}", std::process::id()));
        ensure_dir(&target).unwrap();
        ensure_dir(&target).unwrap();
        assert!(target.is_dir());
        std::fs::remove_dir_all(&target).ok();
    }

    #[test]
    fn log_target_只保留末段名字() {
        // 关键契约：日志里**不能**出现盘符与用户名
        #[cfg(windows)]
        {
            let target = log_target(Path::new("C:\\Users\\shunz\\Documents\\robot.glb"));
            assert_eq!(target, "robot.glb");
            assert!(!target.contains("shunz"));
            assert!(!target.contains(':'));
        }
        #[cfg(not(windows))]
        {
            let target = log_target(Path::new("/home/shunz/models/robot.glb"));
            assert_eq!(target, "robot.glb");
            assert!(!target.contains("shunz"));
        }
    }

    #[test]
    fn log_target_对根路径给占位符而不是空串() {
        #[cfg(windows)]
        let root = Path::new("E:\\");
        #[cfg(not(windows))]
        let root = Path::new("/");

        let target = log_target(root);
        assert!(!target.is_empty(), "根路径不能压成空串，否则日志里会出现空字段");
        assert_eq!(target, "<根目录>");
    }

    #[test]
    fn log_target_对存在的目录加尾分隔符() {
        let dir = std::env::temp_dir().join(format!("mv-logname-{}", std::process::id()));
        ensure_dir(&dir).unwrap();
        let target = log_target(&dir);
        assert!(
            target.ends_with(std::path::MAIN_SEPARATOR),
            "目录应以分隔符结尾，便于和同名文件区分：{target}"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 回归护栏：配置里**不允许**出现 `~` 展开的数据库 URL。
    ///
    /// 实测（tauri-plugin-sql 的社区 fork）：只要 preload 里出现 `sqlite:~...`，
    /// 其 `expand_tilde()` 就会执行 `env::var("HOME").expect("HOME 环境变量不存在")`；
    /// 而 Windows 默认**没有 HOME**（只有 USERPROFILE），于是应用一启动就 panic（exit 101）。
    /// 本项目不需要 preload：数据库由前端用绝对路径 `Database.load` 打开（迁移会在这条命令里执行），
    /// 文件不存在时 sqlx 也会自动创建。
    #[test]
    fn 配置里不应出现波浪号数据库路径() {
        let config = include_str!("../tauri.conf.json");
        assert!(
            !config.contains("~"),
            "tauri.conf.json 里出现 `~`：sql 插件的 expand_tilde 依赖 HOME 环境变量，Windows 下会 panic"
        );
    }
}
