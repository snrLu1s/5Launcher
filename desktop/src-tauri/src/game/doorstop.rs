use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};

pub const PROXY_FILES: &[&str] = &["winhttp.dll", "doorstop_config.ini"];
const CONFIG_FILE: &str = "doorstop_config.ini";
const BACKUP_SUFFIX: &str = ".5launcher-backup";
const PRELOADERS: &[&str] =
    &["BepInEx.Unity.Mono.Preloader.dll", "BepInEx.Unity.IL2CPP.dll", "BepInEx.Preloader.dll", "BepInEx.IL2CPP.dll"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DoorstopVersion {
    V3,
    V4,
}

/// Same rule as r2modman: BepInExPack ships `.doorstop_version`, and anything that is not 4+ is treated as v3.
pub fn version(profile_dir: &Path) -> DoorstopVersion {
    let major = fs::read_to_string(profile_dir.join(".doorstop_version"))
        .ok()
        .and_then(|text| text.trim().split('.').next()?.parse::<u32>().ok())
        .unwrap_or(3);
    if major >= 4 {
        DoorstopVersion::V4
    } else {
        DoorstopVersion::V3
    }
}

pub fn preloader(profile_dir: &Path) -> AppResult<PathBuf> {
    let core = profile_dir.join("BepInEx").join("core");
    PRELOADERS.iter().map(|name| core.join(name)).find(|path| path.is_file()).ok_or(AppError::LoaderMissing)
}

pub fn modded_args(profile_dir: &Path) -> AppResult<Vec<String>> {
    let target = preloader(profile_dir)?.to_string_lossy().to_string();
    let target = if cfg!(windows) { target } else { format!("Z:{target}") };
    Ok(match version(profile_dir) {
        DoorstopVersion::V3 => vec!["--doorstop-enable".into(), "true".into(), "--doorstop-target".into(), target],
        DoorstopVersion::V4 => {
            vec!["--doorstop-enabled".into(), "true".into(), "--doorstop-target-assembly".into(), target]
        }
    })
}

/// Our config ships with Doorstop off, so this only matters if another manager left an enabled config behind.
pub fn vanilla_args() -> Vec<String> {
    vec!["--doorstop-enable".into(), "false".into(), "--doorstop-enabled".into(), "false".into()]
}

/// Starting the game from Steam directly must stay vanilla, so the config copied next to the game
/// has Doorstop switched off and only our launch arguments turn it on.
pub fn disabled_config(config: &str) -> String {
    config
        .lines()
        .map(|line| {
            let trimmed = line.trim_start();
            let Some((key, _)) = trimmed.split_once('=') else { return line.to_string() };
            let key = key.trim();
            if key.eq_ignore_ascii_case("enabled") {
                format!("{key} = false")
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn is_installed(game_dir: &Path) -> bool {
    PROXY_FILES.iter().all(|name| game_dir.join(name).is_file())
}

/// Adds the Doorstop proxy next to the game. Original game files are never touched; a proxy left by
/// another mod manager is kept as a backup and restored by `uninstall`.
pub fn install(game_dir: &Path, profile_dir: &Path) -> AppResult<()> {
    for name in PROXY_FILES {
        let source = profile_dir.join(name);
        if !source.is_file() {
            return Err(AppError::LoaderMissing);
        }
        let wanted = if *name == CONFIG_FILE {
            disabled_config(&fs::read_to_string(&source)?).into_bytes()
        } else {
            fs::read(&source)?
        };
        let dest = game_dir.join(name);
        if fs::read(&dest).is_ok_and(|current| current == wanted) {
            continue;
        }
        let backup = backup_path(&dest);
        if dest.exists() && !backup.exists() {
            fs::rename(&dest, &backup)?;
        }
        crate::fsutil::write_atomic(&dest, &wanted)?;
    }
    Ok(())
}

pub fn uninstall(game_dir: &Path) -> AppResult<()> {
    for name in PROXY_FILES {
        let dest = game_dir.join(name);
        let backup = backup_path(&dest);
        if dest.exists() {
            fs::remove_file(&dest)?;
        }
        if backup.exists() {
            fs::rename(&backup, &dest)?;
        }
    }
    Ok(())
}

fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(BACKUP_SUFFIX);
    PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disables_both_config_formats() {
        let v3 = "[UnityDoorstop]\nenabled=true\ntargetAssembly=BepInEx\\core\\BepInEx.Preloader.dll";
        assert_eq!(
            disabled_config(v3),
            "[UnityDoorstop]\nenabled = false\ntargetAssembly=BepInEx\\core\\BepInEx.Preloader.dll"
        );
        let v4 = "[General]\n# Enable Doorstop?\nenabled = true\ntarget_assembly = BepInEx\\core\\BepInEx.Preloader.dll\nredirect_output_log = false";
        let result = disabled_config(v4);
        assert!(result.contains("enabled = false"));
        assert!(result.contains("redirect_output_log = false"));
        assert!(result.contains("# Enable Doorstop?"));
    }

    #[test]
    fn detects_version_and_builds_arguments() {
        let dir = tempfile::tempdir().unwrap();
        assert!(matches!(modded_args(dir.path()), Err(AppError::LoaderMissing)));
        fs::create_dir_all(dir.path().join("BepInEx/core")).unwrap();
        fs::write(dir.path().join("BepInEx/core/BepInEx.Preloader.dll"), b"").unwrap();
        assert_eq!(version(dir.path()), DoorstopVersion::V3);
        assert_eq!(modded_args(dir.path()).unwrap()[0], "--doorstop-enable");

        fs::write(dir.path().join(".doorstop_version"), "4.3.0").unwrap();
        assert_eq!(version(dir.path()), DoorstopVersion::V4);
        let args = modded_args(dir.path()).unwrap();
        assert_eq!(args[2], "--doorstop-target-assembly");
        assert!(args[3].ends_with("BepInEx.Preloader.dll"));
    }

    #[test]
    fn install_backs_up_foreign_proxy_and_uninstall_restores_it() {
        let root = tempfile::tempdir().unwrap();
        let (game, profile) = (root.path().join("game"), root.path().join("profile"));
        fs::create_dir_all(&game).unwrap();
        fs::create_dir_all(&profile).unwrap();
        fs::write(game.join("Lethal Company.exe"), b"exe").unwrap();
        fs::write(game.join("winhttp.dll"), b"other manager").unwrap();
        fs::write(profile.join("winhttp.dll"), b"ours").unwrap();
        fs::write(profile.join("doorstop_config.ini"), "[General]\nenabled = true").unwrap();

        install(&game, &profile).unwrap();
        assert_eq!(fs::read(game.join("winhttp.dll")).unwrap(), b"ours");
        assert_eq!(fs::read_to_string(game.join("doorstop_config.ini")).unwrap(), "[General]\nenabled = false");
        install(&game, &profile).unwrap();

        uninstall(&game).unwrap();
        assert_eq!(fs::read(game.join("winhttp.dll")).unwrap(), b"other manager");
        assert!(!game.join("doorstop_config.ini").exists());
        assert_eq!(fs::read(game.join("Lethal Company.exe")).unwrap(), b"exe");
    }
}
