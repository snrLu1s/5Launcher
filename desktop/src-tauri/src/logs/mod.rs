use std::path::Path;

use tauri::State;
use tracing_subscriber::EnvFilter;

use crate::AppState;

/// Writes synchronously: a buffered writer loses exactly the lines that explain a hang or a crash.
pub fn init(log_dir: &Path) {
    let appender = tracing_appender::rolling::Builder::new()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix("launcher")
        .filename_suffix("log")
        .max_log_files(7)
        .build(log_dir)
        .expect("log directory is writable");
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .with_writer(appender)
        .with_ansi(false)
        .init();
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        tracing::error!("panic: {info}");
        default_hook(info);
    }));
}

#[tauri::command(async)]
pub fn launcher_log_dir(state: State<'_, AppState>) -> String {
    state.paths.logs().to_string_lossy().to_string()
}
