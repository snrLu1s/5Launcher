use std::ffi::OsStr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::{AppHandle, Emitter, Manager};

pub const EVENT: &str = "game://state";
const PROCESS: &str = "Lethal Company.exe";
/// Steam may update the game or show a dialog first; after this long the launch is considered abandoned.
const START_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRun {
    pub profile_id: Option<String>,
    pub running: bool,
    /// Unix seconds when the process showed up.
    pub started_at: Option<i64>,
    /// Set on the last event of a run; with `started_at` empty the game never came up.
    pub exited: bool,
}

#[derive(Default)]
pub struct GameWatch(pub Mutex<Option<GameRun>>);

fn is_running(system: &mut System) -> bool {
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    system.processes_by_exact_name(OsStr::new(PROCESS)).next().is_some()
}

fn publish(app: &AppHandle, watch: &GameWatch, run: Option<GameRun>, event: GameRun) {
    *watch.0.lock().unwrap() = run;
    let _ = app.emit(EVENT, event);
}

/// Follows one launch: waits for the game process, then for it to go away. A second launch
/// while one is being followed is not tracked again.
pub fn follow(app: AppHandle, watch: Arc<GameWatch>, profile_id: Option<String>) {
    {
        let mut current = watch.0.lock().unwrap();
        if current.is_some() {
            return;
        }
        let run = GameRun { profile_id: profile_id.clone(), running: false, started_at: None, exited: false };
        let _ = app.emit(EVENT, run.clone());
        *current = Some(run);
    }
    tauri::async_runtime::spawn(async move {
        let Ok(mut system) = System::new() else {
            *watch.0.lock().unwrap() = None;
            return;
        };
        let waiting_since = std::time::Instant::now();
        while !is_running(&mut system) {
            if waiting_since.elapsed() > START_TIMEOUT {
                tracing::info!("game did not start");
                let run = GameRun { profile_id, running: false, started_at: None, exited: true };
                publish(&app, &watch, None, run);
                return;
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }

        let started_at = Some(chrono::Utc::now().timestamp());
        let run = GameRun { profile_id: profile_id.clone(), running: true, started_at, exited: false };
        tracing::info!(profile = ?profile_id, "game is running");
        publish(&app, &watch, Some(run.clone()), run);

        while is_running(&mut system) {
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
        tracing::info!(profile = ?profile_id, "game exited");
        if let (Some(id), Some(start)) = (&profile_id, started_at) {
            let ended = chrono::Utc::now().timestamp();
            if let Err(err) = crate::stats::record_session(&app.state::<crate::AppState>().db, id, ended - start, ended) {
                tracing::warn!(%err, "could not record the play time");
            }
        }
        publish(&app, &watch, None, GameRun { profile_id, running: false, started_at, exited: true });
    });
}

#[tauri::command]
pub fn game_state(watch: tauri::State<'_, Arc<GameWatch>>) -> Option<GameRun> {
    watch.0.lock().unwrap().clone()
}
