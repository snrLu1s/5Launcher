use std::fs;
use std::path::{Path, PathBuf};

use crate::error::AppResult;
use crate::fsutil::files_recursive;

pub const LOADER_ID: &str = "BepInEx-BepInExPack";
const LOADER_ROOT_FOLDER: &str = "BepInExPack";
const LOADER_PACKAGE_FILES: &[&str] = &["manifest.json", "readme.md", "icon.png"];

struct Rule {
    route: &'static str,
    extensions: &'static [&'static str],
    per_mod_folder: bool,
}

/// Mirrors r2modman's BepInEx install rules so profiles stay interchangeable with it.
/// The first rule is the default location for files no other rule claims.
const RULES: &[Rule] = &[
    Rule { route: "BepInEx/plugins", extensions: &[".dll"], per_mod_folder: true },
    Rule { route: "BepInEx/core", extensions: &[], per_mod_folder: true },
    Rule { route: "BepInEx/patchers", extensions: &[], per_mod_folder: true },
    Rule { route: "BepInEx/monomod", extensions: &[".mm.dll"], per_mod_folder: true },
    Rule { route: "BepInEx/config", extensions: &[], per_mod_folder: false },
];

pub const MOD_ROUTES: &[&str] = &["BepInEx/plugins", "BepInEx/core", "BepInEx/patchers", "BepInEx/monomod"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Placement {
    pub source: PathBuf,
    /// Relative to the profile folder.
    pub dest: PathBuf,
}

impl Placement {
    /// Mod binaries are shared with the cache; anything a game or user may edit gets its own copy.
    pub fn can_link(&self) -> bool {
        let dest = self.dest.to_string_lossy().replace('\\', "/");
        MOD_ROUTES.iter().any(|route| dest.starts_with(&format!("{route}/")))
    }
}

pub fn is_loader(id: &str) -> bool {
    id.eq_ignore_ascii_case(LOADER_ID)
}

pub fn plan(extracted: &Path, mod_id: &str) -> AppResult<Vec<Placement>> {
    let mut placements = if is_loader(mod_id) { plan_loader(extracted)? } else { plan_mod(extracted, mod_id)? };
    placements.sort_by(|a, b| a.dest.cmp(&b.dest));
    Ok(placements)
}

fn plan_loader(extracted: &Path) -> AppResult<Vec<Placement>> {
    let pack_root = find_child_dir(extracted, LOADER_ROOT_FOLDER)?;
    let root = pack_root.as_deref().unwrap_or(extracted);
    let placements = files_recursive(root)?
        .into_iter()
        .filter_map(|source| {
            let dest = source.strip_prefix(root).ok()?.to_path_buf();
            let is_package_file = pack_root.is_none()
                && dest.components().count() == 1
                && LOADER_PACKAGE_FILES.iter().any(|name| dest.to_string_lossy().eq_ignore_ascii_case(name));
            (!is_package_file).then_some(Placement { source, dest })
        })
        .collect();
    Ok(placements)
}

fn plan_mod(extracted: &Path, mod_id: &str) -> AppResult<Vec<Placement>> {
    let mut placements = Vec::new();
    walk(extracted, mod_id, &mut placements)?;
    Ok(placements)
}

fn rule_dest(rule: &Rule, mod_id: &str, relative: &Path) -> PathBuf {
    let mut dest = PathBuf::from(rule.route);
    if rule.per_mod_folder {
        dest.push(mod_id);
    }
    dest.join(relative)
}

fn rule_for_file(name: &str) -> &'static Rule {
    let lower = name.to_lowercase();
    RULES
        .iter()
        .filter_map(|rule| {
            let longest = rule.extensions.iter().filter(|ext| lower.ends_with(*ext)).map(|ext| ext.len()).max()?;
            Some((longest, rule))
        })
        .max_by_key(|(length, _)| *length)
        .map(|(_, rule)| rule)
        .unwrap_or(&RULES[0])
}

fn rule_for_dir(name: &str) -> Option<&'static Rule> {
    RULES.iter().find(|rule| rule.route.rsplit('/').next().is_some_and(|base| base.eq_ignore_ascii_case(name)))
}

/// Loose files are flattened into the rule folder, matching r2modman; a folder named after a rule keeps its tree.
fn walk(dir: &Path, mod_id: &str, out: &mut Vec<Placement>) -> AppResult<()> {
    let mut entries: Vec<_> = fs::read_dir(dir)?.collect::<Result<_, _>>()?;
    entries.sort_by_key(|entry| entry.file_name());

    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        if !entry.file_type()?.is_dir() {
            out.push(Placement { dest: rule_dest(rule_for_file(&name), mod_id, Path::new(&name)), source: path });
            continue;
        }
        match rule_for_dir(&name) {
            Some(rule) => {
                for source in files_recursive(&path)? {
                    let relative = source.strip_prefix(&path).expect("file is inside its folder").to_path_buf();
                    out.push(Placement { dest: rule_dest(rule, mod_id, &relative), source });
                }
            }
            None => walk(&path, mod_id, out)?,
        }
    }
    Ok(())
}

fn find_child_dir(dir: &Path, name: &str) -> AppResult<Option<PathBuf>> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() && entry.file_name().to_string_lossy().eq_ignore_ascii_case(name) {
            return Ok(Some(entry.path()));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(files: &[&str]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for file in files {
            let path = dir.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, file.as_bytes()).unwrap();
        }
        dir
    }

    fn dests(placements: &[Placement]) -> Vec<String> {
        placements.iter().map(|p| p.dest.to_string_lossy().replace('\\', "/")).collect()
    }

    #[test]
    fn loose_files_go_to_plugin_folder() {
        let dir = tree(&["manifest.json", "icon.png", "MoreCompany.dll", "assets/morecompany.bundle"]);
        assert_eq!(
            dests(&plan(dir.path(), "notnotnotswipez-MoreCompany").unwrap()),
            [
                "BepInEx/plugins/notnotnotswipez-MoreCompany/MoreCompany.dll",
                "BepInEx/plugins/notnotnotswipez-MoreCompany/icon.png",
                "BepInEx/plugins/notnotnotswipez-MoreCompany/manifest.json",
                "BepInEx/plugins/notnotnotswipez-MoreCompany/morecompany.bundle",
            ]
        );
    }

    #[test]
    fn rule_folders_keep_their_structure() {
        let dir = tree(&[
            "BepInEx/plugins/Sub/Mod.dll",
            "BepInEx/plugins/Sub/data/x.json",
            "BepInEx/patchers/Patch.dll",
            "BepInEx/config/Mod.cfg",
            "monomod/Assembly.mm.dll",
            "Hooks.mm.dll",
        ]);
        assert_eq!(
            dests(&plan(dir.path(), "A-Mod").unwrap()),
            [
                "BepInEx/config/Mod.cfg",
                "BepInEx/monomod/A-Mod/Assembly.mm.dll",
                "BepInEx/monomod/A-Mod/Hooks.mm.dll",
                "BepInEx/patchers/A-Mod/Patch.dll",
                "BepInEx/plugins/A-Mod/Sub/Mod.dll",
                "BepInEx/plugins/A-Mod/Sub/data/x.json",
            ]
        );
    }

    #[test]
    fn loader_pack_is_copied_to_profile_root() {
        let dir = tree(&[
            "manifest.json",
            "icon.png",
            "BepInExPack/winhttp.dll",
            "BepInExPack/doorstop_config.ini",
            "BepInExPack/BepInEx/core/BepInEx.Preloader.dll",
            "BepInExPack/BepInEx/config/BepInEx.cfg",
        ]);
        let placements = plan(dir.path(), "BepInEx-BepInExPack").unwrap();
        assert_eq!(
            dests(&placements),
            ["BepInEx/config/BepInEx.cfg", "BepInEx/core/BepInEx.Preloader.dll", "doorstop_config.ini", "winhttp.dll"]
        );
        assert!(!placements[0].can_link());
        assert!(placements[1].can_link());
        assert!(!placements[2].can_link());
    }

    #[test]
    fn only_mod_binaries_are_linked() {
        let link = |dest: &str| Placement { source: PathBuf::new(), dest: PathBuf::from(dest) }.can_link();
        assert!(link("BepInEx/plugins/A-Mod/Mod.dll"));
        assert!(!link("BepInEx/config/Mod.cfg"));
        assert!(!link("winhttp.dll"));
    }
}
