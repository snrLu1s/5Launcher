pub mod apply;
pub mod archive;
pub mod extract;
pub mod health;
pub mod layout;
pub mod resolver;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::error::{AppError, AppResult};
use crate::jobs::{Job, ProgressSink};
use crate::profiles::lock::{diff, Lock, LockDiff, LockedMod};
use crate::thunderstore::listing::{require_listing, DbCatalog};
use crate::AppState;
use resolver::{Request, ResolvedMod, Warning};

pub struct TargetMod {
    pub package: ResolvedMod,
    pub enabled: bool,
    pub expected_sha: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallPlan {
    pub diff: LockDiff,
    pub warnings: Vec<Warning>,
    pub download_bytes: i64,
}

struct Planned {
    target: Vec<TargetMod>,
    unlisted: Vec<LockedMod>,
    plan: InstallPlan,
}

fn plan(state: &AppState, current: &Lock, requests: &[Request]) -> AppResult<Planned> {
    let conn = state.db.conn();
    require_listing(&conn)?;
    let resolution = resolver::resolve(&DbCatalog(&conn), current, requests)?;
    drop(conn);

    let mut target = Vec::new();
    let mut download_bytes = 0;
    for package in resolution.mods {
        let existing = current.get(&package.id);
        if archive::cached_sha(&state.db, &state.paths, &package.id, &package.version)?.is_none() {
            download_bytes += package.file_size.max(0);
        }
        target.push(TargetMod {
            enabled: existing.is_none_or(|m| m.enabled),
            expected_sha: existing.filter(|m| m.version == package.version).map(|m| m.sha256.clone()),
            package,
        });
    }

    let unlisted: Vec<LockedMod> = resolution.unlisted.iter().filter_map(|id| current.get(id).cloned()).collect();
    let mut preview: Vec<LockedMod> = target
        .iter()
        .map(|t| LockedMod {
            id: t.package.id.clone(),
            version: t.package.version.clone(),
            sha256: t.expected_sha.clone().unwrap_or_default(),
            enabled: t.enabled,
        })
        .collect();
    preview.extend(unlisted.iter().cloned());
    let plan = InstallPlan { diff: diff(current, &Lock::from_mods(preview)), warnings: resolution.warnings, download_bytes };
    Ok(Planned { target, unlisted, plan })
}

/// Plans a fresh profile: what to download and what will be missing. Exact versions are pinned.
pub fn plan_new_profile(state: &AppState, requests: &[Request]) -> AppResult<(Vec<TargetMod>, InstallPlan)> {
    let Planned { target, plan, .. } = plan(state, &Lock::default(), requests)?;
    Ok((target, plan))
}

/// Downloads whatever is missing from the cache, then applies the result to the profile.
/// The profile is not touched until every archive is downloaded and verified.
pub async fn materialize(
    state: &AppState,
    profile_id: &str,
    target: &[TargetMod],
    keep: Vec<LockedMod>,
    job: &Job,
) -> AppResult<Lock> {
    let _cache = state.cache_gate.enter()?;
    let mut mods = keep;
    let total = target.len() as u64;
    for (index, item) in target.iter().enumerate() {
        job.check()?;
        job.report("prepare", Some(&item.package.id), index as u64, total);
        let sha256 = match archive::cached_sha(&state.db, &state.paths, &item.package.id, &item.package.version)? {
            Some(sha) if item.package.download_url.is_empty() => sha,
            _ => archive::ensure_cached(&state.http, &state.paths, &state.db, &item.package, item.expected_sha.as_deref(), job).await?,
        };
        mods.push(LockedMod {
            id: item.package.id.clone(),
            version: item.package.version.clone(),
            sha256,
            enabled: item.enabled,
        });
    }
    job.check()?;
    job.report("apply", None, 0, 0);

    let target = Lock::from_mods(mods);
    apply_blocking(state, profile_id, None, target.clone()).await?;
    Ok(target)
}

/// With `current` left out, the lock on disk is read right before applying.
async fn apply_blocking(state: &AppState, profile_id: &str, current: Option<Lock>, target: Lock) -> AppResult<()> {
    let paths = state.paths.clone();
    let profile_dir = paths.profile(profile_id);
    tokio::task::spawn_blocking(move || {
        let current = match current {
            Some(lock) => lock,
            None => Lock::read(&profile_dir)?,
        };
        apply::apply(&paths, &profile_dir, &current, &target)
    })
    .await
    .map_err(|err| AppError::Other(err.to_string()))?
}

fn current_lock(state: &AppState, profile_id: &str) -> AppResult<Lock> {
    crate::profiles::require(&state.db, profile_id)?;
    Lock::read(&state.paths.profile(profile_id))
}

#[tauri::command(async)]
pub fn preview_install(state: State<'_, AppState>, profile_id: String, requests: Vec<Request>) -> AppResult<InstallPlan> {
    let current = current_lock(&state, &profile_id)?;
    Ok(plan(&state, &current, &requests)?.plan)
}

#[tauri::command]
pub async fn install_mods(
    app: AppHandle,
    state: State<'_, AppState>,
    profile_id: String,
    requests: Vec<Request>,
    job_id: String,
) -> AppResult<InstallPlan> {
    let _busy = state.busy.claim(&profile_id)?;
    let guard = state.jobs.start(&app, job_id);
    let current = current_lock(&state, &profile_id)?;
    let Planned { target, unlisted, plan } = plan(&state, &current, &requests)?;
    if !current.mods.is_empty() && !plan.diff.is_empty() {
        let reason = if plan.diff.added.is_empty() && !plan.diff.updated.is_empty() { "update" } else { "install" };
        crate::profiles::snapshots::create(&state.paths.profile(&profile_id), reason)?;
    }
    materialize(&state, &profile_id, &target, unlisted, &guard.job).await?;
    Ok(plan)
}

#[tauri::command]
pub async fn uninstall_mod(state: State<'_, AppState>, profile_id: String, id: String) -> AppResult<()> {
    if layout::is_loader(&id) {
        return Err(AppError::Other("BepInEx cannot be removed from a profile".into()));
    }
    let _busy = state.busy.claim(&profile_id)?;
    let current = current_lock(&state, &profile_id)?;
    let target = Lock::from_mods(current.mods.iter().filter(|m| !m.id.eq_ignore_ascii_case(&id)).cloned().collect());
    crate::profiles::snapshots::create(&state.paths.profile(&profile_id), "uninstall")?;
    apply_blocking(&state, &profile_id, Some(current), target).await
}

#[tauri::command]
pub async fn set_mod_enabled(state: State<'_, AppState>, profile_id: String, id: String, enabled: bool) -> AppResult<()> {
    if layout::is_loader(&id) {
        return Err(AppError::Other("BepInEx cannot be disabled".into()));
    }
    let _busy = state.busy.claim(&profile_id)?;
    let current = current_lock(&state, &profile_id)?;
    let mods = current
        .mods
        .iter()
        .map(|m| LockedMod { enabled: if m.id.eq_ignore_ascii_case(&id) { enabled } else { m.enabled }, ..m.clone() })
        .collect();
    apply_blocking(&state, &profile_id, Some(current), Lock::from_mods(mods)).await
}

/// Every mod but the loader on or off at once.
#[tauri::command]
pub async fn set_all_mods_enabled(state: State<'_, AppState>, profile_id: String, enabled: bool) -> AppResult<()> {
    let _busy = state.busy.claim(&profile_id)?;
    let current = current_lock(&state, &profile_id)?;
    let mods = current
        .mods
        .iter()
        .map(|m| LockedMod { enabled: enabled || layout::is_loader(&m.id), ..m.clone() })
        .collect();
    apply_blocking(&state, &profile_id, Some(current), Lock::from_mods(mods)).await
}

/// Removes every disabled mod in one step, after a snapshot so it can be rolled back.
#[tauri::command]
pub async fn remove_disabled_mods(state: State<'_, AppState>, profile_id: String) -> AppResult<usize> {
    let _busy = state.busy.claim(&profile_id)?;
    let current = current_lock(&state, &profile_id)?;
    let kept: Vec<LockedMod> = current.mods.iter().filter(|m| m.enabled || layout::is_loader(&m.id)).cloned().collect();
    let removed = current.mods.len() - kept.len();
    if removed > 0 {
        crate::profiles::snapshots::create(&state.paths.profile(&profile_id), "uninstall")?;
        apply_blocking(&state, &profile_id, Some(current), Lock::from_mods(kept)).await?;
    }
    Ok(removed)
}

#[tauri::command(async)]
pub fn cancel_job(state: State<'_, AppState>, job_id: String) -> bool {
    state.jobs.cancel(&job_id)
}

#[cfg(test)]
mod live_tests {
    use super::*;
    use crate::db::Db;
    use crate::paths::AppPaths;
    use crate::thunderstore::listing;

    /// Hits the real Thunderstore: `cargo test -- --ignored live`.
    #[tokio::test]
    #[ignore]
    async fn live_install_into_fresh_profile() {
        let root = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(root.path().to_path_buf()).unwrap();
        let state = AppState {
            db: Db::open(&paths.db_files()).unwrap(),
            http: reqwest::Client::builder().user_agent("5Launcher-test").build().unwrap(),
            paths,
            jobs: Default::default(),
            busy: Default::default(),
            listing_refresh: Default::default(),
            cache_gate: Default::default(),
            game_watch: Default::default(),
        };
        let job = Job::detached();
        let refreshed = listing::refresh(&state.http, &state.paths.cache_database(), &state.db, &job).await.unwrap();
        assert!(refreshed.packages > 1000, "listing has {} packages", refreshed.packages);
        let db_mb = std::fs::metadata(state.paths.cache_database()).unwrap().len() / 1_048_576;
        println!("listing: {} packages, database {db_mb} MB", refreshed.packages);
        assert!(db_mb < 150, "database is {db_mb} MB");

        let profile_dir = state.paths.profile("live");
        std::fs::create_dir_all(&profile_dir).unwrap();
        let requests = [Request { id: "notnotnotswipez-MoreCompany".into(), version: None }];
        let Planned { target, unlisted, plan } = plan(&state, &Lock::default(), &requests).unwrap();
        assert!(plan.diff.added.iter().any(|m| m.id == layout::LOADER_ID));
        let lock = materialize(&state, "live", &target, unlisted, &job).await.unwrap();

        assert_eq!(Lock::read(&profile_dir).unwrap(), lock);
        assert!(crate::game::doorstop::preloader(&profile_dir).is_ok());
        assert!(profile_dir.join("winhttp.dll").is_file());
        assert!(profile_dir.join("BepInEx/plugins/notnotnotswipez-MoreCompany").is_dir());
        println!("{}", serde_json::to_string_pretty(&lock).unwrap());
        for file in crate::fsutil::files_recursive(&profile_dir).unwrap().iter().take(40) {
            println!("{}", file.strip_prefix(&profile_dir).unwrap().display());
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileReport {
    pub updates: Vec<health::Update>,
    pub issues: Vec<health::Issue>,
}

#[tauri::command(async)]
pub fn profile_report(state: State<'_, AppState>, profile_id: String) -> AppResult<ProfileReport> {
    let lock = current_lock(&state, &profile_id)?;
    let conn = state.db.conn();
    let catalog = DbCatalog(&conn);
    Ok(ProfileReport {
        updates: health::updates(&catalog, &lock)?,
        issues: health::check(&catalog, &lock, &state.paths.profile(&profile_id))?,
    })
}
