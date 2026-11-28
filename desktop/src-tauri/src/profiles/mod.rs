pub mod lock;
pub mod config;
pub mod meta;
pub mod snapshots;
pub mod transfer;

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
    pub playtime: crate::stats::Playtime,
    /// The group this profile follows, and the group build it last matched.
    pub group_id: Option<String>,
    pub applied_rev: i64,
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
    let group = meta::ProfileMeta::read(&dir).ok().and_then(|meta| meta.group);
    Profile {
        playtime: crate::stats::playtime(&state.db, &id),
        group_id: group.as_ref().map(|link| link.group_id.clone()),
        applied_rev: group.map_or(0, |link| link.applied_rev),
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
    let id = create_named(&state, &name)?;
    get_profile(&state, &id)
}

pub fn create_named(state: &AppState, name: &str) -> AppResult<String> {
    let id = insert_profile(&state.db, &clean_name(name)?)?;
    let dir = state.paths.profile(&id);
    fs::create_dir_all(&dir)?;
    Lock::default().write(&dir)?;
    Ok(id)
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
    pub package_url: Option<String>,
    pub side: crate::install::health::Side,
    pub side_overridden: bool,
}

#[tauri::command(async)]
pub fn profile_mods(state: State<'_, AppState>, id: String) -> AppResult<Vec<ProfileMod>> {
    require(&state.db, &id)?;
    let lock = Lock::read(&state.paths.profile(&id))?;
    let meta = meta::ProfileMeta::read(&state.paths.profile(&id))?;
    let conn = state.db.conn();
    lock.mods
        .into_iter()
        .map(|locked| {
            let summary = listing::summary(&conn, &locked.id)?;
            let (owner, name) = locked.id.split_once('-').unwrap_or(("", &locked.id));
            let overridden = meta.side_override(&locked.id);
            let automatic = crate::install::health::side_from_categories(summary.as_ref().map_or(&[][..], |s| &s.categories));
            Ok(ProfileMod {
                is_loader: crate::install::layout::is_loader(&locked.id),
                name: summary.as_ref().map(|s| s.name.clone()).unwrap_or_else(|| name.to_string()),
                owner: summary.as_ref().map(|s| s.owner.clone()).unwrap_or_else(|| owner.to_string()),
                description: summary.as_ref().map(|s| s.description.clone()).unwrap_or_default(),
                icon: summary.as_ref().map(|s| s.icon.clone()).unwrap_or_default(),
                latest: summary.as_ref().map(|s| s.latest.clone()),
                is_deprecated: summary.as_ref().is_some_and(|s| s.is_deprecated),
                package_url: summary.as_ref().map(|s| s.package_url.clone()),
                side: overridden.unwrap_or(automatic),
                side_overridden: overridden.is_some(),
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModPaths {
    pub folder: Option<String>,
    pub configs: Vec<String>,
}

/// Configs are named by plugin GUID, which the lock does not know, so they are matched by mod name.
pub fn find_configs(config_dir: &std::path::Path, mod_id: &str) -> Vec<std::path::PathBuf> {
    let simplify = |text: &str| text.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
    let name = simplify(mod_id.split_once('-').map_or(mod_id, |(_, name)| name));
    if name.len() < 3 {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(config_dir) else { return Vec::new() };
    let mut found: Vec<_> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cfg")))
        .filter(|path| path.file_stem().is_some_and(|stem| simplify(&stem.to_string_lossy()).contains(&name)))
        .collect();
    found.sort();
    found
}

#[tauri::command(async)]
pub fn mod_paths(state: State<'_, AppState>, profile_id: String, id: String) -> AppResult<ModPaths> {
    require(&state.db, &profile_id)?;
    let profile_dir = state.paths.profile(&profile_id);
    let folder = crate::install::layout::MOD_ROUTES
        .iter()
        .map(|route| profile_dir.join(route).join(&id))
        .find(|path| path.is_dir());
    let configs = find_configs(&profile_dir.join("BepInEx").join("config"), &id);
    let text = |path: std::path::PathBuf| path.to_string_lossy().to_string();
    Ok(ModPaths { folder: folder.map(text), configs: configs.into_iter().map(text).collect() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_configs_by_mod_name() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["me.swipez.melonloader.morecompany.cfg", "BepInEx.cfg", "LateCompany.cfg", "morecompany.txt"] {
            fs::write(dir.path().join(name), "").unwrap();
        }
        let found = find_configs(dir.path(), "notnotnotswipez-MoreCompany");
        assert_eq!(found.len(), 1);
        assert!(found[0].ends_with("me.swipez.melonloader.morecompany.cfg"));
        assert!(find_configs(dir.path(), "BepInEx-BepInExPack").is_empty());
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedMod {
    pub id: String,
    pub version: String,
    pub enabled: bool,
    /// `ok`, `missing` (gone from Thunderstore, skipped) or `replaced` (that version is gone, `using` is installed instead).
    pub status: &'static str,
    pub using: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub token: String,
    pub profile_name: String,
    pub suggested_name: String,
    pub mods: Vec<ImportedMod>,
    pub config_files: usize,
    pub plan: crate::install::InstallPlan,
}

fn import_requests(export: &transfer::ProfileExport) -> Vec<crate::install::resolver::Request> {
    export
        .mods
        .iter()
        .map(|m| crate::install::resolver::Request { id: m.id.clone(), version: Some(m.version.clone()) })
        .collect()
}

fn staged_import(state: &AppState, token: &str) -> AppResult<std::path::PathBuf> {
    if token.len() != 32 || !token.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::Other("Unknown import.".into()));
    }
    let path = state.paths.temp().join(format!("{token}.r2z"));
    if !path.is_file() {
        return Err(AppError::Other("The import expired. Start it again.".into()));
    }
    Ok(path)
}

fn profile_names(db: &Db) -> AppResult<Vec<String>> {
    Ok(db
        .conn()
        .prepare("SELECT name FROM profiles")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

fn preview_staged(state: &AppState, token: String) -> AppResult<ImportPreview> {
    use crate::install::resolver::Warning;
    let (export, config_files) = transfer::read_export(&staged_import(state, &token)?)?;
    let (_, plan) = crate::install::plan_new_profile(state, &import_requests(&export))?;
    let mods = export
        .mods
        .iter()
        .map(|m| {
            let missing = plan.warnings.iter().any(|w| matches!(w, Warning::MissingPackage { id, required_by: None } if id.eq_ignore_ascii_case(&m.id)));
            let using = plan.warnings.iter().find_map(|w| match w {
                Warning::VersionUnavailable { id, using, .. } if id.eq_ignore_ascii_case(&m.id) => Some(using.clone()),
                _ => None,
            });
            ImportedMod {
                id: m.id.clone(),
                version: m.version.clone(),
                enabled: m.enabled,
                status: if missing { "missing" } else if using.is_some() { "replaced" } else { "ok" },
                using,
            }
        })
        .collect();
    Ok(ImportPreview {
        suggested_name: transfer::unique_name(&export.name, &profile_names(&state.db)?),
        profile_name: export.name,
        token,
        mods,
        config_files,
        plan,
    })
}

fn new_import_token(state: &AppState) -> (String, std::path::PathBuf) {
    let token = uuid::Uuid::new_v4().simple().to_string();
    let path = state.paths.temp().join(format!("{token}.r2z"));
    (token, path)
}

#[tauri::command]
pub async fn preview_import_code(state: State<'_, AppState>, code: String) -> AppResult<ImportPreview> {
    let bytes = transfer::download_code(&state.http, &code).await?;
    let (token, path) = new_import_token(&state);
    crate::fsutil::write_atomic(&path, &bytes)?;
    preview_staged(&state, token)
}

#[tauri::command(async)]
pub fn preview_import_file(state: State<'_, AppState>, path: String) -> AppResult<ImportPreview> {
    let (token, staged) = new_import_token(&state);
    fs::copy(&path, &staged)?;
    preview_staged(&state, token)
}

/// Mods first, then the imported configs on top, as r2modman does. Any failure removes the half-made profile.
#[tauri::command]
pub async fn import_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    token: String,
    name: String,
    job_id: String,
) -> AppResult<Profile> {
    let zip_path = staged_import(&state, &token)?;
    let (export, _) = transfer::read_export(&zip_path)?;
    let (mut target, _) = crate::install::plan_new_profile(&state, &import_requests(&export))?;
    for item in &mut target {
        item.enabled = export.mods.iter().find(|m| m.id.eq_ignore_ascii_case(&item.package.id)).is_none_or(|m| m.enabled);
    }

    let new_id = insert_profile(&state.db, &clean_name(&name)?)?;
    let new_dir = state.paths.profile(&new_id);
    let result = async {
        fs::create_dir_all(&new_dir)?;
        Lock::default().write(&new_dir)?;
        let guard = state.jobs.start(&app, job_id);
        materialize(&state, &new_id, &target, Vec::new(), &guard.job).await?;
        let (zip_path, profile_dir) = (zip_path.clone(), new_dir.clone());
        tokio::task::spawn_blocking(move || transfer::apply_configs(&zip_path, &profile_dir))
            .await
            .map_err(|err| AppError::Other(err.to_string()))?
    }
    .await;

    let _ = fs::remove_file(&zip_path);
    if let Err(err) = result {
        let _ = state.db.conn().execute("DELETE FROM profiles WHERE id = ?1", [&new_id]);
        let _ = remove_dir(&new_dir, &state.paths.temp());
        return Err(err);
    }
    get_profile(&state, &new_id)
}

#[tauri::command(async)]
pub fn export_profile_file(state: State<'_, AppState>, profile_id: String, path: String) -> AppResult<()> {
    let name = require(&state.db, &profile_id)?;
    let profile_dir = state.paths.profile(&profile_id);
    let lock = Lock::read(&profile_dir)?;
    let zip = crate::thunderstore::profile_code::build_export_zip(&profile_dir, &name, &lock)?;
    crate::fsutil::write_atomic(std::path::Path::new(&path), &zip)
}

#[tauri::command(async)]
pub fn set_mod_side(
    state: State<'_, AppState>,
    profile_id: String,
    id: String,
    side: Option<crate::install::health::Side>,
) -> AppResult<()> {
    require(&state.db, &profile_id)?;
    let dir = state.paths.profile(&profile_id);
    let mut profile_meta = meta::ProfileMeta::read(&dir)?;
    profile_meta.set_side(&id, side);
    profile_meta.write(&dir)
}

#[tauri::command(async)]
pub fn list_snapshots(state: State<'_, AppState>, profile_id: String) -> AppResult<Vec<snapshots::Snapshot>> {
    require(&state.db, &profile_id)?;
    snapshots::list(&state.paths.profile(&profile_id))
}

#[tauri::command(async)]
pub fn delete_snapshot(state: State<'_, AppState>, profile_id: String, snapshot_id: String) -> AppResult<()> {
    require(&state.db, &profile_id)?;
    snapshots::delete(&state.paths.profile(&profile_id), &snapshot_id)
}

/// Takes a "rollback" snapshot of the current state first, so a rollback can itself be undone.
#[tauri::command]
pub async fn restore_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
    profile_id: String,
    snapshot_id: String,
    job_id: String,
) -> AppResult<Profile> {
    require(&state.db, &profile_id)?;
    let _busy = state.busy.claim(&profile_id)?;
    let dir = state.paths.profile(&profile_id);
    let target_lock = snapshots::lock_of(&dir, &snapshot_id)?;
    let staged_configs = snapshots::stage_configs(&dir, &snapshot_id)?;
    let target = target_from_lock(&state, &target_lock)?;

    snapshots::create(&dir, "rollback")?;
    let guard = state.jobs.start(&app, job_id);
    let restored = materialize(&state, &profile_id, &target, Vec::new(), &guard.job).await;
    if let Err(err) = restored {
        let _ = fs::remove_dir_all(&staged_configs);
        return Err(err);
    }
    snapshots::swap_in_configs(&dir, &staged_configs, &state.paths.temp())?;
    get_profile(&state, &profile_id)
}

#[tauri::command(async)]
pub fn list_configs(state: State<'_, AppState>, profile_id: String) -> AppResult<Vec<config::ConfigFileInfo>> {
    require(&state.db, &profile_id)?;
    config::list(&state.paths.profile(&profile_id))
}

#[tauri::command(async)]
pub fn read_config(state: State<'_, AppState>, profile_id: String, path: String) -> AppResult<config::ConfigFile> {
    require(&state.db, &profile_id)?;
    config::read(&config::resolve(&state.paths.profile(&profile_id), &path)?)
}

#[tauri::command(async)]
pub fn save_config(
    state: State<'_, AppState>,
    profile_id: String,
    path: String,
    changes: Vec<config::ConfigChange>,
) -> AppResult<config::ConfigFile> {
    require(&state.db, &profile_id)?;
    config::save(&config::resolve(&state.paths.profile(&profile_id), &path)?, &changes)
}

/// Paths of `.cfg` files relative to `BepInEx/config`, best guess first, for "Open config" on a mod.
#[tauri::command(async)]
pub fn mod_config_paths(state: State<'_, AppState>, profile_id: String, id: String) -> AppResult<Vec<String>> {
    require(&state.db, &profile_id)?;
    let dir = config::config_dir(&state.paths.profile(&profile_id));
    Ok(find_configs(&dir, &id)
        .into_iter()
        .filter_map(|path| path.strip_prefix(&dir).ok().map(|p| p.to_string_lossy().replace('\\', "/")))
        .collect())
}
