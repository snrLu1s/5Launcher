use std::io::Write;
use std::path::Path;

use base64::Engine;
use serde::Deserialize;

use crate::error::{AppError, AppResult};
use crate::fsutil::files_recursive;
use crate::profiles::lock::Lock;
use crate::thunderstore::version::Version;

const CREATE_URL: &str = "https://thunderstore.io/api/experimental/legacyprofile/create/";
pub const CODE_PREFIX: &str = "#r2modman\n";
/// Same cap r2modman applies before uploading.
const MAX_EXPORT_BYTES: usize = 20_000_000;

/// YAML as r2modman's `ExportFormat` dumps it. Strings are double-quoted so any profile name is valid YAML.
pub fn export_r2x(profile_name: &str, lock: &Lock) -> String {
    let mut yaml = format!("profileName: {}\nmods:\n", serde_json::to_string(profile_name).expect("string serializes"));
    for m in &lock.mods {
        let Version(major, minor, patch) = Version::parse(&m.version).unwrap_or(Version(0, 0, 0));
        yaml.push_str(&format!(
            "  - name: {}\n    version:\n      major: {major}\n      minor: {minor}\n      patch: {patch}\n    enabled: {}\n",
            serde_json::to_string(&m.id).expect("string serializes"),
            m.enabled
        ));
    }
    yaml
}

/// Zip layout r2modman reads back: `export.r2x` at the root plus the profile's `BepInEx/config` as `config/`.
pub fn build_export_zip(profile_dir: &Path, profile_name: &str, lock: &Lock) -> AppResult<Vec<u8>> {
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    writer.start_file("export.r2x", options)?;
    writer.write_all(export_r2x(profile_name, lock).as_bytes())?;

    let config_dir = profile_dir.join("BepInEx").join("config");
    if config_dir.is_dir() {
        for file in files_recursive(&config_dir)? {
            let relative = file.strip_prefix(&config_dir).expect("file is inside config").to_string_lossy().replace('\\', "/");
            writer.start_file(format!("config/{relative}"), options)?;
            writer.write_all(&std::fs::read(&file)?)?;
        }
    }
    Ok(writer.finish()?.into_inner())
}

#[derive(Deserialize)]
struct CreateResponse {
    key: String,
}

pub async fn upload(http: &reqwest::Client, zip: Vec<u8>) -> AppResult<String> {
    let body = format!("{CODE_PREFIX}{}", base64::engine::general_purpose::STANDARD.encode(zip));
    if body.len() > MAX_EXPORT_BYTES {
        return Err(AppError::Other("The profile is too large to share as a code (configs over 20 MB).".into()));
    }
    let response = http
        .post(CREATE_URL)
        .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
        .body(body)
        .send()
        .await?
        .error_for_status()?;
    Ok(response.json::<CreateResponse>().await?.key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::lock::LockedMod;

    fn lock() -> Lock {
        Lock::from_mods(vec![
            LockedMod { id: "BepInEx-BepInExPack".into(), version: "5.4.2305".into(), sha256: String::new(), enabled: true },
            LockedMod { id: "notnotnotswipez-MoreCompany".into(), version: "1.14.0".into(), sha256: String::new(), enabled: false },
        ])
    }

    #[test]
    fn writes_r2modman_export_format() {
        let yaml = export_r2x("Мой \"профиль\"", &lock());
        assert!(yaml.starts_with("profileName: \"Мой \\\"профиль\\\"\"\nmods:\n"));
        assert!(yaml.contains("  - name: \"BepInEx-BepInExPack\"\n    version:\n      major: 5\n      minor: 4\n      patch: 2305\n    enabled: true\n"));
        assert!(yaml.contains("  - name: \"notnotnotswipez-MoreCompany\"\n    version:\n      major: 1\n      minor: 14\n      patch: 0\n    enabled: false\n"));
    }

    #[test]
    fn zip_contains_manifest_and_configs() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("BepInEx/config/sub");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(config.join("Mod.cfg"), "[General]\nx = 1").unwrap();

        let bytes = build_export_zip(dir.path(), "pip", &lock()).unwrap();
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let names: Vec<String> = (0..archive.len()).map(|i| archive.by_index(i).unwrap().name().to_string()).collect();
        assert_eq!(names, ["export.r2x", "config/sub/Mod.cfg"]);
    }
}
