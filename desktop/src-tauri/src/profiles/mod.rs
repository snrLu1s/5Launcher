pub mod lock;

use std::fs;

use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::db::{now_unix, Db};
use crate::error::{AppError, AppResult};
use crate::fsutil::{copy_dir, remove_dir};
use crate::install::resolver::ResolvedMod;
use crate::install::{materialize, TargetMod};
use crate::thunderstore::listing::{self, DbCatalog};
use crate::AppState;
use lock::Lock;

const MAX_NAME_LENGTH: usize = 48;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub mod_count: usize,
    pub lock_hash: String,
    pub path: String,
}

pub fn require(db: &Db, id: &str) -> AppResult<String> {
    db.conn()
        .query_row("SELECT name FROM profiles WHERE id = ?1", [id], |row| row.get(0))
        .optional()?
        .ok_or_else(|| AppError::ProfileNotFound(id.to_string()))
}

fn clean_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME_LENGTH || name.chars().any(char::is_control) {
        return Err(AppError::InvalidName);
    }
    Ok(name.to_string())
}

fn insert_profile(db: &Db, name: &str) -> AppResult<String> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let inserted = db.conn().execute(
        "INSERT INTO profiles (id, name, created_at) VALUES (?1, ?2, ?3)",
        params![id, name, now_unix()],
    );
    match inserted {
        Err(rusqlite::Error::SqliteFailure(err, _)) if err.code == rusqlite::ErrorCode::ConstraintViolation => {
            Err(AppError::ProfileExists(name.to_string()))
        }
        other => other.map(|_| id).map_err(Into::into),
    }
}

fn load(state: &AppState, id: String, name: String, created_at: i64) -> Profile {
    let dir = state.paths.profile(&id);
    let lock = Lock::read(&dir).unwrap_or_default();
    Profile {
        mod_count: lock.mods.iter().filter(|m| !crate::install::layout::is_loader(&m.id)).count(),
        lock_hash: lock.hash,
        path: dir.to_string_lossy().to_string(),
        id,
        name,
        created_at,
    }
}

#[tauri::command(async)]
pub fn list_profiles(state: State<'_, AppState>) -> AppResult<Vec<Profile>> {
    let rows: Vec<(String, String, i64)> = state
        .db
        .conn()
        .prepare("SELECT id, name, created_at FROM profiles ORDER BY name COLLATE NOCASE")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows.into_iter().map(|(id, name, created_at)| load(&state, id, name, created_at)).collect())
}

fn get_profile(state: &AppState, id: &str) -> AppResult<Profile> {
    let (name, created_at): (String, i64) = state
        .db
        .conn()
        .query_row("SELECT name, created_at FROM profiles WHERE id = ?1", [id], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?
        .ok_or_else(|| AppError::ProfileNotFound(id.to_string()))?;
    Ok(load(state, id.to_string(), name, created_at))
}

/// Creates an empty profile; the caller installs BepInEx right after, which needs the network.
#[tauri::command(async)]
pub fn create_profile(state: State<'_, AppState>, name: String) -> AppResult<Profile> {
    let id = insert_profile(&state.db, &clean_name(&name)?)?;
    let dir = state.paths.profile(&id);
    fs::create_dir_all(&dir)?;
    Lock::default().write(&dir)?;
    get_profile(&state, &id)
}

#[tauri::command(async)]
pub fn rename_profile(state: State<'_, AppState>, id: String, name: String) -> AppResult<Profile> {
    require(&state.db, &id)?;
    let name = clean_name(&name)?;
    let updated = state.db.conn().execute("UPDATE profiles SET name = ?1 WHERE id = ?2", params![name, id]);
    match updated {
        Err(rusqlite::Error::SqliteFailure(err, _)) if err.code == rusqlite::ErrorCode::ConstraintViolation => {
            return Err(AppError::ProfileExists(name))
        }
        other => other?,
    };
    get_profile(&state, &id)
}

/// Configs are copied; mods are re-linked from the shared cache instead of being copied file by file.
#[tauri::command]
pub async fn clone_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    name: String,
    job_id: String,
) -> AppResult<Profile> {
    require(&state.db, &id)?;
    let source_dir = state.paths.profile(&id);
    let source_lock = Lock::read(&source_dir)?;
    let new_id = insert_profile(&state.db, &clean_name(&name)?)?;
    let new_dir = state.paths.profile(&new_id);

    let result = async {
        fs::create_dir_all(&new_dir)?;
        Lock::default().write(&new_dir)?;
        let config = source_dir.join("BepInEx").join("config");
        if config.is_dir() {
            copy_dir(&config, &new_dir.join("BepInEx").join("config"))?;
        }
        let guard = state.jobs.start(&app, job_id);
        let target = target_from_lock(&state, &source_lock)?;
        materialize(&state, &new_id, &target, Vec::new(), &guard.job).await
    }
    .await;

    if let Err(err) = result {
        let _ = state.db.conn().execute("DELETE FROM profiles WHERE id = ?1", [&new_id]);
        let _ = remove_dir(&new_dir, &state.paths.temp());
        return Err(err);
    }
    get_profile(&state, &new_id)
}

/// Turns an existing lock back into download instructions, keeping the archive hashes it recorded.
pub fn target_from_lock(state: &AppState, lock: &Lock) -> AppResult<Vec<TargetMod>> {
    let conn = state.db.conn();
    let catalog = DbCatalog(&conn);
    let mut target = Vec::new();
    for locked in &lock.mods {
        let version = listing::Catalog::package(&catalog, &locked.id)?.and_then(|p| p.version(&locked.version).cloned());
        let (download_url, file_size) = match version {
            Some(v) => (v.download_url, v.file_size),
            None if state.paths.extracted_for(&locked.sha256).is_dir() => (String::new(), 0),
            None => return Err(AppError::PackageNotFound(format!("{}@{}", locked.id, locked.version))),
        };
        target.push(TargetMod {
            package: ResolvedMod { id: locked.id.clone(), version: locked.version.clone(), download_url, file_size },
            enabled: locked.enabled,
            expected_sha: Some(locked.sha256.clone()).filter(|sha| !sha.is_empty()),
        });
    }
    Ok(target)
}

#[tauri::command(async)]
pub fn delete_profile(state: State<'_, AppState>, id: String) -> AppResult<()> {
    require(&state.db, &id)?;
    let _busy = state.busy.claim(&id)?;
    remove_dir(&state.paths.profile(&id), &state.paths.temp())?;
    state.db.conn().execute("DELETE FROM profiles WHERE id = ?1", [&id])?;
    if state.db.setting(crate::game::ACTIVE_PROFILE_KEY)?.as_deref() == Some(id.as_str()) {
        state.db.remove_setting(crate::game::ACTIVE_PROFILE_KEY)?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMod {
    pub id: String,
    pub version: String,
    pub enabled: bool,
    pub is_loader: bool,
    pub name: String,
    pub owner: String,
    pub description: String,
    pub icon: String,
    pub latest: Option<String>,
    pub is_deprecated: bool,
    pub categories: Vec<String>,
}

#[tauri::command(async)]
pub fn profile_mods(state: State<'_, AppState>, id: String) -> AppResult<Vec<ProfileMod>> {
    require(&state.db, &id)?;
    let lock = Lock::read(&state.paths.profile(&id))?;
    let conn = state.db.conn();
    lock.mods
        .into_iter()
        .map(|locked| {
            let summary = listing::summary(&conn, &locked.id)?;
            let (owner, name) = locked.id.split_once('-').unwrap_or(("", &locked.id));
            Ok(ProfileMod {
                is_loader: crate::install::layout::is_loader(&locked.id),
                name: summary.as_ref().map(|s| s.name.clone()).unwrap_or_else(|| name.to_string()),
                owner: summary.as_ref().map(|s| s.owner.clone()).unwrap_or_else(|| owner.to_string()),
                description: summary.as_ref().map(|s| s.description.clone()).unwrap_or_default(),
                icon: summary.as_ref().map(|s| s.icon.clone()).unwrap_or_default(),
                latest: summary.as_ref().map(|s| s.latest.clone()),
                is_deprecated: summary.as_ref().is_some_and(|s| s.is_deprecated),
                categories: summary.map(|s| s.categories).unwrap_or_default(),
                id: locked.id,
                version: locked.version,
                enabled: locked.enabled,
            })
        })
        .collect()
}

#[tauri::command(async)]
pub fn profile_lock(state: State<'_, AppState>, id: String) -> AppResult<Lock> {
    require(&state.db, &id)?;
    Lock::read(&state.paths.profile(&id))
}
