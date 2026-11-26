use std::fs;
use std::path::{Path, PathBuf};

use super::layout::{self, is_loader, MOD_ROUTES};
use crate::error::{AppError, AppResult};
use crate::fsutil::{copy_file, files_recursive, link_or_copy, remove_dir, write_atomic};
use crate::paths::AppPaths;
use crate::profiles::lock::{diff, Lock, LockedMod};

const STAGING_DIR: &str = ".staging";
const TRASH_DIR: &str = ".trash";
const APPLYING_MARKER: &str = ".applying.json";
const DISABLED_SUFFIX: &str = ".old";

/// Moves a profile from `current` to `target`. Every archive in `target` must already be in the cache.
///
/// All slow work (linking and copying files) happens in a staging folder first. The commit is a
/// series of renames followed by the lock write, and a marker file lets `recover` finish the job
/// if the launcher dies halfway through.
pub fn apply(paths: &AppPaths, profile_dir: &Path, current: &Lock, target: &Lock) -> AppResult<()> {
    let changes = diff(current, target);
    if changes.is_empty() {
        return Ok(());
    }
    if changes.removed.iter().any(|m| is_loader(&m.id)) {
        return Err(AppError::Other("BepInEx cannot be removed from a profile".into()));
    }

    let to_stage: Vec<&LockedMod> = target
        .mods
        .iter()
        .filter(|m| changes.added.iter().any(|a| a.id == m.id) || changes.updated.iter().any(|u| u.id == m.id))
        .collect();
    let staging = profile_dir.join(STAGING_DIR).join(uuid::Uuid::new_v4().simple().to_string());
    let staged = stage(paths, profile_dir, &staging, &to_stage);
    if let Err(err) = staged {
        let _ = fs::remove_dir_all(&staging);
        return Err(err);
    }

    write_atomic(&profile_dir.join(APPLYING_MARKER), &serde_json::to_vec(target)?)?;
    let trash = profile_dir.join(TRASH_DIR);
    for id in changes.removed.iter().map(|m| &m.id).chain(changes.updated.iter().map(|u| &u.id)) {
        remove_mod_folders(profile_dir, id, &trash)?;
    }
    move_staged_into_place(&staging, profile_dir)?;
    for toggle in &changes.toggled {
        if !to_stage.iter().any(|m| m.id == toggle.id) {
            set_enabled_on_disk(profile_dir, &toggle.id, toggle.enabled)?;
        }
    }
    target.write(profile_dir)?;
    fs::remove_file(profile_dir.join(APPLYING_MARKER))?;
    cleanup(profile_dir);
    Ok(())
}

/// Called on startup. Reinstalls everything from the interrupted target so the profile matches its lock again.
pub fn recover(paths: &AppPaths, profile_dir: &Path) -> AppResult<bool> {
    let marker = profile_dir.join(APPLYING_MARKER);
    if !marker.exists() {
        cleanup(profile_dir);
        return Ok(false);
    }
    let target: Lock = serde_json::from_slice(&fs::read(&marker)?)?;
    let trash = profile_dir.join(TRASH_DIR);
    for m in target.mods.iter().filter(|m| !is_loader(&m.id)) {
        remove_mod_folders(profile_dir, &m.id, &trash)?;
    }
    let mods: Vec<LockedMod> = target.mods.iter().filter(|m| !is_loader(&m.id)).cloned().collect();
    let without_mods = Lock::from_mods(target.mods.iter().filter(|m| is_loader(&m.id)).cloned().collect());
    without_mods.write(profile_dir)?;
    fs::remove_file(&marker)?;
    let mut full = without_mods.mods.clone();
    full.extend(mods);
    apply(paths, profile_dir, &without_mods, &Lock::from_mods(full))?;
    Ok(true)
}

fn cleanup(profile_dir: &Path) {
    let _ = fs::remove_dir_all(profile_dir.join(STAGING_DIR));
    let _ = fs::remove_dir_all(profile_dir.join(TRASH_DIR));
}

fn stage(paths: &AppPaths, profile_dir: &Path, staging: &Path, mods: &[&LockedMod]) -> AppResult<()> {
    for m in mods {
        let extracted = paths.extracted_for(&m.sha256);
        if !extracted.is_dir() {
            return Err(AppError::Other(format!("{}@{} is missing from the cache", m.id, m.version)));
        }
        for placement in layout::plan(&extracted, &m.id)? {
            let in_mod_folder = placement.can_link() && !is_loader(&m.id);
            // Existing configs belong to the player; a mod update must not reset them to defaults.
            if !placement.can_link() && is_config(&placement.dest) && profile_dir.join(&placement.dest).exists() {
                continue;
            }
            let mut dest = staging.join(&placement.dest);
            if in_mod_folder && !m.enabled {
                dest = with_suffix(&dest, DISABLED_SUFFIX);
            }
            if placement.can_link() {
                link_or_copy(&placement.source, &dest)?;
            } else {
                copy_file(&placement.source, &dest)?;
            }
        }
    }
    Ok(())
}

fn is_config(relative: &Path) -> bool {
    relative.to_string_lossy().replace('\\', "/").to_lowercase().starts_with("bepinex/config/")
}

fn move_staged_into_place(staging: &Path, profile_dir: &Path) -> AppResult<()> {
    if !staging.exists() {
        return Ok(());
    }
    for source in files_recursive(staging)? {
        let relative = source.strip_prefix(staging).expect("staged file is inside staging");
        let dest = profile_dir.join(relative);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        if dest.exists() {
            fs::remove_file(&dest)?;
        }
        fs::rename(&source, &dest)?;
    }
    Ok(())
}

fn mod_folders(profile_dir: &Path, id: &str) -> Vec<PathBuf> {
    MOD_ROUTES.iter().map(|route| profile_dir.join(route).join(id)).collect()
}

fn remove_mod_folders(profile_dir: &Path, id: &str, trash: &Path) -> AppResult<()> {
    if is_loader(id) {
        return Ok(());
    }
    for folder in mod_folders(profile_dir, id) {
        remove_dir(&folder, trash)?;
    }
    Ok(())
}

/// Same convention as r2modman: a disabled mod keeps its files with an extra `.old` extension.
pub fn set_enabled_on_disk(profile_dir: &Path, id: &str, enabled: bool) -> AppResult<()> {
    for folder in mod_folders(profile_dir, id).into_iter().filter(|f| f.is_dir()) {
        for file in files_recursive(&folder)? {
            let is_disabled = file.to_string_lossy().to_lowercase().ends_with(DISABLED_SUFFIX);
            if enabled && is_disabled {
                let name = file.to_string_lossy();
                fs::rename(&file, PathBuf::from(&name[..name.len() - DISABLED_SUFFIX.len()]))?;
            } else if !enabled && !is_disabled {
                fs::rename(&file, with_suffix(&file, DISABLED_SUFFIX))?;
            }
        }
    }
    Ok(())
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        _root: tempfile::TempDir,
        paths: AppPaths,
        profile: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            let paths = AppPaths::new(root.path().join("data")).unwrap();
            let profile = paths.profile("p1");
            fs::create_dir_all(&profile).unwrap();
            Self { _root: root, paths, profile }
        }

        fn cache(&self, sha: &str, files: &[(&str, &str)]) {
            for (name, body) in files {
                let path = self.paths.extracted_for(sha).join(name);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, body).unwrap();
            }
        }

        fn read(&self, relative: &str) -> Option<String> {
            fs::read_to_string(self.profile.join(relative)).ok()
        }
    }

    fn locked(id: &str, version: &str, sha: &str, enabled: bool) -> LockedMod {
        LockedMod { id: id.into(), version: version.into(), sha256: sha.into(), enabled }
    }

    fn loader() -> LockedMod {
        locked(layout::LOADER_ID, "5.4.2100", "loader", true)
    }

    fn fixture_with_loader() -> Fixture {
        let fx = Fixture::new();
        fx.cache("loader", &[("BepInExPack/winhttp.dll", "proxy"), ("BepInExPack/BepInEx/core/BepInEx.Preloader.dll", "pre")]);
        fx.cache("mod-v1", &[("Mod.dll", "v1"), ("BepInEx/config/Mod.cfg", "default-v1")]);
        fx.cache("mod-v2", &[("Mod.dll", "v2"), ("BepInEx/config/Mod.cfg", "default-v2")]);
        fx
    }

    #[test]
    fn installs_updates_toggles_and_removes() {
        let fx = fixture_with_loader();
        let empty = Lock::default();
        let v1 = Lock::from_mods(vec![loader(), locked("A-Mod", "1.0.0", "mod-v1", true)]);
        apply(&fx.paths, &fx.profile, &empty, &v1).unwrap();
        assert_eq!(fx.read("winhttp.dll").as_deref(), Some("proxy"));
        assert_eq!(fx.read("BepInEx/plugins/A-Mod/Mod.dll").as_deref(), Some("v1"));
        assert_eq!(fx.read("BepInEx/config/Mod.cfg").as_deref(), Some("default-v1"));
        assert_eq!(Lock::read(&fx.profile).unwrap(), v1);

        fs::write(fx.profile.join("BepInEx/config/Mod.cfg"), "player-edited").unwrap();
        let v2 = Lock::from_mods(vec![loader(), locked("A-Mod", "2.0.0", "mod-v2", true)]);
        apply(&fx.paths, &fx.profile, &v1, &v2).unwrap();
        assert_eq!(fx.read("BepInEx/plugins/A-Mod/Mod.dll").as_deref(), Some("v2"));
        assert_eq!(fx.read("BepInEx/config/Mod.cfg").as_deref(), Some("player-edited"));

        let disabled = Lock::from_mods(vec![loader(), locked("A-Mod", "2.0.0", "mod-v2", false)]);
        apply(&fx.paths, &fx.profile, &v2, &disabled).unwrap();
        assert_eq!(fx.read("BepInEx/plugins/A-Mod/Mod.dll"), None);
        assert_eq!(fx.read("BepInEx/plugins/A-Mod/Mod.dll.old").as_deref(), Some("v2"));

        apply(&fx.paths, &fx.profile, &disabled, &v2).unwrap();
        assert_eq!(fx.read("BepInEx/plugins/A-Mod/Mod.dll").as_deref(), Some("v2"));

        let removed = Lock::from_mods(vec![loader()]);
        apply(&fx.paths, &fx.profile, &v2, &removed).unwrap();
        assert!(!fx.profile.join("BepInEx/plugins/A-Mod").exists());
        assert!(!fx.profile.join(STAGING_DIR).exists());
    }

    #[test]
    fn updating_a_disabled_mod_keeps_it_disabled() {
        let fx = fixture_with_loader();
        let v1 = Lock::from_mods(vec![loader(), locked("A-Mod", "1.0.0", "mod-v1", false)]);
        apply(&fx.paths, &fx.profile, &Lock::default(), &v1).unwrap();
        let v2 = Lock::from_mods(vec![loader(), locked("A-Mod", "2.0.0", "mod-v2", false)]);
        apply(&fx.paths, &fx.profile, &v1, &v2).unwrap();
        assert_eq!(fx.read("BepInEx/plugins/A-Mod/Mod.dll.old").as_deref(), Some("v2"));
    }

    #[test]
    fn missing_cache_leaves_profile_untouched() {
        let fx = fixture_with_loader();
        let v1 = Lock::from_mods(vec![loader(), locked("A-Mod", "1.0.0", "mod-v1", true)]);
        apply(&fx.paths, &fx.profile, &Lock::default(), &v1).unwrap();
        let broken = Lock::from_mods(vec![loader(), locked("A-Mod", "3.0.0", "not-cached", true)]);
        assert!(apply(&fx.paths, &fx.profile, &v1, &broken).is_err());
        assert_eq!(fx.read("BepInEx/plugins/A-Mod/Mod.dll").as_deref(), Some("v1"));
        assert_eq!(Lock::read(&fx.profile).unwrap(), v1);
    }

    #[test]
    fn recovers_from_an_interrupted_commit() {
        let fx = fixture_with_loader();
        let v1 = Lock::from_mods(vec![loader(), locked("A-Mod", "1.0.0", "mod-v1", true)]);
        apply(&fx.paths, &fx.profile, &Lock::default(), &v1).unwrap();
        let v2 = Lock::from_mods(vec![loader(), locked("A-Mod", "2.0.0", "mod-v2", true)]);
        write_atomic(&fx.profile.join(APPLYING_MARKER), &serde_json::to_vec(&v2).unwrap()).unwrap();
        fs::remove_dir_all(fx.profile.join("BepInEx/plugins/A-Mod")).unwrap();

        assert!(recover(&fx.paths, &fx.profile).unwrap());
        assert_eq!(fx.read("BepInEx/plugins/A-Mod/Mod.dll").as_deref(), Some("v2"));
        assert_eq!(Lock::read(&fx.profile).unwrap(), v2);
        assert!(!recover(&fx.paths, &fx.profile).unwrap());
    }
}
