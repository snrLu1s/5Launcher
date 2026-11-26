use std::path::{Path, PathBuf};

use super::vdf;

pub const APP_ID: &str = "1966720";
pub const GAME_FOLDER: &str = "Lethal Company";
pub const GAME_EXE: &str = "Lethal Company.exe";

pub fn find_steam() -> Option<PathBuf> {
    candidates().into_iter().find(|dir| dir.join("steamapps").is_dir())
}

#[cfg(windows)]
fn candidates() -> Vec<PathBuf> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    let mut found = Vec::new();
    if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Valve\\Steam") {
        if let Ok(path) = key.get_value::<String, _>("SteamPath") {
            found.push(PathBuf::from(path.replace('/', "\\")));
        }
    }
    if let Ok(key) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey("SOFTWARE\\WOW6432Node\\Valve\\Steam") {
        if let Ok(path) = key.get_value::<String, _>("InstallPath") {
            found.push(PathBuf::from(path));
        }
    }
    found.push(PathBuf::from("C:\\Program Files (x86)\\Steam"));
    found
}

#[cfg(not(windows))]
fn candidates() -> Vec<PathBuf> {
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else { return Vec::new() };
    vec![
        home.join(".steam/steam"),
        home.join(".local/share/Steam"),
        home.join(".var/app/com.valvesoftware.Steam/.local/share/Steam"),
    ]
}

pub fn steam_executable(steam_dir: &Path) -> PathBuf {
    if cfg!(windows) {
        steam_dir.join("steam.exe")
    } else {
        steam_dir.join("steam.sh")
    }
}

pub fn library_folders(steam_dir: &Path) -> Vec<PathBuf> {
    let file = steam_dir.join("steamapps").join("libraryfolders.vdf");
    let mut libraries = vec![steam_dir.to_path_buf()];
    let Ok(text) = std::fs::read_to_string(file) else { return libraries };
    let root = vdf::parse(&text);
    let Some(folders) = root.get("libraryfolders") else { return libraries };
    for (_, folder) in folders.entries() {
        if let Some(path) = folder.get("path").and_then(|p| p.text()) {
            let path = PathBuf::from(path);
            if !libraries.contains(&path) {
                libraries.push(path);
            }
        }
    }
    libraries
}

pub fn find_game(steam_dir: &Path) -> Option<PathBuf> {
    library_folders(steam_dir).into_iter().find_map(|library| game_in_library(&library))
}

fn game_in_library(library: &Path) -> Option<PathBuf> {
    let steamapps = library.join("steamapps");
    let install_dir = std::fs::read_to_string(steamapps.join(format!("appmanifest_{APP_ID}.acf")))
        .ok()
        .and_then(|text| vdf::parse(&text).get("AppState")?.get("installdir")?.text().map(str::to_string))
        .unwrap_or_else(|| GAME_FOLDER.to_string());
    let dir = steamapps.join("common").join(install_dir);
    is_game_dir(&dir).then_some(dir)
}

pub fn is_game_dir(dir: &Path) -> bool {
    dir.join(GAME_EXE).is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_game_through_secondary_library() {
        let root = tempfile::tempdir().unwrap();
        let steam = root.path().join("Steam");
        let library = root.path().join("Library");
        std::fs::create_dir_all(steam.join("steamapps")).unwrap();
        let vdf = format!(
            "\"libraryfolders\" {{ \"0\" {{ \"path\" \"{}\" }} \"1\" {{ \"path\" \"{}\" }} }}",
            steam.display().to_string().replace('\\', "\\\\"),
            library.display().to_string().replace('\\', "\\\\"),
        );
        std::fs::write(steam.join("steamapps/libraryfolders.vdf"), vdf).unwrap();
        let game = library.join("steamapps/common/LC Custom");
        std::fs::create_dir_all(&game).unwrap();
        std::fs::write(game.join(GAME_EXE), b"").unwrap();
        std::fs::write(
            library.join(format!("steamapps/appmanifest_{APP_ID}.acf")),
            "\"AppState\" { \"installdir\" \"LC Custom\" }",
        )
        .unwrap();

        assert_eq!(find_game(&steam), Some(game));
    }
}
