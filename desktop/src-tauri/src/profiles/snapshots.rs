use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::config::config_dir;
use super::lock::Lock;
use crate::error::{AppError, AppResult};
use crate::fsutil::{copy_dir, write_atomic};

const SNAPSHOTS_DIR: &str = ".snapshots";
const META_FILE: &str = "snapshot.json";
const LOCK_FILE: &str = "lock.json";
const CONFIG_DIR: &str = "config";
pub const KEEP: usize = 10;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: String,
    pub created_at: i64,
    /// `install`, `update`, `uninstall` or `rollback`; the UI translates it.
    pub reason: String,
    pub mod_count: usize,
    pub lock_hash: String,
}

fn root(profile_dir: &Path) -> PathBuf {
    profile_dir.join(SNAPSHOTS_DIR)
}

/// Mods are not copied: the lock pins exact archives, which stay in the shared cache.
/// Only the lock and the configs are needed to get back to this exact state.
pub fn create(profile_dir: &Path, reason: &str) -> AppResult<Snapshot> {
    let lock = Lock::read(profile_dir)?;
    let created_at = chrono::Utc::now().timestamp_millis();
    let mut id = created_at.to_string();
    while root(profile_dir).join(&id).exists() {
        id.push('_');
    }

    let staging = root(profile_dir).join(format!(".{id}.tmp"));
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging)?;
    let snapshot = Snapshot {
        id: id.clone(),
        created_at: created_at / 1000,
        reason: reason.to_string(),
        mod_count: lock.mods.len(),
        lock_hash: lock.hash.clone(),
    };
    write_atomic(&staging.join(LOCK_FILE), &serde_json::to_vec_pretty(&lock)?)?;
    let configs = config_dir(profile_dir);
    if configs.is_dir() {
        copy_dir(&configs, &staging.join(CONFIG_DIR))?;
    }
    write_atomic(&staging.join(META_FILE), &serde_json::to_vec_pretty(&snapshot)?)?;
    fs::rename(&staging, root(profile_dir).join(&id))?;
    prune(profile_dir, KEEP)?;
    Ok(snapshot)
}

pub fn list(profile_dir: &Path) -> AppResult<Vec<Snapshot>> {
    let Ok(entries) = fs::read_dir(root(profile_dir)) else { return Ok(Vec::new()) };
    let mut snapshots: Vec<Snapshot> = entries
        .flatten()
        .filter(|entry| !entry.file_name().to_string_lossy().starts_with('.'))
        .filter_map(|entry| fs::read(entry.path().join(META_FILE)).ok())
        .filter_map(|bytes| serde_json::from_slice(&bytes).ok())
        .collect();
    snapshots.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(snapshots)
}

fn prune(profile_dir: &Path, keep: usize) -> AppResult<()> {
    for old in list(profile_dir)?.into_iter().skip(keep) {
        fs::remove_dir_all(root(profile_dir).join(&old.id))?;
    }
    Ok(())
}

fn folder(profile_dir: &Path, id: &str) -> AppResult<PathBuf> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit() || c == '_') {
        return Err(AppError::Other("Unknown snapshot.".into()));
    }
    let path = root(profile_dir).join(id);
    if !path.join(META_FILE).is_file() {
        return Err(AppError::Other("This snapshot no longer exists.".into()));
    }
    Ok(path)
}

pub fn lock_of(profile_dir: &Path, id: &str) -> AppResult<Lock> {
    let stored: Lock = serde_json::from_slice(&fs::read(folder(profile_dir, id)?.join(LOCK_FILE))?)?;
    Ok(Lock::from_mods(stored.mods))
}

/// Copies the snapshot's configs aside first: taking the "before rollback" snapshot may prune this one.
pub fn stage_configs(profile_dir: &Path, id: &str) -> AppResult<PathBuf> {
    let saved = folder(profile_dir, id)?.join(CONFIG_DIR);
    let incoming = profile_dir.join(".config.restoring");
    let _ = fs::remove_dir_all(&incoming);
    if saved.is_dir() {
        copy_dir(&saved, &incoming)?;
    } else {
        fs::create_dir_all(&incoming)?;
    }
    Ok(incoming)
}

/// Swaps the whole config folder, so configs created after the snapshot disappear too.
pub fn swap_in_configs(profile_dir: &Path, staged: &Path, trash: &Path) -> AppResult<()> {
    let live = config_dir(profile_dir);
    crate::fsutil::remove_dir(&live, trash)?;
    fs::rename(staged, &live)?;
    Ok(())
}

pub fn delete(profile_dir: &Path, id: &str) -> AppResult<()> {
    Ok(fs::remove_dir_all(folder(profile_dir, id)?)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::lock::LockedMod;

    fn profile_with(version: &str, config: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), version, config);
        dir
    }

    fn write(dir: &Path, version: &str, config: &str) {
        let lock = Lock::from_mods(vec![LockedMod { id: "A-Mod".into(), version: version.into(), sha256: "x".into(), enabled: true }]);
        lock.write(dir).unwrap();
        fs::create_dir_all(config_dir(dir)).unwrap();
        fs::write(config_dir(dir).join("Mod.cfg"), config).unwrap();
    }

    #[test]
    fn snapshot_keeps_lock_and_configs_and_restores_them() {
        let dir = profile_with("1.0.0", "a = 1");
        let snapshot = create(dir.path(), "update").unwrap();
        assert_eq!(snapshot.mod_count, 1);

        write(dir.path(), "2.0.0", "a = 2");
        fs::write(config_dir(dir.path()).join("New.cfg"), "b = 1").unwrap();

        assert_eq!(lock_of(dir.path(), &snapshot.id).unwrap().mods[0].version, "1.0.0");
        let staged = stage_configs(dir.path(), &snapshot.id).unwrap();
        swap_in_configs(dir.path(), &staged, &dir.path().join(".trash")).unwrap();
        assert_eq!(fs::read_to_string(config_dir(dir.path()).join("Mod.cfg")).unwrap(), "a = 1");
        assert!(!config_dir(dir.path()).join("New.cfg").exists());
    }

    #[test]
    fn keeps_only_the_newest_snapshots() {
        let dir = profile_with("1.0.0", "a = 1");
        let ids: Vec<String> = (0..KEEP + 3).map(|_| create(dir.path(), "install").unwrap().id).collect();
        let kept = list(dir.path()).unwrap();
        assert_eq!(kept.len(), KEEP);
        assert_eq!(kept[0].id, *ids.last().unwrap());
        assert!(!kept.iter().any(|s| s.id == ids[0]));
    }

    #[test]
    fn rejects_unknown_or_unsafe_ids() {
        let dir = profile_with("1.0.0", "a = 1");
        assert!(lock_of(dir.path(), "../profile.lock.json").is_err());
        assert!(lock_of(dir.path(), "12345").is_err());
    }
}
