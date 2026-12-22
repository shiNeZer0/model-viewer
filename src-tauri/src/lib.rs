#[cfg_attr(mobile, tauri::mobile_entry_point)]
use tauri::{Emitter, Manager};
use tauri_plugin_sql::{Migration, MigrationKind};
use tauri_plugin_log::{Target, TargetKind};

mod app_state;
mod asset_scope;
mod commands;
mod open_request;
mod paths;

/// 第二个实例被拦下时，把待打开文件转发给主窗口的事件名（前端在 platform 层订阅）
const OPEN_MODEL_EVENT: &str = "open-model-path";

pub fn run() {
    let migrations = vec![
        Migration {
            version: 1,
            description: "create_initial_tables",
            sql: include_str!("../migrations/0000_initial.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "create_viewer_tables",
            sql: include_str!("../migrations/0001_viewer.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "drop_template_tasks_table",
            sql: include_str!("../migrations/0002_drop_tasks.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "drop_unused_granted_dirs_table",
            sql: include_str!("../migrations/0003_drop_granted_dirs.sql"),
            kind: MigrationKind::Up,
        },
    ];

    let app_dir = {
        let dir = paths::app_dir().expect("failed to resolve app directory");
        std::fs::create_dir_all(&dir).expect("failed to create app directory");
        dir
    };
    let log_dir = app_dir.clone();
    // 数据库路径用**绝对路径**，不写 `sqlite:~...`：SQL 插件社区 fork 的 expand_tilde()
    // 会 `env::var("HOME").expect(...)`，而 Windows 默认没有 HOME（只有 USERPROFILE），
    // 一旦在配置里用 `~` 就会在插件初始化阶段 panic。详见设计文档 §30。
    let db_path = format!("sqlite:{}", app_dir.join("app.db").to_string_lossy());

    tauri::Builder::default()
        // 单实例插件**必须第一个注册**：第二个进程要在其它插件初始化之前就被拦下，
        // 否则会出现两个窗口各持一份 SQLite 连接、日志句柄等资源。
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let path = open_request::first_model_path(&argv);
            // argv 里是完整路径（含用户名与磁盘结构），日志里只留文件名
            log::info!(
                "检测到重复启动: argv[0]={:?} 待打开文件={:?}",
                argv.first().and_then(|first| {
                    std::path::Path::new(first)
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                }),
                path.as_deref()
                    .map(|value| paths::log_target(std::path::Path::new(value)))
            );

            // 把已有窗口拉到前台：用户以为程序没反应才会去双击第二次
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
                if let Some(path) = path {
                    if let Err(error) = window.emit(OPEN_MODEL_EVENT, path) {
                        log::warn!("转发待打开文件失败: {error}");
                    }
                }
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                // 显式配置轮转，不用插件默认值（默认 40 KB + KeepOne，
                // 意味着每次启动几乎都会把上一次的日志删掉 —— 排障时最需要的历史反倒没了）。
                // 2 MB × 保留 5 份 ≈ 12 MB 上限，对长期使用足够，且不会无限增长。
                .max_file_size(2 * 1024 * 1024)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                // 注意：**不调用** `.timezone_strategy(UseLocal)`。
                // 该 setter 会顺带把日志格式改成 `[时间][级别][模块]`，而默认格式是
                // `[时间][模块][级别]` —— 换掉会让历次日志的字段顺序不一致，排障脚本与
                // 人工阅读都要重新适应。时间保持 UTC（默认）换取格式稳定，是更划算的取舍。
                .targets([
                    Target::new(TargetKind::Stdout),
                    // 只用 Folder 而**不用** LogDir：两者同时配会把同一份日志写进
                    // `~/.model-viewer/app/` 与 `%LOCALAPPDATA%/<identifier>/logs/` 两个位置，
                    // 而后者实测从未产生任何文件（file_name 把路径重定向走了），属空转 target。
                    Target::new(TargetKind::Folder {
                        path: log_dir,
                        file_name: Some("app".to_string()),
                    }),
                    Target::new(TargetKind::Webview),
                ])
                .build(),
        )
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(&db_path, migrations)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state::AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::asset::probe_model_file,
            commands::asset::allow_asset_paths,
            commands::asset::list_asset_grants,
            commands::asset::revoke_asset_grants,
            commands::screenshot::save_screenshot,
            commands::thumbnail::save_model_thumbnail,
            commands::thumbnail::delete_model_thumbnail,
            commands::thumbnail::thumbnail_cache_stats,
            commands::environment::store_environment_map,
            open_request::startup_model_path,
        ])
        .setup(|_app| {
            log::info!("model-viewer app initialised");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
