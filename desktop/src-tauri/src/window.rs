use tauri::utils::config::WindowEffectsConfig;
use tauri::window::{Effect, EffectsBuilder};
use tauri::{App, Manager, State, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::error::{AppError, AppResult};

/// Whether the window was created see-through with the system material behind it.
pub struct Vibrancy(pub bool);

/// Mica needs Windows 11 (build 22000). On Windows 10 a transparent window would show the desktop
/// unblurred, so there the window stays opaque and the page paints its own background.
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

pub fn create_main(app: &App) -> tauri::Result<()> {
    let vibrancy = supports_mica();
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("5Launcher")
        .inner_size(1200.0, 760.0)
        .min_inner_size(960.0, 600.0)
        .theme(Some(Theme::Dark));
    if vibrancy {
        builder = builder.transparent(true).effects(mica());
    }
    builder.build()?;
    app.manage(Vibrancy(vibrancy));
    Ok(())
}

fn main_window(app: &tauri::AppHandle) -> AppResult<WebviewWindow> {
    app.get_webview_window("main").ok_or_else(|| AppError::Other("main window is gone".into()))
}

#[tauri::command]
pub fn window_vibrancy(vibrancy: State<'_, Vibrancy>) -> bool {
    vibrancy.0
}

/// `light` tints Mica and the title bar for the white theme; `material` off is "reduce transparency".
#[tauri::command]
pub fn set_window_look(app: tauri::AppHandle, vibrancy: State<'_, Vibrancy>, light: bool, material: bool) -> AppResult<()> {
    let window = main_window(&app)?;
    window.set_theme(Some(if light { Theme::Light } else { Theme::Dark })).map_err(|err| AppError::Other(err.to_string()))?;
    if vibrancy.0 {
        let effects = material.then(mica);
        window.set_effects(effects).map_err(|err| AppError::Other(err.to_string()))?;
    }
    Ok(())
}
