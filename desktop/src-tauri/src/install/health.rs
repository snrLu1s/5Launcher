use std::collections::BTreeMap;
use std::path::Path;

use serde::Serialize;

use super::layout::{is_loader, MOD_ROUTES};
use crate::error::AppResult;
use crate::fsutil::files_recursive;
use crate::profiles::lock::Lock;
use crate::thunderstore::listing::Catalog;
use crate::thunderstore::version::{compare, split_dependency};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    pub id: String,
    pub current: String,
    pub latest: String,
}

pub fn updates(catalog: &dyn Catalog, lock: &Lock) -> AppResult<Vec<Update>> {
    let mut found = Vec::new();
    for locked in &lock.mods {
        let Some(package) = catalog.package(&locked.id)? else { continue };
        let Some(latest) = package.latest() else { continue };
        if compare(&latest.version, &locked.version).is_gt() {
            found.push(Update { id: locked.id.clone(), current: locked.version.clone(), latest: latest.version.clone() });
        }
    }
    Ok(found)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Issue {
    Deprecated { id: String },
    MissingDependency { id: String, dependency: String },
    OutdatedDependency { id: String, dependency: String, required: String, installed: String },
    DisabledDependency { id: String, dependency: String },
    DuplicateFile { file: String, mods: Vec<String> },
    SameName { name: String, mods: Vec<String> },
}

pub fn check(catalog: &dyn Catalog, lock: &Lock, profile_dir: &Path) -> AppResult<Vec<Issue>> {
    let mut issues = Vec::new();
    for locked in &lock.mods {
        let Some(package) = catalog.package(&locked.id)? else { continue };
        if package.is_deprecated {
            issues.push(Issue::Deprecated { id: locked.id.clone() });
        }
        if !locked.enabled {
            continue;
        }
        let Some(version) = package.version(&locked.version) else { continue };
        for dependency in &version.dependencies {
            let Some((dep_id, required)) = split_dependency(dependency) else { continue };
            match lock.get(dep_id) {
                None => issues.push(Issue::MissingDependency { id: locked.id.clone(), dependency: dep_id.to_string() }),
                Some(installed) if !installed.enabled => {
                    issues.push(Issue::DisabledDependency { id: locked.id.clone(), dependency: installed.id.clone() })
                }
                Some(installed) if compare(&installed.version, required).is_lt() => issues.push(Issue::OutdatedDependency {
                    id: locked.id.clone(),
                    dependency: installed.id.clone(),
                    required: required.to_string(),
                    installed: installed.version.clone(),
                }),
                Some(_) => {}
            }
        }
    }
    issues.extend(same_name(lock));
    issues.extend(duplicate_files(lock, profile_dir)?);
    Ok(issues)
}

/// Package names cannot contain dashes, but legacy team names can, so the name is after the last one.
fn package_name(id: &str) -> &str {
    id.rsplit_once('-').map_or(id, |(_, name)| name)
}

/// Forks and re-uploads usually keep the package name and change the team: `A-LateCompany` vs `B-LateCompany`.
fn same_name(lock: &Lock) -> Vec<Issue> {
    let mut by_name: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for locked in lock.mods.iter().filter(|m| m.enabled && !is_loader(&m.id)) {
        by_name.entry(package_name(&locked.id).to_lowercase()).or_default().push(locked.id.clone());
    }
    by_name
        .into_iter()
        .filter(|(_, mods)| mods.len() > 1)
        .map(|(_, mods)| Issue::SameName { name: package_name(&mods[0]).to_string(), mods })
        .collect()
}

/// Two enabled mods shipping a DLL with the same name means BepInEx loads whichever it finds first.
fn duplicate_files(lock: &Lock, profile_dir: &Path) -> AppResult<Vec<Issue>> {
    let mut owners: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for locked in lock.mods.iter().filter(|m| m.enabled && !is_loader(&m.id)) {
        for route in MOD_ROUTES {
            let folder = profile_dir.join(route).join(&locked.id);
            if !folder.is_dir() {
                continue;
            }
            for file in files_recursive(&folder)? {
                let name = file.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
                if !name.ends_with(".dll") {
                    continue;
                }
                let mods = owners.entry(name).or_default();
                if !mods.contains(&locked.id) {
                    mods.push(locked.id.clone());
                }
            }
        }
    }
    Ok(owners
        .into_iter()
        .filter(|(_, mods)| mods.len() > 1)
        .map(|(file, mods)| Issue::DuplicateFile { file, mods })
        .collect())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    /// Every player in the lobby needs it (content, gameplay, anything server-side).
    All,
    /// Only matters for the player who has it (UI, audio, cosmetics seen locally).
    Client,
}

/// Thunderstore tags Lethal Company mods with "Client-side" and "Server-side". Anything not clearly
/// client-only is treated as needed by everyone, which is the safe mistake to make.
pub fn side_from_categories(categories: &[String]) -> Side {
    let has = |name: &str| categories.iter().any(|c| c.eq_ignore_ascii_case(name));
    if has("Client-side") && !has("Server-side") {
        Side::Client
    } else {
        Side::All
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::lock::LockedMod;
    use crate::thunderstore::listing::{CatalogPackage, VersionInfo};
    use std::collections::HashMap;

    struct FakeCatalog(HashMap<String, CatalogPackage>);

    impl Catalog for FakeCatalog {
        fn package(&self, full_name: &str) -> AppResult<Option<CatalogPackage>> {
            Ok(self.0.get(full_name).cloned())
        }
    }

    fn package(id: &str, deprecated: bool, versions: &[(&str, &[&str])]) -> (String, CatalogPackage) {
        let versions = versions
            .iter()
            .map(|(version, deps)| VersionInfo {
                version: version.to_string(),
                dependencies: deps.iter().map(|d| d.to_string()).collect(),
                download_url: String::new(),
                file_size: 0,
                downloads: 0,
                date_created: String::new(),
            })
            .collect();
        (id.to_string(), CatalogPackage { full_name: id.into(), is_deprecated: deprecated, versions })
    }

    fn locked(id: &str, version: &str, enabled: bool) -> LockedMod {
        LockedMod { id: id.into(), version: version.into(), sha256: String::new(), enabled }
    }

    fn catalog() -> FakeCatalog {
        FakeCatalog(HashMap::from([
            package("A-App", false, &[("2.0.0", &[]), ("1.0.0", &["A-Lib-1.5.0", "A-Gone-1.0.0", "A-Off-1.0.0"])]),
            package("A-Lib", true, &[("1.5.0", &[]), ("1.0.0", &[])]),
            package("A-Off", false, &[("1.0.0", &[])]),
        ]))
    }

    #[test]
    fn finds_updates_and_dependency_problems() {
        let lock = Lock::from_mods(vec![locked("A-App", "1.0.0", true), locked("A-Lib", "1.0.0", true), locked("A-Off", "1.0.0", false)]);
        let dir = tempfile::tempdir().unwrap();

        let found = updates(&catalog(), &lock).unwrap();
        assert_eq!(found.iter().map(|u| (u.id.as_str(), u.latest.as_str())).collect::<Vec<_>>(), [("A-App", "2.0.0"), ("A-Lib", "1.5.0")]);

        let issues = check(&catalog(), &lock, dir.path()).unwrap();
        assert!(issues.contains(&Issue::Deprecated { id: "A-Lib".into() }));
        assert!(issues.contains(&Issue::MissingDependency { id: "A-App".into(), dependency: "A-Gone".into() }));
        assert!(issues.contains(&Issue::DisabledDependency { id: "A-App".into(), dependency: "A-Off".into() }));
        assert!(issues.contains(&Issue::OutdatedDependency {
            id: "A-App".into(),
            dependency: "A-Lib".into(),
            required: "1.5.0".into(),
            installed: "1.0.0".into()
        }));
    }

    #[test]
    fn finds_duplicate_dlls_and_renamed_forks() {
        let dir = tempfile::tempdir().unwrap();
        for (id, file) in [("A-LateCompany", "LateCompany.dll"), ("B-LateCompany", "LateCompany.dll"), ("C-Other", "Other.dll"), ("D-Off", "Other.dll.old")] {
            let folder = dir.path().join("BepInEx/plugins").join(id);
            std::fs::create_dir_all(&folder).unwrap();
            std::fs::write(folder.join(file), b"").unwrap();
        }
        let lock = Lock::from_mods(vec![
            locked("A-LateCompany", "1.0.0", true),
            locked("B-LateCompany", "1.0.0", true),
            locked("C-Other", "1.0.0", true),
            locked("D-Off", "1.0.0", false),
        ]);
        let issues = check(&FakeCatalog(HashMap::new()), &lock, dir.path()).unwrap();
        assert_eq!(
            issues,
            [
                Issue::SameName { name: "LateCompany".into(), mods: vec!["A-LateCompany".into(), "B-LateCompany".into()] },
                Issue::DuplicateFile { file: "latecompany.dll".into(), mods: vec!["A-LateCompany".into(), "B-LateCompany".into()] },
            ]
        );
    }

    #[test]
    fn classifies_sides_from_categories() {
        let cats = |list: &[&str]| list.iter().map(|c| c.to_string()).collect::<Vec<_>>();
        assert_eq!(side_from_categories(&cats(&["Client-side", "Audio"])), Side::Client);
        assert_eq!(side_from_categories(&cats(&["Client-side", "Server-side"])), Side::All);
        assert_eq!(side_from_categories(&cats(&["Monsters"])), Side::All);
    }
}
