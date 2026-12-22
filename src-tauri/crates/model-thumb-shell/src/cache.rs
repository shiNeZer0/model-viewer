//! 缓存查找：**纯逻辑，不依赖 Windows API**。
//!
//! 拆出来的理由很实际：这段逻辑决定了"缓存到底能不能被认出来"，最容易出错
//! （路径归一化、哈希、元数据字段、过期判定），而它一旦写错，表现只是"资源管理器没缩略图"，
//! 不会有任何报错。放在跨平台模块里就能在开发机上直接单测，不必注册 Shell 扩展、不必重启资源管理器。

use std::path::{Path, PathBuf};

use model_thumb_core::{
    cache_key, image_file_name, is_fresh, meta_file_name, validate_meta, SourceIdentity,
    ThumbnailMeta, MAX_THUMBNAIL_BYTES,
};

/// 用户主目录下的应用数据目录：`<home>/.model-viewer/app`
///
/// 必须与 `src-tauri/src/paths.rs::app_dir` 的规则一致 —— 应用写到哪里，这里就到哪里找。
pub fn app_dir(home: &Path) -> PathBuf {
    home.join(".model-viewer").join("app")
}

/// 缩略图缓存目录
pub fn thumbnail_dir(home: &Path) -> PathBuf {
    app_dir(home).join(model_thumb_core::CACHE_DIR_NAME)
}

/// 一次缓存查找的结果。区分这么多情况只是为了排障时能说清"为什么没有图"。
#[derive(Debug, PartialEq, Eq)]
pub enum Lookup {
    /// 命中且仍然新鲜：返回图片路径
    Hit(PathBuf),
    /// 完全没有缓存（用户还没为这个模型生成过缩略图）
    Missing,
    /// 有缓存但已过期（模型被替换/改动过）
    Stale,
    /// 缓存存在但内容不可用（元数据损坏、图片为空或超限）
    Broken,
}

/// 在给定缓存目录里查找某个模型的缩略图。
///
/// `current` 由调用方从源文件现场读取；读取失败时调用方应直接判定为不可用 ——
/// 这里不替调用方去 stat 源文件，是为了让"读源文件失败"与"缓存过期"在诊断上分得清。
pub fn lookup_in_cache(cache_dir: &Path, model_path: &str, current: SourceIdentity) -> Lookup {
    let key = cache_key(model_path);
    let image_path = cache_dir.join(image_file_name(&key));
    let meta_path = cache_dir.join(meta_file_name(&key));

    if !image_path.is_file() {
        return Lookup::Missing;
    }
    // 没有元数据就无法判断新鲜度：当作"没缓存"处理（用户重新生成一次即可）
    let Ok(raw) = std::fs::read(&meta_path) else {
        return Lookup::Missing;
    };
    let Ok(meta) = serde_json::from_slice::<ThumbnailMeta>(&raw) else {
        return Lookup::Broken;
    };
    if validate_meta(&meta).is_err() {
        return Lookup::Broken;
    }
    if !is_fresh(&meta, current) {
        return Lookup::Stale;
    }
    // 体积兜底：损坏或异常的元数据不能让我们去读一个巨大的文件
    match std::fs::metadata(&image_path) {
        Ok(metadata) if metadata.len() > 0 && metadata.len() <= MAX_THUMBNAIL_BYTES => {
            Lookup::Hit(image_path)
        }
        Ok(_) => Lookup::Broken,
        Err(_) => Lookup::Missing,
    }
}

/// 读取源文件的"身份"（大小 + 修改时间）。
///
/// 取不到修改时间时退化为 0 —— **必须**与应用侧写入时的退化口径一致，
/// 否则会出现"应用认为新鲜、扩展认为过期"的永不一致。
pub fn source_identity(path: &Path) -> Option<SourceIdentity> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let modified_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    Some(SourceIdentity {
        size_bytes: metadata.len(),
        modified_ms,
    })
}

/// 完整的一次解析：模型路径 → 可交给 GDI+ 的图片路径。
///
/// 返回 `None` 表示"这个文件没有可用缩略图"，调用方应让资源管理器回退默认图标。
pub fn resolve_thumbnail(home: &Path, model_path: &str) -> Option<PathBuf> {
    if !model_thumb_core::is_supported_path(model_path) {
        return None;
    }
    let identity = source_identity(Path::new(model_path))?;
    match lookup_in_cache(&thumbnail_dir(home), model_path, identity) {
        Lookup::Hit(path) => Some(path),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    fn temp_home(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mv-shell-{}-{tag}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn identity_of(path: &Path) -> SourceIdentity {
        source_identity(path).unwrap()
    }

    /// 写入一组"应用侧生成"的缓存文件（与 commands/thumbnail.rs 的产物结构一致）
    fn write_cache(cache: &Path, model: &Path, payload: &[u8], image_px: u32) -> String {
        std::fs::create_dir_all(cache).unwrap();
        let model_path = model.to_string_lossy().into_owned();
        let key = cache_key(&model_path);
        let identity = identity_of(model);
        std::fs::write(cache.join(image_file_name(&key)), payload).unwrap();
        let meta = ThumbnailMeta {
            schema_version: model_thumb_core::SCHEMA_VERSION,
            source_path: model_path.clone(),
            source_size_bytes: identity.size_bytes,
            source_modified_ms: identity.modified_ms,
            generated_at_ms: 1_700_000_000_000,
            image_px,
        };
        std::fs::write(
            cache.join(meta_file_name(&key)),
            serde_json::to_vec(&meta).unwrap(),
        )
        .unwrap();
        key
    }

    #[test]
    fn 路径推导与应用侧一致() {
        let home = Path::new(r"C:\Users\tester");
        assert_eq!(app_dir(home), home.join(".model-viewer").join("app"));
        assert_eq!(thumbnail_dir(home), app_dir(home).join("thumbs"));
        // 目录名必须来自共享契约，不能在这里再写一遍字面量
        assert_eq!(
            thumbnail_dir(home).file_name().and_then(|n| n.to_str()),
            Some(model_thumb_core::CACHE_DIR_NAME)
        );
    }

    #[test]
    fn lookup_命中新鲜缓存() {
        let home = temp_home("hit");
        let cache = thumbnail_dir(&home);
        let model = home.join("cube.glb");
        std::fs::write(&model, b"glTF-payload").unwrap();

        let key = write_cache(&cache, &model, b"\x89PNG-fake", 256);
        assert_eq!(
            lookup_in_cache(&cache, &model.to_string_lossy(), identity_of(&model)),
            Lookup::Hit(cache.join(format!("{key}.png")))
        );

        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn lookup_尚无缓存时缺失() {
        let home = temp_home("missing");
        let cache = thumbnail_dir(&home);
        let model = home.join("cube.glb");
        std::fs::write(&model, b"payload").unwrap();

        assert_eq!(
            lookup_in_cache(&cache, &model.to_string_lossy(), identity_of(&model)),
            Lookup::Missing
        );

        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn lookup_模型改动后视为过期() {
        let home = temp_home("stale");
        let cache = thumbnail_dir(&home);
        let model = home.join("cube.glb");
        std::fs::write(&model, b"v1").unwrap();
        write_cache(&cache, &model, b"\x89PNG-fake", 256);

        // 源文件变长 → 大小对不上 → 过期（回退默认图标，而不是显示旧图）
        std::fs::write(&model, b"v2-much-longer").unwrap();
        assert_eq!(
            lookup_in_cache(&cache, &model.to_string_lossy(), identity_of(&model)),
            Lookup::Stale
        );

        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn lookup_元数据损坏按异常处理() {
        let home = temp_home("broken");
        let cache = thumbnail_dir(&home);
        let model = home.join("cube.glb");
        std::fs::write(&model, b"payload").unwrap();
        let key = write_cache(&cache, &model, b"\x89PNG-fake", 256);

        std::fs::write(cache.join(format!("{key}.json")), b"{not json").unwrap();
        assert_eq!(
            lookup_in_cache(&cache, &model.to_string_lossy(), identity_of(&model)),
            Lookup::Broken
        );

        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn lookup_图片缺失时不返回命中() {
        let home = temp_home("noimage");
        let cache = thumbnail_dir(&home);
        let model = home.join("cube.glb");
        std::fs::write(&model, b"payload").unwrap();
        let key = write_cache(&cache, &model, b"\x89PNG-fake", 256);

        std::fs::remove_file(cache.join(format!("{key}.png"))).unwrap();
        assert_eq!(
            lookup_in_cache(&cache, &model.to_string_lossy(), identity_of(&model)),
            Lookup::Missing
        );

        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn lookup_空图片不算命中() {
        let home = temp_home("badimage");
        let cache = thumbnail_dir(&home);
        let model = home.join("cube.glb");
        std::fs::write(&model, b"payload").unwrap();

        write_cache(&cache, &model, b"", 256);
        assert_eq!(
            lookup_in_cache(&cache, &model.to_string_lossy(), identity_of(&model)),
            Lookup::Broken
        );

        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn lookup_路径大小写不敏感() {
        let home = temp_home("case");
        let cache = thumbnail_dir(&home);
        let model = home.join("Cube.GLB");
        std::fs::write(&model, b"payload").unwrap();
        write_cache(&cache, &model, b"\x89PNG-fake", 256);

        // 资源管理器可能以不同大小写给出路径，必须仍能命中
        let other_case = model.to_string_lossy().to_uppercase();
        assert!(matches!(
            lookup_in_cache(&cache, &other_case, identity_of(&model)),
            Lookup::Hit(_)
        ));

        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn resolve_不支持的后缀直接放弃() {
        let home = temp_home("unsupported");
        // 即使是已存在的文件，非模型后缀也不该走缓存查找
        let text = home.join("note.txt");
        std::fs::write(&text, b"x").unwrap();
        assert_eq!(resolve_thumbnail(&home, &text.to_string_lossy()), None);

        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn resolve_源文件不存在时返回空() {
        let home = temp_home("gone");
        assert_eq!(resolve_thumbnail(&home, r"C:\nowhere\cube.glb"), None);
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn source_identity_拒绝目录与不存在的文件() {
        let home = temp_home("identity");
        assert!(source_identity(&home).is_none(), "目录不是可用的源文件");
        assert!(source_identity(&home.join("missing.glb")).is_none());
        std::fs::remove_dir_all(&home).ok();
    }
}
