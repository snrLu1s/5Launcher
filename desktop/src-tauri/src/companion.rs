//! The 5Launcher Companion mod (see `companion/` in the repository). It reports the Steam lobby the
//! player is in and joins a friend's lobby on request; the launcher and the mod talk through small
//! JSON files in the profile's `BepInEx/5launcher` folder.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, State};

use crate::error::{AppError, AppResult};
use crate::fsutil::write_atomic;
use crate::AppState;

const DLL: &str = "FiveLauncher.Companion.dll";
/// Not a Thunderstore id, so installs and group syncs never touch it.
const PLUGIN_FOLDER: &str = "5Launcher-Companion";
/// The mod rewrites its status every 5 s; older than this means the game is gone.
const STATUS_FRESH_SECS: i64 = 20;

fn exchange(profile_dir: &Path) -> PathBuf {
    profile_dir.join("BepInEx").join("5launcher")
}

/// Copies the bundled DLL into the profile when it is missing or differs, so it updates together
/// with the launcher.
pub fn ensure_installed(app: &AppHandle, profile_dir: &Path) -> AppResult<()> {
    let source = app
        .path()
        .resolve(format!("companion/{DLL}"), BaseDirectory::Resource)
        .map_err(|err| AppError::Other(err.to_string()))?;
    let bytes = fs::read(&source)?;
    let target = profile_dir.join("BepInEx").join("plugins").join(PLUGIN_FOLDER).join(DLL);
    if fs::read(&target).ok().as_deref() == Some(bytes.as_slice()) {
        return Ok(());
    }
    fs::create_dir_all(target.parent().expect("plugin path has a parent"))?;
    write_atomic(&target, &bytes)?;
    tracing::info!(profile = ?profile_dir.file_name(), "installed the companion mod");
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbyStatus {
    #[serde(rename = "lobby")]
    pub id: String,
    pub host: bool,
    pub joinable: bool,
    pub in_round: bool,
    pub members: u32,
    pub max: u32,
    pub at: i64,
}

/// The lobby the player is in right now, if the game is running with the mod.
pub fn lobby_status(profile_dir: &Path) -> Option<LobbyStatus> {
    let text = fs::read_to_string(exchange(profile_dir).join("status.json")).ok()?;
    let status: LobbyStatus = serde_json::from_str(&text).ok()?;
    (chrono::Utc::now().timestamp() - status.at <= STATUS_FRESH_SECS).then_some(status)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinResult {
    pub lobby: String,
    /// `joining`, `joined` or `failed`.
    pub state: String,
    /// The game's own explanation when it refused (full, already landed, other version...).
    pub message: String,
    pub at: i64,
}

/// Leaves a join request for the mod, which acts on it from the main menu after the game starts.
#[tauri::command(async)]
pub fn companion_request_join(app: AppHandle, state: State<'_, AppState>, profile_id: String, lobby_id: String) -> AppResult<()> {
    crate::profiles::require(&state.db, &profile_id)?;
    if lobby_id.is_empty() || lobby_id.len() > 20 || !lobby_id.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::Other("Invalid lobby id".into()));
    }
    let profile_dir = state.paths.profile(&profile_id);
    ensure_installed(&app, &profile_dir)?;
    let folder = exchange(&profile_dir);
    fs::create_dir_all(&folder)?;
    let _ = fs::remove_file(folder.join("join-result.json"));
    write_atomic(&folder.join("join.json"), serde_json::json!({ "lobby": lobby_id }).to_string().as_bytes())?;
    Ok(())
}

#[tauri::command(async)]
pub fn companion_join_result(state: State<'_, AppState>, profile_id: String) -> AppResult<Option<JoinResult>> {
    crate::profiles::require(&state.db, &profile_id)?;
    let path = exchange(&state.paths.profile(&profile_id)).join("join-result.json");
    Ok(fs::read_to_string(path).ok().and_then(|text| serde_json::from_str(&text).ok()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_a_fresh_status() {
        let dir = tempfile::tempdir().unwrap();
        let folder = exchange(dir.path());
        fs::create_dir_all(&folder).unwrap();
        let now = chrono::Utc::now().timestamp();
        let write = |at: i64| {
            fs::write(
                folder.join("status.json"),
                format!(r#"{{"lobby":"1097752410","host":true,"joinable":true,"inRound":false,"members":2,"max":4,"at":{at}}}"#),
            )
            .unwrap()
        };
        write(now);
        let status = lobby_status(dir.path()).unwrap();
        assert_eq!((status.id.as_str(), status.members, status.in_round), ("1097752410", 2, false));
        write(now - 120);
        assert_eq!(lobby_status(dir.path()), None);
    }
}
