pub mod analyze;

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Serialize;
use tauri::State;

use crate::error::AppResult;
use crate::profiles::lock::Lock;
use crate::AppState;
use analyze::{Finding, ModIndex};

/// Logs are read from the end: a session that spammed errors for an hour can reach hundreds of MB.
const MAX_LOG_BYTES: u64 = 16 * 1024 * 1024;
/// Unity's Player.log is shared by every profile and vanilla runs; it only counts if it was
/// written by the same session as the profile's BepInEx log.
const SAME_SESSION_SECS: u64 = 10 * 60;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReport {
    pub log_path: String,
    pub player_log_path: Option<String>,
    pub exists: bool,
    /// Unix seconds of the last write to the log, i.e. roughly when the session ended.
    pub written_at: Option<i64>,
    pub plugins_loaded: usize,
    pub findings: Vec<Finding>,
}

fn player_log() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE")?;
    let path = Path::new(&home).join("AppData/LocalLow/ZeekerssRBLX/Lethal Company/Player.log");
    path.is_file().then_some(path)
}

fn modified(path: &Path) -> Option<SystemTime> {
    path.metadata().and_then(|meta| meta.modified()).ok()
}

fn read_tail(path: &Path) -> AppResult<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    let size = file.metadata()?.len();
    if size > MAX_LOG_BYTES {
        file.seek(SeekFrom::Start(size - MAX_LOG_BYTES))?;
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Every name a log may use for an installed mod: its Thunderstore name and its DLL names.
fn mod_index(profile_dir: &Path) -> AppResult<ModIndex> {
    let mut index = ModIndex::default();
    for locked in Lock::read(profile_dir)?.mods {
        let name = locked.id.split_once('-').map_or(locked.id.as_str(), |(_, name)| name);
        index.add(name, &locked.id);
        for folder in ["plugins", "patchers"] {
            let dir = profile_dir.join("BepInEx").join(folder).join(&locked.id);
            for file in crate::fsutil::files_recursive(&dir).unwrap_or_default() {
                let is_dll = file.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("dll") || ext.eq_ignore_ascii_case("old"));
                if let Some(stem) = file.file_name().and_then(|n| n.to_str()).filter(|_| is_dll) {
                    index.add(stem.trim_end_matches(".old").trim_end_matches(".dll"), &locked.id);
                }
            }
        }
    }
    Ok(index)
}

pub fn report(profile_dir: &Path) -> AppResult<CrashReport> {
    let log_path = profile_dir.join("BepInEx").join("LogOutput.log");
    let mut report = CrashReport {
        log_path: log_path.to_string_lossy().into_owned(),
        player_log_path: None,
        exists: log_path.is_file(),
        written_at: None,
        plugins_loaded: 0,
        findings: Vec::new(),
    };
    if !report.exists {
        return Ok(report);
    }

    let log = read_tail(&log_path)?;
    let written = modified(&log_path);
    report.written_at = written.and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64);
    report.plugins_loaded = log.lines().filter(|line| line.contains(":   BepInEx] Loading [")).count();
    report.findings = analyze::analyze_bepinex(&log, &mod_index(profile_dir)?);

    if let (Some(player), Some(written)) = (player_log(), written) {
        let same_session = modified(&player).is_some_and(|time| {
            let gap = time.duration_since(written).or_else(|_| written.duration_since(time)).unwrap_or_default();
            gap.as_secs() <= SAME_SESSION_SECS
        });
        if same_session {
            let mut crashes = analyze::analyze_player_log(&read_tail(&player)?);
            report.findings.splice(0..0, crashes.drain(..));
            report.player_log_path = Some(player.to_string_lossy().into_owned());
        }
    }
    Ok(report)
}

#[tauri::command(async)]
pub fn analyze_crash(state: State<'_, AppState>, profile_id: String) -> AppResult<CrashReport> {
    crate::profiles::require(&state.db, &profile_id)?;
    report(&state.paths.profile(&profile_id))
}
