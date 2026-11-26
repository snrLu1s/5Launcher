use std::collections::BTreeMap;
use std::path::Path;

use crate::error::AppResult;
use crate::fsutil::{files_recursive, write_atomic};
use crate::profiles::config::{self, ConfigChange};
use crate::profiles::meta::ProfileMeta;

pub type ConfigSet = BTreeMap<String, String>;

pub fn read_all(profile_dir: &Path) -> AppResult<ConfigSet> {
    let dir = config::config_dir(profile_dir);
    let mut set = ConfigSet::new();
    if !dir.is_dir() {
        return Ok(set);
    }
    for path in files_recursive(&dir)? {
        if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cfg")) {
            continue;
        }
        let relative = path.strip_prefix(&dir).expect("inside config dir").to_string_lossy().replace('\\', "/");
        let bytes = std::fs::read(&path)?;
        set.insert(relative, String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}').to_string());
    }
    Ok(set)
}

fn local_keys_of<'a>(meta: &'a ProfileMeta, path: &'a str) -> impl Iterator<Item = (&'a str, &'a str)> + 'a {
    meta.local_keys.iter().filter(move |k| k.path == path).map(|k| (k.section.as_str(), k.key.as_str()))
}

/// What an admin publishes: local files are left out entirely, and local keys carry the value the group
/// already had (or the mod's default) instead of this player's personal setting.
pub fn for_publish(local: &ConfigSet, previous: &ConfigSet, meta: &ProfileMeta) -> AppResult<ConfigSet> {
    let mut out = ConfigSet::new();
    for (path, text) in local {
        if meta.local_files.contains(path) {
            continue;
        }
        let keys: Vec<_> = local_keys_of(meta, path).collect();
        if keys.is_empty() {
            out.insert(path.clone(), text.clone());
            continue;
        }
        let mut file = config::parse(text);
        let before = previous.get(path).map(|text| config::parse(text));
        let changes: Vec<ConfigChange> = keys
            .into_iter()
            .filter_map(|(section, key)| {
                let shared = before.as_ref().and_then(|f| f.value(section, key)).map(|e| e.value.clone());
                let fallback = file.value(section, key).and_then(|e| e.default.clone());
                shared.or(fallback).map(|value| ConfigChange { section: section.into(), key: key.into(), value })
            })
            .collect();
        file.apply(&changes)?;
        out.insert(path.clone(), file.to_text());
    }
    Ok(out)
}

/// What a member writes after pulling: local files are never touched, and local keys keep this player's values.
pub fn for_apply(remote: &ConfigSet, current: &ConfigSet, meta: &ProfileMeta) -> AppResult<ConfigSet> {
    let mut out = ConfigSet::new();
    for (path, text) in remote {
        if meta.local_files.contains(path) {
            continue;
        }
        let keys: Vec<_> = local_keys_of(meta, path).collect();
        let Some(mine) = current.get(path).filter(|_| !keys.is_empty()).map(|text| config::parse(text)) else {
            out.insert(path.clone(), text.clone());
            continue;
        };
        let mut file = config::parse(text);
        let changes: Vec<ConfigChange> = keys
            .into_iter()
            .filter(|(section, key)| file.value(section, key).is_some())
            .filter_map(|(section, key)| {
                mine.value(section, key).map(|e| ConfigChange { section: section.into(), key: key.into(), value: e.value.clone() })
            })
            .collect();
        file.apply(&changes)?;
        out.insert(path.clone(), file.to_text());
    }
    Ok(out)
}

/// Writes only files whose content differs; normalizes line endings before comparing.
pub fn write_changed(profile_dir: &Path, files: &ConfigSet, current: &ConfigSet) -> AppResult<usize> {
    let normalize = |text: &str| text.replace("\r\n", "\n").trim_end().to_string();
    let mut written = 0;
    for (path, text) in files {
        if current.get(path).is_some_and(|existing| normalize(existing) == normalize(text)) {
            continue;
        }
        let target = config::resolve(profile_dir, path)?;
        write_atomic(&target, text.as_bytes())?;
        written += 1;
    }
    Ok(written)
}

pub fn changed_paths(before: &ConfigSet, after: &ConfigSet) -> Vec<String> {
    let normalize = |text: &str| text.replace("\r\n", "\n").trim_end().to_string();
    after
        .iter()
        .filter(|(path, text)| before.get(*path).is_none_or(|old| normalize(old) != normalize(text)))
        .map(|(path, _)| path.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::meta::LocalKey;

    const GRAPHICS: &str = "[Graphics]\n# Setting type: Int32\n# Default value: 60\nFps = 144\n\n[Gameplay]\nMaxPlayers = 8\n";

    fn meta_with_local_fps() -> ProfileMeta {
        let mut meta = ProfileMeta::default();
        meta.local_keys.insert(LocalKey { path: "Mod.cfg".into(), section: "Graphics".into(), key: "Fps".into() });
        meta.local_files.insert("Keybinds.cfg".into());
        meta
    }

    fn set(entries: &[(&str, &str)]) -> ConfigSet {
        entries.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn publish_hides_local_files_and_personal_values() {
        let local = set(&[("Mod.cfg", GRAPHICS), ("Keybinds.cfg", "[Keys]\nJump = Space\n"), ("Other.cfg", "a = 1")]);
        let previous = set(&[("Mod.cfg", "[Graphics]\nFps = 30\n\n[Gameplay]\nMaxPlayers = 4\n")]);

        let published = for_publish(&local, &previous, &meta_with_local_fps()).unwrap();
        assert!(!published.contains_key("Keybinds.cfg"));
        let shared = config::parse(&published["Mod.cfg"]);
        assert_eq!(shared.value("Graphics", "Fps").unwrap().value, "30", "group value, not the admin's 144");
        assert_eq!(shared.value("Gameplay", "MaxPlayers").unwrap().value, "8", "shared settings are published");

        let first_time = for_publish(&local, &ConfigSet::new(), &meta_with_local_fps()).unwrap();
        assert_eq!(config::parse(&first_time["Mod.cfg"]).value("Graphics", "Fps").unwrap().value, "60", "falls back to the default");
    }

    #[test]
    fn apply_keeps_local_files_and_personal_values() {
        let remote = set(&[("Mod.cfg", "[Graphics]\nFps = 30\n\n[Gameplay]\nMaxPlayers = 4\n"), ("Keybinds.cfg", "[Keys]\nJump = E\n"), ("New.cfg", "x = 1")]);
        let current = set(&[("Mod.cfg", GRAPHICS), ("Keybinds.cfg", "[Keys]\nJump = Space\n")]);

        let incoming = for_apply(&remote, &current, &meta_with_local_fps()).unwrap();
        assert!(!incoming.contains_key("Keybinds.cfg"));
        let merged = config::parse(&incoming["Mod.cfg"]);
        assert_eq!(merged.value("Graphics", "Fps").unwrap().value, "144");
        assert_eq!(merged.value("Gameplay", "MaxPlayers").unwrap().value, "4");
        assert_eq!(incoming["New.cfg"], "x = 1");
    }

    #[test]
    fn writes_only_files_that_changed() {
        let dir = tempfile::tempdir().unwrap();
        let current = set(&[("Same.cfg", "a = 1\r\n")]);
        let incoming = set(&[("Same.cfg", "a = 1\n"), ("Sub/New.cfg", "b = 2")]);
        assert_eq!(write_changed(dir.path(), &incoming, &current).unwrap(), 1);
        assert_eq!(std::fs::read_to_string(dir.path().join("BepInEx/config/Sub/New.cfg")).unwrap(), "b = 2");
        assert_eq!(changed_paths(&current, &incoming), ["Sub/New.cfg"]);
    }
}
