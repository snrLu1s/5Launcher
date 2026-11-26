use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::Duration;

use discord_rich_presence::activity::{Activity, Assets, Button, Timestamps};
use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use serde::Deserialize;
use tauri::State;

const CLIENT_ID: &str = "1575548471828549755";
const ICON_URL: &str = "https://raw.githubusercontent.com/snrLu1s/5Launcher/main/assets/icon.png";
const DOWNLOAD_URL: &str = "https://github.com/snrLu1s/5Launcher/releases/latest";
/// Discord may be started after the launcher, or restarted; until then the presence waits.
const RETRY: Duration = Duration::from_secs(15);

/// Texts come from the UI so they follow the chosen language.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Presence {
    pub details: String,
    pub state: Option<String>,
    /// Unix seconds; Discord shows "elapsed" from it.
    pub started_at: Option<i64>,
    pub button: Option<String>,
}

#[derive(Default)]
pub struct Discord(Mutex<Option<Sender<Option<Presence>>>>);

fn activity(presence: &Presence) -> Activity<'_> {
    let mut activity = Activity::new()
        .details(presence.details.as_str())
        .assets(Assets::new().large_image(ICON_URL).large_text("5Launcher"));
    if let Some(state) = &presence.state {
        activity = activity.state(state.as_str());
    }
    if let Some(started_at) = presence.started_at {
        activity = activity.timestamps(Timestamps::new().start(started_at * 1000));
    }
    if let Some(label) = &presence.button {
        activity = activity.buttons(vec![Button::new(label.as_str(), DOWNLOAD_URL)]);
    }
    activity
}

fn show(client: &mut Option<DiscordIpcClient>, wanted: &Option<Presence>) -> bool {
    if client.is_none() {
        let mut fresh = DiscordIpcClient::new(CLIENT_ID);
        if fresh.connect().is_err() {
            return false;
        }
        tracing::info!("connected to Discord");
        *client = Some(fresh);
    }
    let connected = client.as_mut().expect("connected above");
    let result = match wanted {
        Some(presence) => connected.set_activity(activity(presence)),
        None => connected.clear_activity(),
    };
    if let Err(err) = result {
        tracing::warn!(%err, "Discord presence failed, reconnecting");
        let _ = connected.close();
        *client = None;
        return false;
    }
    // Discord answers every command; a rejected activity only shows up here.
    if let Ok((_, reply)) = connected.recv() {
        if reply["evt"] == "ERROR" {
            tracing::warn!(reply = %reply["data"], "Discord rejected the presence");
        }
    }
    true
}

/// One thread owns the IPC pipe; the UI only says what should be shown.
fn worker() -> Sender<Option<Presence>> {
    let (sender, receiver) = channel::<Option<Presence>>();
    std::thread::spawn(move || {
        let mut client: Option<DiscordIpcClient> = None;
        let mut wanted: Option<Presence> = None;
        let mut pending = false;
        loop {
            match receiver.recv_timeout(RETRY) {
                Ok(next) => {
                    wanted = next;
                    pending = true;
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            if pending {
                pending = !show(&mut client, &wanted);
            }
        }
        if let Some(mut client) = client {
            let _ = client.close();
        }
    });
    sender
}

#[tauri::command]
pub fn discord_set(discord: State<'_, Discord>, presence: Option<Presence>) {
    let mut sender = discord.0.lock().unwrap();
    let sender = sender.get_or_insert_with(worker);
    let _ = sender.send(presence);
}
