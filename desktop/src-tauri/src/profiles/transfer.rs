use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::Serialize;
use yaml_rust2::{Yaml, YamlLoader};

use crate::error::{AppError, AppResult};
use crate::fsutil::write_atomic;
use crate::install::extract::safe_entry_path;
use crate::thunderstore::profile_code::CODE_PREFIX;

const GET_URL: &str = "https://thunderstore.io/api/experimental/legacyprofile/get";
const MANIFEST: &str = "export.r2x";
const MAX_IMPORT_BYTES: u64 = 64 * 1024 * 1024;
/// r2modman exports configs plus loose text files; anything that could run code is never unpacked.
const IMPORTABLE_EXTENSIONS: &[&str] = &["cfg", "txt", "json", "yml", "yaml", "ini", "xml", "toml", "csv"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedMod {
    pub id: String,
    pub version: String,
    pub enabled: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct ProfileExport {
    pub name: String,
    pub mods: Vec<ExportedMod>,
}

/// Reads `export.r2x`. r2modman writes versions as `{major, minor, patch}`; plain strings are accepted too.
pub fn parse_r2x(text: &str) -> AppResult<ProfileExport> {
    let invalid = |why: &str| AppError::Other(format!("export.r2x is not valid: {why}"));
    let docs = YamlLoader::load_from_str(text).map_err(|err| invalid(&err.to_string()))?;
    let root = docs.first().ok_or_else(|| invalid("empty file"))?;
    let name = root["profileName"].as_str().ok_or_else(|| invalid("missing profileName"))?.to_string();
    let entries = root["mods"].as_vec().ok_or_else(|| invalid("missing mods"))?;

    let mut mods = Vec::new();
    for entry in entries {
        let id = entry["name"].as_str().ok_or_else(|| invalid("mod without a name"))?.to_string();
        let version = match &entry["version"] {
            Yaml::String(text) => text.clone(),
            Yaml::Hash(_) => {
                let part = |key: &str| entry["version"][key].as_i64().unwrap_or(0);
                format!("{}.{}.{}", part("major"), part("minor"), part("patch"))
            }
            _ => return Err(invalid(&format!("{id} has no version"))),
        };
        let enabled = entry["enabled"].as_bool().unwrap_or(true);
        mods.push(ExportedMod { id, version, enabled });
    }
    Ok(ProfileExport { name, mods })
}

/// Thunderstore returns the `#r2modman` text that `upload` sent; it decodes back to the `.r2z` zip.
pub fn decode_code_payload(text: &str) -> AppResult<Vec<u8>> {
    let payload = text
        .trim_start_matches('\u{feff}')
        .strip_prefix(CODE_PREFIX.trim_end())
        .ok_or_else(|| AppError::Other("This code does not contain an r2modman profile.".into()))?;
    let cleaned: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
    base64::engine::general_purpose::STANDARD
        .decode(cleaned)
        .map_err(|_| AppError::Other("The profile data from this code is damaged.".into()))
}

pub fn is_valid_code(code: &str) -> bool {
    let groups: Vec<&str> = code.split('-').collect();
    groups.iter().map(|g| g.len()).eq([8, 4, 4, 4, 12]) && groups.iter().all(|g| g.chars().all(|c| c.is_ascii_hexdigit()))
}

pub async fn download_code(http: &reqwest::Client, code: &str) -> AppResult<Vec<u8>> {
    let code = code.trim();
    if !is_valid_code(code) {
        return Err(AppError::Other("A profile code looks like 0193f2c1-5b2a-7c3d-9e8f-0123456789ab.".into()));
    }
    let response = http.get(format!("{GET_URL}/{code}/")).send().await?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(AppError::Other("No profile with this code. Codes expire after a while.".into()));
    }
    decode_code_payload(&response.error_for_status()?.text().await?)
}

pub fn read_export(zip_path: &Path) -> AppResult<(ProfileExport, usize)> {
    if fs::metadata(zip_path)?.len() > MAX_IMPORT_BYTES {
        return Err(AppError::Other("This profile file is too large to import.".into()));
    }
    let mut archive = zip::ZipArchive::new(fs::File::open(zip_path)?)?;
    let mut text = String::new();
    archive
        .by_name(MANIFEST)
        .map_err(|_| AppError::Other("This file is not an r2modman profile (no export.r2x inside).".into()))?
        .read_to_string(&mut text)?;
    let export = parse_r2x(&text)?;
    let mut config_files = 0;
    for index in 0..archive.len() {
        let name = archive.by_index(index)?.name().to_string();
        if importable_destination(&name)?.is_some() {
            config_files += 1;
        }
    }
    Ok((export, config_files))
}

/// Same routing as r2modman: `config/...` goes under `BepInEx/`, other files keep their path from the profile root.
fn importable_destination(entry_name: &str) -> AppResult<Option<PathBuf>> {
    let Some(relative) = safe_entry_path(entry_name)? else { return Ok(None) };
    if relative.as_os_str().eq_ignore_ascii_case(MANIFEST) || relative.as_os_str().eq_ignore_ascii_case("mods.yml") {
        return Ok(None);
    }
    let allowed = relative
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| IMPORTABLE_EXTENSIONS.iter().any(|allowed| allowed.eq_ignore_ascii_case(ext)));
    if !allowed {
        return Ok(None);
    }
    let first = relative.components().next().map(|c| c.as_os_str().to_string_lossy().to_lowercase());
    Ok(Some(if first.as_deref() == Some("config") { Path::new("BepInEx").join(relative) } else { relative }))
}

/// Runs after the mods are installed, so imported configs win over the defaults mods ship with.
pub fn apply_configs(zip_path: &Path, profile_dir: &Path) -> AppResult<usize> {
    let mut archive = zip::ZipArchive::new(fs::File::open(zip_path)?)?;
    let mut written = 0;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        if entry.is_dir() {
            continue;
        }
        let Some(dest) = importable_destination(entry.name())? else { continue };
        let mut contents = Vec::new();
        entry.by_ref().take(MAX_IMPORT_BYTES).read_to_end(&mut contents)?;
        write_atomic(&profile_dir.join(dest), &contents)?;
        written += 1;
    }
    Ok(written)
}

/// "Name", "Name (2)", "Name (3)"... — never silently reuse a taken name.
pub fn unique_name(wanted: &str, taken: &[String]) -> String {
    let taken: HashSet<String> = taken.iter().map(|name| name.to_lowercase()).collect();
    let base: String = wanted.trim().chars().take(40).collect();
    let base = if base.is_empty() { "Imported".to_string() } else { base };
    if !taken.contains(&base.to_lowercase()) {
        return base;
    }
    (2..)
        .map(|n| format!("{base} ({n})"))
        .find(|candidate| !taken.contains(&candidate.to_lowercase()))
        .expect("an unused name exists")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::lock::{Lock, LockedMod};
    use crate::thunderstore::profile_code::{build_export_zip, export_r2x};
    use std::io::Write;

    #[test]
    fn reads_back_what_export_writes() {
        let lock = Lock::from_mods(vec![
            LockedMod { id: "BepInEx-BepInExPack".into(), version: "5.4.2305".into(), sha256: String::new(), enabled: true },
            LockedMod { id: "A-Mod".into(), version: "1.10.0".into(), sha256: String::new(), enabled: false },
        ]);
        let parsed = parse_r2x(&export_r2x("Мой: профиль", &lock)).unwrap();
        assert_eq!(parsed.name, "Мой: профиль");
        assert_eq!(
            parsed.mods,
            [
                ExportedMod { id: "A-Mod".into(), version: "1.10.0".into(), enabled: false },
                ExportedMod { id: "BepInEx-BepInExPack".into(), version: "5.4.2305".into(), enabled: true },
            ]
        );
    }

    #[test]
    fn accepts_r2modman_output_and_string_versions() {
        let text = "profileName: pip\nmods:\n  - name: A-Mod\n    version:\n      major: 1\n      minor: 2\n      patch: 3\n    enabled: true\n  - name: B-Other\n    version: 2.0.0\n";
        let parsed = parse_r2x(text).unwrap();
        assert_eq!(parsed.mods[0].version, "1.2.3");
        assert_eq!(parsed.mods[1], ExportedMod { id: "B-Other".into(), version: "2.0.0".into(), enabled: true });
        assert!(parse_r2x("mods: []").is_err());
    }

    #[test]
    fn decodes_code_payloads() {
        let encoded = base64::engine::general_purpose::STANDARD.encode(b"PK-zip");
        assert_eq!(decode_code_payload(&format!("#r2modman\n{encoded}")).unwrap(), b"PK-zip");
        assert_eq!(decode_code_payload(&format!("#r2modman\r\n{encoded}\n")).unwrap(), b"PK-zip");
        assert!(decode_code_payload("hello").is_err());
        assert!(is_valid_code("0193f2c1-5b2a-7c3d-9e8f-0123456789ab"));
        assert!(!is_valid_code("../../etc"));
    }

    #[test]
    fn routes_configs_and_skips_executables_and_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("p.r2z");
        let mut writer = zip::ZipWriter::new(fs::File::create(&zip_path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        for (name, body) in [
            ("export.r2x", "profileName: x\nmods: []\n"),
            ("config/Mod.cfg", "a = 1"),
            ("config\\Sub\\Other.cfg", "b = 2"),
            ("BepInEx/plugins/A-Mod/settings.json", "{}"),
            ("BepInEx/plugins/A-Mod/evil.dll", "MZ"),
            ("../escape.cfg", "x"),
        ] {
            writer.start_file(name, options).unwrap();
            writer.write_all(body.as_bytes()).unwrap();
        }
        writer.finish().unwrap();

        let profile = dir.path().join("profile");
        assert!(read_export(&zip_path).is_err(), "traversal entries are rejected before anything is installed");
        assert!(apply_configs(&zip_path, &profile).is_err());

        let mut writer = zip::ZipWriter::new(fs::File::create(&zip_path).unwrap());
        for (name, body) in [
            ("export.r2x", "profileName: x\nmods: []\n"),
            ("config/Mod.cfg", "a = 1"),
            ("config\\Sub\\Other.cfg", "b = 2"),
            ("BepInEx/plugins/A-Mod/settings.json", "{}"),
            ("BepInEx/plugins/A-Mod/evil.dll", "MZ"),
        ] {
            writer.start_file(name, options).unwrap();
            writer.write_all(body.as_bytes()).unwrap();
        }
        writer.finish().unwrap();
        assert_eq!(read_export(&zip_path).unwrap().1, 3);
        assert_eq!(apply_configs(&zip_path, &profile).unwrap(), 3);
        assert_eq!(fs::read_to_string(profile.join("BepInEx/config/Mod.cfg")).unwrap(), "a = 1");
        assert!(profile.join("BepInEx/config/Sub/Other.cfg").is_file());
        assert!(profile.join("BepInEx/plugins/A-Mod/settings.json").is_file());
        assert!(!profile.join("BepInEx/plugins/A-Mod/evil.dll").exists());
    }

    #[test]
    fn export_zip_imports_back() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("BepInEx/config")).unwrap();
        fs::write(dir.path().join("BepInEx/config/Mod.cfg"), "x = 1").unwrap();
        let lock = Lock::from_mods(vec![LockedMod { id: "A-Mod".into(), version: "1.0.0".into(), sha256: String::new(), enabled: true }]);
        let zip_path = dir.path().join("out.r2z");
        fs::write(&zip_path, build_export_zip(dir.path(), "pip", &lock).unwrap()).unwrap();
        let (export, configs) = read_export(&zip_path).unwrap();
        assert_eq!(export.name, "pip");
        assert_eq!(configs, 1);
    }

    #[test]
    fn suggests_a_free_name() {
        let taken = vec!["pip".to_string(), "Pip (2)".to_string()];
        assert_eq!(unique_name("pip", &taken), "pip (3)");
        assert_eq!(unique_name("new", &taken), "new");
        assert_eq!(unique_name("  ", &taken), "Imported");
    }
}
