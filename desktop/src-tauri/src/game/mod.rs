pub mod doorstop;
pub mod steam;
pub mod vdf;
pub mod watch;

use std::path::PathBuf;
use std::process::Command;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::error::{AppError, AppResult};
use crate::AppState;

const GAME_DIR_KEY: &str = "game_dir";
pub const ACTIVE_PROFILE_KEY: &str = "active_profile";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInfo {
    pub game_dir: Option<String>,
    pub steam_dir: Option<String>,
    pub doorstop_installed: bool,
    pub active_profile: Option<String>,
}

/// A manually chosen folder wins over auto-detection; it is dropped once the game disappears from it.
fn game_dir(state: &AppState) -> AppResult<Option<PathBuf>> {
    if let Some(saved) = state.db.setting(GAME_DIR_KEY)?.map(PathBuf::from) {
        if steam::is_game_dir(&saved) {
            return Ok(Some(saved));
        }
    }
    Ok(steam::find_steam().and_then(|steam| steam::find_game(&steam)))
}

#[tauri::command(async)]
pub fn game_info(state: State<'_, AppState>) -> AppResult<GameInfo> {
    let game = game_dir(&state)?;
    Ok(GameInfo {
        doorstop_installed: game.as_deref().is_some_and(doorstop::is_installed),
        game_dir: game.map(|p| p.to_string_lossy().to_string()),
        steam_dir: steam::find_steam().map(|p| p.to_string_lossy().to_string()),
        active_profile: state.db.setting(ACTIVE_PROFILE_KEY)?,
    })
}

#[tauri::command(async)]
pub fn set_game_dir(state: State<'_, AppState>, path: String) -> AppResult<GameInfo> {
    if !steam::is_game_dir(&PathBuf::from(&path)) {
        return Err(AppError::GameNotFound);
    }
    state.db.set_setting(GAME_DIR_KEY, &path)?;
    game_info(state)
}

#[tauri::command(async)]
pub fn set_active_profile(state: State<'_, AppState>, id: String) -> AppResult<()> {
    crate::profiles::require(&state.db, &id)?;
    state.db.set_setting(ACTIVE_PROFILE_KEY, &id)
}

#[tauri::command(async)]
pub fn remove_doorstop(state: State<'_, AppState>) -> AppResult<()> {
    let game = game_dir(&state)?.ok_or(AppError::GameNotFound)?;
    doorstop::uninstall(&game)
}

/// `profile_id = None` starts the game without mods.
#[tauri::command(async)]
pub fn launch_game(app: AppHandle, state: State<'_, AppState>, profile_id: Option<String>) -> AppResult<()> {
    let steam_dir = steam::find_steam().ok_or(AppError::SteamNotFound)?;
    let game = game_dir(&state)?.ok_or(AppError::GameNotFound)?;

    let args = match &profile_id {
        Some(id) => {
            crate::profiles::require(&state.db, id)?;
            let profile_dir = state.paths.profile(id);
            let args = doorstop::modded_args(&profile_dir)?;
            doorstop::install(&game, &profile_dir)?;
            // Group profiles get the companion mod (lobby sharing, quick join); it updates with the launcher.
            let in_group = crate::profiles::meta::ProfileMeta::read(&profile_dir).is_ok_and(|meta| meta.group.is_some());
            if in_group {
                if let Err(err) = crate::companion::ensure_installed(&app, &profile_dir) {
                    tracing::warn!(%err, "could not install the companion mod");
                }
            }
            args
        }
        None => doorstop::vanilla_args(),
    };

    tracing::info!(profile = ?profile_id, "launching game");
    Command::new(steam::steam_executable(&steam_dir))
        .arg("-applaunch")
        .arg(steam::APP_ID)
        .args(&args)
        .spawn()
        .map_err(|err| AppError::Other(format!("Could not start Steam: {err}")))?;
    watch::follow(app, std::sync::Arc::clone(&state.game_watch), profile_id);
    Ok(())
}
