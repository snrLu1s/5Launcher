//! Time in game per profile and profile covers. Both stay on this computer; only the group totals
//! (time on a group's profile, and time in the same lobby as group members) go to the sync server.

use std::path::PathBuf;

use base64::Engine;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::json;
use tauri::State;

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::profiles::lock::Lock;
use crate::AppState;

const COVER_SIZE: u32 = 256;
const COVER_ICONS: usize = 4;
const AVATAR_SIZE: u32 = 128;

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playtime {
    pub seconds: i64,
    /// Seconds spent in the same lobby as members of the profile's group.
    pub together: i64,
    pub last_played: Option<i64>,
    /// The last session ended with errors in the log.
    pub crashed: bool,
}

pub fn playtime(db: &Db, profile_id: &str) -> Playtime {
    db.conn()
        .query_row(
            "SELECT seconds, together, last_played, crashed FROM playtime WHERE profile_id = ?1",
            [profile_id],
            |row| Ok(Playtime { seconds: row.get(0)?, together: row.get(1)?, last_played: row.get(2)?, crashed: row.get::<_, i64>(3)? != 0 }),
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or_default()
}

/// Called when the game closes. A new session clears the crash mark; the crash check sets it again.
pub fn record_session(db: &Db, profile_id: &str, seconds: i64, ended_at: i64) -> AppResult<()> {
    db.conn().execute(
        "INSERT INTO playtime (profile_id, seconds, last_played, crashed) VALUES (?1, ?2, ?3, 0)
         ON CONFLICT(profile_id) DO UPDATE SET seconds = seconds + excluded.seconds, last_played = excluded.last_played, crashed = 0",
        params![profile_id, seconds.max(0), ended_at],
    )?;
    Ok(())
}

#[tauri::command(async)]
pub fn add_together_time(state: State<'_, AppState>, profile_id: String, seconds: i64) -> AppResult<()> {
    state.db.conn().execute(
        "INSERT INTO playtime (profile_id, together) VALUES (?1, ?2)
         ON CONFLICT(profile_id) DO UPDATE SET together = together + excluded.together",
        params![profile_id, seconds.clamp(0, 600)],
    )?;
    Ok(())
}

#[tauri::command(async)]
pub fn set_profile_crashed(state: State<'_, AppState>, profile_id: String, crashed: bool) -> AppResult<()> {
    state.db.conn().execute(
        "INSERT INTO playtime (profile_id, crashed) VALUES (?1, ?2) ON CONFLICT(profile_id) DO UPDATE SET crashed = excluded.crashed",
        params![profile_id, crashed as i64],
    )?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cover {
    /// A picture the user chose, as a data URL.
    pub custom: Option<String>,
    /// Icons of the profile's biggest mods, for the automatic cover.
    pub icons: Vec<String>,
}

fn cover_file(state: &AppState, profile_id: &str) -> PathBuf {
    state.paths.root.join("covers").join(format!("{profile_id}.png"))
}

#[tauri::command(async)]
pub fn profile_cover(state: State<'_, AppState>, profile_id: String) -> AppResult<Cover> {
    let custom = std::fs::read(cover_file(&state, &profile_id))
        .ok()
        .map(|bytes| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)));
    let lock = Lock::read(&state.paths.profile(&profile_id)).unwrap_or_default();
    let ids: Vec<String> = lock.mods.iter().filter(|m| m.enabled).map(|m| m.id.to_lowercase()).collect();
    let icons = if ids.is_empty() { Vec::new() } else { biggest_icons(&state.db, &ids)? };
    Ok(Cover { custom, icons })
}

/// The most downloaded mods of the profile, leaving out libraries, which every profile shares.
fn biggest_icons(db: &Db, ids: &[String]) -> AppResult<Vec<String>> {
    let conn = db.conn();
    let mut statement = conn.prepare(
        "SELECT icon FROM packages
         WHERE lower(full_name) IN (SELECT value FROM json_each(?1))
           AND icon != '' AND categories NOT LIKE '%Libraries%' AND full_name NOT LIKE 'BepInEx-%'
         ORDER BY downloads DESC LIMIT ?2",
    )?;
    let icons = statement
        .query_map(params![serde_json::to_string(ids)?, COVER_ICONS as i64], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(icons)
}

/// Saves a picture as the profile's cover, cut to a centred square; `None` goes back to the automatic one.
#[tauri::command(async)]
pub fn set_profile_cover(state: State<'_, AppState>, profile_id: String, path: Option<String>) -> AppResult<()> {
    crate::profiles::require(&state.db, &profile_id)?;
    let target = cover_file(&state, &profile_id);
    let Some(path) = path else {
        let _ = std::fs::remove_file(&target);
        return Ok(());
    };
    let cover = square(&path, COVER_SIZE)?;
    std::fs::create_dir_all(target.parent().unwrap())?;
    cover.save_with_format(&target, image::ImageFormat::Png).map_err(|err| AppError::Other(err.to_string()))?;
    Ok(())
}

fn square(path: &str, size: u32) -> AppResult<image::DynamicImage> {
    let image = image::open(path).map_err(|err| AppError::Other(format!("Cannot read the picture: {err}")))?;
    let side = image.width().min(image.height());
    let square = image.crop_imm((image.width() - side) / 2, (image.height() - side) / 2, side, side);
    Ok(square.resize_exact(size, size, image::imageops::FilterType::Lanczos3))
}

/// A picture as a small square PNG data URL, ready to send as the account's avatar.
#[tauri::command(async)]
pub fn prepare_avatar(path: String) -> AppResult<String> {
    let mut bytes = std::io::Cursor::new(Vec::new());
    square(&path, AVATAR_SIZE)?.write_to(&mut bytes, image::ImageFormat::Png).map_err(|err| AppError::Other(err.to_string()))?;
    Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes.into_inner())))
}

/// Adds one session's time to the group totals on the server.
#[tauri::command]
pub async fn sync_add_playtime(state: State<'_, AppState>, group_id: String, seconds: i64, together: i64) -> AppResult<()> {
    let body = json!({ "seconds": seconds.max(0), "together": together.max(0) });
    crate::sync::client(&state, true)?.call(reqwest::Method::POST, &format!("/v1/groups/{group_id}/playtime"), &body).await
}

#[tauri::command]
pub async fn sync_playtime(state: State<'_, AppState>, group_id: String) -> AppResult<Vec<serde_json::Value>> {
    Ok(crate::sync::client(&state, true)?.get(&format!("/v1/groups/{group_id}/playtime")).await?.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sessions_add_up_and_clear_the_crash_mark() {
        let db = Db::in_memory().unwrap();
        record_session(&db, "p1", 600, 100).unwrap();
        db.conn().execute("UPDATE playtime SET crashed = 1", []).unwrap();
        record_session(&db, "p1", 300, 200).unwrap();
        let time = playtime(&db, "p1");
        assert_eq!((time.seconds, time.last_played, time.crashed), (900, Some(200), false));
        assert_eq!(playtime(&db, "nope").seconds, 0);
    }
}
