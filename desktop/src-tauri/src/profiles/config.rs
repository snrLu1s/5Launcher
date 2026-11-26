use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::fsutil::{files_recursive, write_atomic};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ValueKind {
    Boolean,
    Integer,
    Float,
    Choice,
    Flags,
    Text,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigEntry {
    pub key: String,
    pub value: String,
    pub description: String,
    pub type_name: Option<String>,
    pub kind: ValueKind,
    pub default: Option<String>,
    pub choices: Vec<String>,
    pub range: Option<(f64, f64)>,
    #[serde(skip)]
    line: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSection {
    pub name: String,
    pub entries: Vec<ConfigEntry>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigFile {
    pub sections: Vec<ConfigSection>,
    #[serde(skip)]
    lines: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigChange {
    pub section: String,
    pub key: String,
    pub value: String,
}

#[derive(Default)]
struct PendingMeta {
    description: Vec<String>,
    type_name: Option<String>,
    default: Option<String>,
    choices: Vec<String>,
    range: Option<(f64, f64)>,
    flags: bool,
}

fn split_list(text: &str) -> Vec<String> {
    text.split(',').map(|item| item.trim().to_string()).filter(|item| !item.is_empty()).collect()
}

/// "From 0 to 100" as BepInEx writes it for `AcceptableValueRange`.
fn parse_range(text: &str) -> Option<(f64, f64)> {
    let rest = text.trim().strip_prefix("From ")?;
    let (low, high) = rest.split_once(" to ")?;
    Some((low.trim().parse().ok()?, high.trim().parse().ok()?))
}

fn kind_for(meta: &PendingMeta) -> ValueKind {
    if !meta.choices.is_empty() {
        return if meta.flags { ValueKind::Flags } else { ValueKind::Choice };
    }
    match meta.type_name.as_deref() {
        Some("Boolean") => ValueKind::Boolean,
        Some("Int32" | "Int64" | "Int16" | "Byte" | "SByte" | "UInt16" | "UInt32" | "UInt64") => ValueKind::Integer,
        Some("Single" | "Double" | "Decimal") => ValueKind::Float,
        _ => ValueKind::Text,
    }
}

/// Parses the format BepInEx's `ConfigFile` writes: `## description`, `# Setting type:`, `# Default value:`,
/// `# Acceptable values:` / `# Acceptable value range:`, then `Key = Value`. Unknown lines are kept untouched.
pub fn parse(text: &str) -> ConfigFile {
    let lines: Vec<String> = text.lines().map(str::to_string).collect();
    let mut sections: Vec<ConfigSection> = Vec::new();
    let mut meta = PendingMeta::default();

    for (index, raw) in lines.iter().enumerate() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(name) = line.strip_prefix('[').and_then(|rest| rest.strip_suffix(']')) {
            sections.push(ConfigSection { name: name.trim().to_string(), entries: Vec::new() });
            meta = PendingMeta::default();
        } else if let Some(text) = line.strip_prefix("##") {
            meta.description.push(text.trim().to_string());
        } else if let Some(comment) = line.strip_prefix('#') {
            let comment = comment.trim();
            if let Some(value) = comment.strip_prefix("Setting type:") {
                meta.type_name = Some(value.trim().to_string());
            } else if let Some(value) = comment.strip_prefix("Default value:") {
                meta.default = Some(value.trim().to_string());
            } else if let Some(value) = comment.strip_prefix("Acceptable values:") {
                meta.choices = split_list(value);
            } else if let Some(value) = comment.strip_prefix("Acceptable value range:") {
                meta.range = parse_range(value);
            } else if comment.starts_with("Multiple values can be set at the same time") {
                meta.flags = true;
            }
        } else if let Some((key, value)) = line.split_once('=') {
            if sections.is_empty() {
                sections.push(ConfigSection { name: String::new(), entries: Vec::new() });
            }
            let done = std::mem::take(&mut meta);
            let entry = ConfigEntry {
                key: key.trim().to_string(),
                value: value.trim().to_string(),
                description: done.description.join("\n"),
                kind: kind_for(&done),
                type_name: done.type_name,
                default: done.default,
                choices: done.choices,
                range: done.range,
                line: index,
            };
            sections.last_mut().expect("a section exists").entries.push(entry);
        }
    }
    ConfigFile { sections, lines }
}

impl ConfigFile {
    /// Rewrites only the value part of changed lines, so comments, order and spacing survive.
    pub fn apply(&mut self, changes: &[ConfigChange]) -> AppResult<()> {
        for change in changes {
            if change.value.contains('\n') || change.value.contains('\r') {
                return Err(AppError::Other(format!("{} cannot contain line breaks", change.key)));
            }
            let entry = self
                .sections
                .iter_mut()
                .filter(|section| section.name == change.section)
                .flat_map(|section| section.entries.iter_mut())
                .find(|entry| entry.key == change.key)
                .ok_or_else(|| AppError::Other(format!("[{}] {} is not in this file", change.section, change.key)))?;
            entry.value = change.value.trim().to_string();
            let original = &self.lines[entry.line];
            let (key_part, _) = original.split_once('=').expect("entry lines contain '='");
            self.lines[entry.line] = format!("{} = {}", key_part.trim_end(), entry.value);
        }
        Ok(())
    }

    pub fn value(&self, section: &str, key: &str) -> Option<&ConfigEntry> {
        self.sections.iter().filter(|s| s.name == section).flat_map(|s| s.entries.iter()).find(|e| e.key == key)
    }

    pub fn to_text(&self) -> String {
        let mut text = self.lines.join("\r\n");
        text.push_str("\r\n");
        text
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigFileInfo {
    /// Relative to `BepInEx/config`, with forward slashes.
    pub path: String,
    pub size: u64,
}

pub fn config_dir(profile_dir: &Path) -> PathBuf {
    profile_dir.join("BepInEx").join("config")
}

pub fn list(profile_dir: &Path) -> AppResult<Vec<ConfigFileInfo>> {
    let dir = config_dir(profile_dir);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    Ok(files_recursive(&dir)?
        .into_iter()
        .filter(|path| path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cfg")))
        .map(|path| ConfigFileInfo {
            size: path.metadata().map(|m| m.len()).unwrap_or(0),
            path: path.strip_prefix(&dir).expect("inside config dir").to_string_lossy().replace('\\', "/"),
        })
        .collect())
}

/// Resolves a path coming from the UI and refuses anything outside the profile's config folder.
pub fn resolve(profile_dir: &Path, relative: &str) -> AppResult<PathBuf> {
    let safe = crate::install::extract::safe_entry_path(relative)?.ok_or(AppError::InvalidName)?;
    let path = config_dir(profile_dir).join(safe);
    if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cfg")) {
        return Err(AppError::UnsafePath(relative.to_string()));
    }
    Ok(path)
}

pub fn read(path: &Path) -> AppResult<ConfigFile> {
    let bytes = std::fs::read(path)?;
    Ok(parse(String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}')))
}

pub fn save(path: &Path, changes: &[ConfigChange]) -> AppResult<ConfigFile> {
    let mut file = read(path)?;
    file.apply(changes)?;
    write_atomic(path, file.to_text().as_bytes())?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "## Settings file was created by plugin MoreCompany v1.14.0\n## Plugin GUID: me.swipez.melonloader.morecompany\n\n[Cosmetics]\n\n## Should the cosmetics be displayed?\n# Setting type: Boolean\n# Default value: true\nCosmeticsEnabled = false\n\n[General]\n\n## Max players in a lobby\n## Extra line\n# Setting type: Int32\n# Default value: 32\n# Acceptable value range: From 4 to 50\nPlayer Count = 16\n\n## Which mode to use\n# Setting type: Mode\n# Default value: Fast\n# Acceptable values: Fast, Safe, Off\nMode = Safe\n\n# Setting type: Layers\n# Default value: A\n# Acceptable values: A, B, C\n# Multiple values can be set at the same time by separating them with , (e.g. Debug, Warning)\nLayers = A, C\n\n# Setting type: Single\n# Default value: 0.5\nVolume = 0.75\n\nName = Hello = World\n";

    #[test]
    fn parses_sections_types_and_metadata() {
        let file = parse(SAMPLE);
        assert_eq!(file.sections.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["Cosmetics", "General"]);

        let cosmetics = &file.sections[0].entries[0];
        assert_eq!((cosmetics.key.as_str(), cosmetics.value.as_str()), ("CosmeticsEnabled", "false"));
        assert_eq!(cosmetics.kind, ValueKind::Boolean);
        assert_eq!(cosmetics.default.as_deref(), Some("true"));
        assert_eq!(cosmetics.description, "Should the cosmetics be displayed?");

        let general = &file.sections[1].entries;
        assert_eq!(general[0].key, "Player Count");
        assert_eq!(general[0].kind, ValueKind::Integer);
        assert_eq!(general[0].range, Some((4.0, 50.0)));
        assert_eq!(general[0].description, "Max players in a lobby\nExtra line");
        assert_eq!(general[1].kind, ValueKind::Choice);
        assert_eq!(general[1].choices, ["Fast", "Safe", "Off"]);
        assert_eq!(general[2].kind, ValueKind::Flags);
        assert_eq!(general[3].kind, ValueKind::Float);
        assert_eq!(general[4].kind, ValueKind::Text);
        assert_eq!(general[4].value, "Hello = World", "only the first '=' separates key and value");
    }

    #[test]
    fn saving_changes_only_the_edited_values() {
        let mut file = parse(SAMPLE);
        file.apply(&[
            ConfigChange { section: "General".into(), key: "Player Count".into(), value: "24".into() },
            ConfigChange { section: "Cosmetics".into(), key: "CosmeticsEnabled".into(), value: "true".into() },
        ])
        .unwrap();
        let text = file.to_text();
        assert!(text.contains("Player Count = 24\r\n"));
        assert!(text.contains("CosmeticsEnabled = true\r\n"));
        assert!(text.contains("# Acceptable value range: From 4 to 50\r\n"));
        assert_eq!(text.lines().count(), SAMPLE.lines().count());

        let reparsed = parse(&text);
        assert_eq!(reparsed.sections[1].entries[0].value, "24");
        assert_eq!(reparsed.sections[1].entries[1].value, "Safe");
    }

    #[test]
    fn rejects_unknown_keys_and_line_breaks() {
        let mut file = parse(SAMPLE);
        assert!(file.apply(&[ConfigChange { section: "General".into(), key: "Nope".into(), value: "1".into() }]).is_err());
        assert!(file
            .apply(&[ConfigChange { section: "General".into(), key: "Mode".into(), value: "Fast\nInjected = 1".into() }])
            .is_err());
    }

    #[test]
    fn resolves_only_cfg_files_inside_the_config_folder() {
        let profile = Path::new("/profile");
        assert!(resolve(profile, "Sub/Mod.cfg").unwrap().ends_with("BepInEx/config/Sub/Mod.cfg"));
        assert!(resolve(profile, "../../profile.lock.json").is_err());
        assert!(resolve(profile, "notes.txt").is_err());
    }
}
