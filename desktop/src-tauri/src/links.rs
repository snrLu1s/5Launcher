use std::sync::Mutex;

use tauri::{AppHandle, Emitter, State};

pub const EVENT: &str = "launcher://link";
const SCHEME: &str = "5launcher://";

/// A scheme may not start with a digit (RFC 3986), so the deep-link plugin's URL parser drops
/// `5launcher://` links. Windows still passes them as an argument, so they are picked out by hand.
pub fn find<S: AsRef<str>>(args: impl IntoIterator<Item = S>) -> Option<String> {
    args.into_iter().skip(1).map(|arg| arg.as_ref().trim().to_string()).find(|arg| {
        arg.get(..SCHEME.len()).is_some_and(|prefix| prefix.eq_ignore_ascii_case(SCHEME))
    })
}

/// The link the app was started with, until the UI is ready to take it.
#[derive(Default)]
pub struct LaunchLink(pub Mutex<Option<String>>);

pub fn forward(app: &AppHandle, args: &[String]) {
    if let Some(link) = find(args) {
        let _ = app.emit(EVENT, link);
    }
}

#[tauri::command]
pub fn take_launch_link(link: State<'_, LaunchLink>) -> Option<String> {
    link.0.lock().unwrap().take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_link_out_of_the_arguments() {
        assert_eq!(find(["app.exe", "5launcher://join/ABCD2345"]), Some("5launcher://join/ABCD2345".into()));
        assert_eq!(find(["app.exe", "5LAUNCHER://join/x/"]), Some("5LAUNCHER://join/x/".into()));
        assert_eq!(find(["app.exe", "--flag"]), None);
        assert_eq!(find(["5launcher://join/self"]), None);
    }
}
