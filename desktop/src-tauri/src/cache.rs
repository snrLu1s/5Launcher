use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::paths::AppPaths;
use crate::profiles::lock::Lock;
use crate::AppState;

/// Installs read the shared cache while cleaning deletes from it; the two must never overlap.
#[derive(Default)]
pub struct CacheGate(Mutex<GateState>);

#[derive(Default)]
struct GateState {
    users: usize,
    cleaning: bool,
}

pub struct CacheUse(Arc<CacheGate>);
pub struct CacheClean(Arc<CacheGate>);

impl CacheGate {
    pub fn enter(self: &Arc<Self>) -> AppResult<CacheUse> {
        let mut state = self.0.lock().unwrap();
        if state.cleaning {
            return Err(AppError::CacheBusy);
        }
        state.users += 1;
        Ok(CacheUse(Arc::clone(self)))
    }

    fn clean(self: &Arc<Self>) -> AppResult<CacheClean> {
        let mut state = self.0.lock().unwrap();
        if state.cleaning || state.users > 0 {
            return Err(AppError::CacheBusy);
        }
        state.cleaning = true;
        Ok(CacheClean(Arc::clone(self)))
    }
}

impl Drop for CacheUse {
    fn drop(&mut self) {
        self.0 .0.lock().unwrap().users -= 1;
    }
}

impl Drop for CacheClean {
    fn drop(&mut self) {
        self.0 .0.lock().unwrap().cleaning = false;
    }
}

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CacheUsage {
    pub archives_bytes: u64,
    pub extracted_bytes: u64,
    pub packages: usize,
    /// Packages no profile and no snapshot points at any more.
    pub unused_packages: usize,
    pub unused_bytes: u64,
    pub temp_bytes: u64,
    pub logs_bytes: u64,
}

fn size_of(path: &Path) -> u64 {
    if path.is_file() {
        return path.metadata().map_or(0, |meta| meta.len());
    }
    crate::fsutil::files_recursive(path)
        .unwrap_or_default()
        .iter()
        .filter_map(|file| file.metadata().ok())
        .map(|meta| meta.len())
        .sum()
}

fn read_lock(path: &Path) -> Option<Lock> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Snapshots count as users: a rollback must still find its exact archives.
fn referenced(paths: &AppPaths) -> HashSet<String> {
    let mut shas = HashSet::new();
    let Ok(profiles) = fs::read_dir(paths.profiles()) else { return shas };
    for profile in profiles.flatten().map(|entry| entry.path()) {
        let mut locks = vec![profile.join("profile.lock.json")];
        if let Ok(snapshots) = fs::read_dir(profile.join(".snapshots")) {
            locks.extend(snapshots.flatten().map(|entry| entry.path().join("lock.json")));
        }
        for lock in locks.iter().filter_map(|path| read_lock(path)) {
            shas.extend(lock.mods.into_iter().map(|locked| locked.sha256.to_lowercase()));
        }
    }
    shas
}

/// Every package in the cache, by archive sha256: from the archive files and the unpacked folders.
fn cached(paths: &AppPaths) -> HashSet<String> {
    let names = |dir: &Path| -> Vec<String> {
        fs::read_dir(dir)
            .map(|entries| entries.flatten().filter_map(|entry| entry.file_name().into_string().ok()).collect())
            .unwrap_or_default()
    };
    let mut shas: HashSet<String> = names(&paths.archives()).into_iter().filter_map(|name| name.strip_suffix(".zip").map(str::to_lowercase)).collect();
    shas.extend(names(&paths.extracted()).into_iter().filter(|name| name.len() == 64).map(|name| name.to_lowercase()));
    shas
}

pub fn usage(paths: &AppPaths) -> CacheUsage {
    let cached = cached(paths);
    let used = referenced(paths);
    let unused: Vec<&String> = cached.iter().filter(|sha| !used.contains(*sha)).collect();
    CacheUsage {
        archives_bytes: size_of(&paths.archives()),
        extracted_bytes: size_of(&paths.extracted()),
        packages: cached.len(),
        unused_packages: unused.len(),
        unused_bytes: unused.iter().map(|sha| size_of(&paths.archive_for(sha)) + size_of(&paths.extracted_for(sha))).sum(),
        temp_bytes: size_of(&paths.temp()),
        logs_bytes: size_of(&paths.logs()),
    }
}

/// Removes what nothing points at. Profile files are hard links, so mods in use are never touched.
pub fn clean(paths: &AppPaths, db: &crate::db::Db) -> AppResult<u64> {
    let used = referenced(paths);
    let mut freed = 0;
    for sha in cached(paths).into_iter().filter(|sha| !used.contains(sha)) {
        let (archive, extracted) = (paths.archive_for(&sha), paths.extracted_for(&sha));
        freed += size_of(&archive) + size_of(&extracted);
        if archive.exists() {
            fs::remove_file(&archive)?;
        }
        if extracted.exists() {
            crate::fsutil::remove_dir(&extracted, &paths.temp())?;
        }
        db.conn().execute("DELETE FROM archives WHERE lower(sha256) = ?1", [&sha])?;
    }
    if let Ok(entries) = fs::read_dir(paths.temp()) {
        for entry in entries.flatten() {
            let path = entry.path();
            freed += size_of(&path);
            let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
        }
    }
    Ok(freed)
}

#[tauri::command(async)]
pub fn cache_usage(state: State<'_, AppState>) -> CacheUsage {
    usage(&state.paths)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cleaned {
    pub freed_bytes: u64,
    pub usage: CacheUsage,
}

#[tauri::command(async)]
pub fn clean_cache(state: State<'_, AppState>) -> AppResult<Cleaned> {
    let _clean = state.cache_gate.clean()?;
    let freed_bytes = clean(&state.paths, &state.db)?;
    tracing::info!(freed_bytes, "cache cleaned");
    Ok(Cleaned { freed_bytes, usage: usage(&state.paths) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::lock::LockedMod;

    fn sha(n: char) -> String {
        n.to_string().repeat(64)
    }

    #[test]
    fn keeps_what_profiles_and_snapshots_use() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf()).unwrap();
        for n in ['a', 'b', 'c'] {
            fs::write(paths.archive_for(&sha(n)), vec![0u8; 100]).unwrap();
            fs::create_dir_all(paths.extracted_for(&sha(n))).unwrap();
            fs::write(paths.extracted_for(&sha(n)).join("x.dll"), vec![0u8; 50]).unwrap();
        }
        let locked = |n| LockedMod { id: format!("A-M{n}"), version: "1.0.0".into(), sha256: sha(n), enabled: true };
        let profile = paths.profile("p1");
        fs::create_dir_all(profile.join(".snapshots/1")).unwrap();
        fs::write(profile.join("profile.lock.json"), serde_json::to_vec(&Lock::from_mods(vec![locked('a')])).unwrap()).unwrap();
        fs::write(profile.join(".snapshots/1/lock.json"), serde_json::to_vec(&Lock::from_mods(vec![locked('b')])).unwrap()).unwrap();
        fs::write(paths.temp().join("x.part"), vec![0u8; 7]).unwrap();

        let before = usage(&paths);
        assert_eq!((before.packages, before.unused_packages, before.unused_bytes, before.temp_bytes), (3, 1, 150, 7));

        let db = crate::db::Db::open(&paths.database()).unwrap();
        assert_eq!(clean(&paths, &db).unwrap(), 157);
        assert!(paths.archive_for(&sha('a')).exists() && paths.extracted_for(&sha('b')).exists());
        assert!(!paths.archive_for(&sha('c')).exists() && !paths.extracted_for(&sha('c')).exists());
        assert_eq!(usage(&paths).unused_packages, 0);
    }

    #[test]
    fn cleaning_waits_for_installs() {
        let gate = Arc::new(CacheGate::default());
        let install = gate.enter().unwrap();
        assert!(gate.clean().is_err());
        drop(install);
        let cleaning = gate.clean().unwrap();
        assert!(gate.enter().is_err());
        drop(cleaning);
        assert!(gate.enter().is_ok());
    }
}
