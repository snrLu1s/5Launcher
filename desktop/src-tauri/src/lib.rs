mod cache;
mod companion;
mod crash;
mod db;
mod db_repair;
mod discord;
mod error;
mod fsutil;
mod game;
mod install;
mod jobs;
mod links;
mod logs;
mod paths;
mod profiles;
mod stats;
mod sync;
mod thunderstore;
mod window;

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use tauri::Manager;

use db::Db;
use error::{AppError, AppResult};
use jobs::Jobs;
use paths::AppPaths;

pub struct AppState {
    pub paths: AppPaths,
    pub db: Db,
    pub http: reqwest::Client,
    pub jobs: Arc<Jobs>,
    pub busy: Arc<BusyProfiles>,
    pub listing_refresh: tokio::sync::Mutex<()>,
    pub cache_gate: Arc<cache::CacheGate>,
    pub game_watch: Arc<game::watch::GameWatch>,
}

/// Two operations on the same profile at once would race on its files and lock.
#[derive(Default)]
pub struct BusyProfiles(Mutex<HashSet<String>>);

pub struct BusyGuard {
    owner: Arc<BusyProfiles>,
    id: String,
}

impl BusyProfiles {
    pub fn claim(self: &Arc<Self>, id: &str) -> AppResult<BusyGuard> {
        if !self.0.lock().unwrap().insert(id.to_string()) {
            return Err(AppError::ProfileBusy);
        }
        Ok(BusyGuard { owner: Arc::clone(self), id: id.to_string() })
    }
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.owner.0.lock().unwrap().remove(&self.id);
    }
}

/// What happened to launcher.db at start-up if it had to be repaired; shown once.
#[tauri::command]
fn db_notice(state: tauri::State<'_, AppState>) -> Option<db::RepairNotice> {
    state.db.notice.lock().unwrap().take()
}

fn build_state(app: &tauri::App) -> Result<AppState, Box<dyn std::error::Error>> {
    let paths = AppPaths::new(app.path().app_data_dir()?)?;
    let db = Db::open(&paths.db_files())?;
    let http = reqwest::Client::builder()
        .user_agent(concat!("5Launcher/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(std::time::Duration::from_secs(15))
        .build()?;
    recover_interrupted_installs(&paths);
    Ok(AppState { paths, db, http, jobs: Arc::default(), busy: Arc::default(), listing_refresh: Default::default(), cache_gate: Arc::default(), game_watch: Arc::default() })
}

fn recover_interrupted_installs(paths: &AppPaths) {
    let _ = std::fs::remove_dir_all(paths.temp());
    let _ = std::fs::create_dir_all(paths.temp());
    let Ok(entries) = std::fs::read_dir(paths.profiles()) else { return };
    for entry in entries.flatten() {
        match install::apply::recover(paths, &entry.path()) {
            Ok(true) => tracing::warn!(profile = ?entry.file_name(), "finished an interrupted install"),
            Ok(false) => {}
            Err(err) => tracing::error!(profile = ?entry.file_name(), %err, "could not recover profile"),
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be registered first: a second launch (e.g. a 5launcher:// link) hands its URL to this instance.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            links::forward(app, &argv);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let log_dir = app.path().app_data_dir()?.join("logs");
            std::fs::create_dir_all(&log_dir)?;
            logs::init(&log_dir);
            let state = build_state(app)?;
            app.manage(Arc::clone(&state.game_watch));
            app.manage(state);
            app.manage(discord::Discord::default());
            window::create_main(app)?;
            app.manage(links::LaunchLink(std::sync::Mutex::new(links::find(std::env::args()))));
            // Installers register the scheme; this covers dev builds and portable copies.
            #[cfg(any(windows, target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(err) = app.deep_link().register_all() {
                    tracing::warn!(%err, "could not register the 5launcher:// scheme");
                }
            }
            tracing::info!(version = env!("CARGO_PKG_VERSION"), "started");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            links::take_launch_link,
            db_notice,
            companion::companion_request_join,
            companion::companion_join_result,
            window::window_vibrancy,
            window::set_window_look,
            window::set_window_mica,
            game::game_info,
            game::watch::game_state,
            stats::add_together_time,
            stats::set_profile_crashed,
            stats::profile_cover,
            stats::set_profile_cover,
            stats::sync_add_playtime,
            stats::sync_playtime,
            crash::analyze_crash,
            cache::cache_usage,
            cache::clean_cache,
            discord::discord_set,
            game::set_game_dir,
            game::set_active_profile,
            game::launch_game,
            game::remove_doorstop,
            profiles::list_profiles,
            profiles::create_profile,
            profiles::rename_profile,
            profiles::clone_profile,
            profiles::delete_profile,
            profiles::profile_mods,
            profiles::profile_lock,
            profiles::mod_paths,
            profiles::preview_import_code,
            profiles::preview_import_file,
            profiles::import_profile,
            profiles::export_profile_file,
            profiles::set_mod_side,
            profiles::list_snapshots,
            profiles::delete_snapshot,
            profiles::restore_snapshot,
            profiles::list_configs,
            profiles::read_config,
            profiles::save_config,
            profiles::mod_config_paths,
            install::profile_report,
            sync::sync_account,
            sync::sync_register,
            sync::sync_auth_providers,
            sync::sync_update_profile,
            stats::prepare_avatar,
            sync::sync_auth_start,
            sync::sync_auth_poll,
            sync::sync_rename,
            sync::sync_link_code,
            sync::sync_claim_link,
            sync::sync_sign_out,
            sync::sync_create_group,
            sync::sync_join_group,
            sync::sync_group,
            sync::sync_rotate_invite,
            sync::sync_set_role,
            sync::sync_remove_member,
            sync::sync_bind_profile,
            sync::sync_status,
            sync::sync_pull,
            sync::sync_publish_preview,
            sync::sync_publish,
            sync::sync_history,
            sync::sync_events,
            sync::sync_heartbeat,
            sync::sync_presence,
            sync::sync_proposals,
            sync::sync_propose,
            sync::sync_vote,
            sync::sync_resolve,
            sync::config_marks,
            sync::set_config_local,
            thunderstore::listing_status,
            thunderstore::refresh_listing,
            thunderstore::search_packages,
            thunderstore::package_categories,
            thunderstore::package_details,
            thunderstore::package_document,
            thunderstore::export_profile_code,
            install::preview_install,
            install::install_mods,
            install::uninstall_mod,
            install::set_mod_enabled,
            install::set_all_mods_enabled,
            install::remove_disabled_mods,
            install::cancel_job,
            logs::launcher_log_dir,
        ])
        .run(tauri::generate_context!())
        .expect("error while running 5Launcher");
}
