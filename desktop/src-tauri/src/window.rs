use tauri::utils::config::WindowEffectsConfig;
use tauri::window::{Effect, EffectsBuilder};
use tauri::{App, Manager, State, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::error::{AppError, AppResult};
use crate::AppState;

const MICA_SETTING: &str = "window_mica";

/// How the window was created: see-through with Mica behind it, or opaque.
pub struct Vibrancy {
    pub supported: bool,
    pub active: bool,
}

/// Mica needs Windows 11 (build 22000).
#[cfg(windows)]
fn supports_mica() -> bool {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    let build = winreg::RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
        .and_then(|key| key.get_value::<String, _>("CurrentBuildNumber"));
    build.ok().and_then(|build| build.parse::<u32>().ok()).is_some_and(|build| build >= 22_000)
}

#[cfg(not(windows))]
fn supports_mica() -> bool {
    false
}

fn mica() -> WindowEffectsConfig {
    EffectsBuilder::new().effect(Effect::Mica).build()
}

/// Mica is opt-in: a transparent WebView2 stops applying CSS `backdrop-filter`, so with the desktop
/// showing through, the in-app glass loses its blur and refraction. Transparency can only be chosen
/// when the window is created, hence the restart.
pub fn create_main(app: &App) -> tauri::Result<()> {
    let supported = supports_mica();
    let wanted = app.state::<AppState>().db.setting(MICA_SETTING).ok().flatten().as_deref() == Some("1");
    let active = supported && wanted;
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("5Launcher")
        .inner_size(1200.0, 760.0)
        .min_inner_size(960.0, 600.0)
        // Our own glass title bar replaces the system one. The DWM shadow also gives Windows 11 its
        // rounded corners and keeps the native resize borders, snapping and Alt+F4.
        .decorations(false)
        .shadow(true)
        .theme(Some(Theme::Dark));
    if active {
        builder = builder.transparent(true).effects(mica());
    }
    builder.build()?;
    app.manage(Vibrancy { supported, active });
    Ok(())
}

fn main_window(app: &tauri::AppHandle) -> AppResult<WebviewWindow> {
    app.get_webview_window("main").ok_or_else(|| AppError::Other("main window is gone".into()))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VibrancyInfo {
    pub supported: bool,
    pub active: bool,
    /// What starts next time; differs from `active` until the launcher is restarted.
    pub enabled: bool,
}

#[tauri::command(async)]
pub fn window_vibrancy(state: State<'_, AppState>, vibrancy: State<'_, Vibrancy>) -> AppResult<VibrancyInfo> {
    let enabled = state.db.setting(MICA_SETTING)?.as_deref() == Some("1");
    Ok(VibrancyInfo { supported: vibrancy.supported, active: vibrancy.active, enabled })
}

#[tauri::command(async)]
pub fn set_window_mica(state: State<'_, AppState>, enabled: bool) -> AppResult<()> {
    state.db.set_setting(MICA_SETTING, if enabled { "1" } else { "0" })
}

/// `light` tints the title area and Mica for the white theme; `material` off is "reduce transparency".
#[tauri::command]
pub fn set_window_look(app: tauri::AppHandle, vibrancy: State<'_, Vibrancy>, light: bool, material: bool) -> AppResult<()> {
    let window = main_window(&app)?;
    window.set_theme(Some(if light { Theme::Light } else { Theme::Dark })).map_err(|err| AppError::Other(err.to_string()))?;
    if vibrancy.active {
        window.set_effects(material.then(mica)).map_err(|err| AppError::Other(err.to_string()))?;
    }
    Ok(())
}
