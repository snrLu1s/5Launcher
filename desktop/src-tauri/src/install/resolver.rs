use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde::{Deserialize, Serialize};

use super::layout::LOADER_ID;
use crate::error::AppResult;
use crate::profiles::lock::Lock;
use crate::thunderstore::listing::Catalog;
use crate::thunderstore::version::{compare, split_dependency};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub id: String,
    pub version: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedMod {
    pub id: String,
    pub version: String,
    pub download_url: String,
    pub file_size: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Warning {
    MissingPackage { id: String, required_by: Option<String> },
    VersionUnavailable { id: String, requested: String, using: String },
    Deprecated { id: String },
}

#[derive(Debug, Default)]
pub struct Resolution {
    pub mods: Vec<ResolvedMod>,
    /// Installed mods that Thunderstore no longer lists; they stay in the profile as they are.
    pub unlisted: Vec<String>,
    pub warnings: Vec<Warning>,
}

struct Selected {
    id: String,
    version: String,
    pinned: bool,
    resolved: Option<ResolvedMod>,
    dependencies: Vec<(String, String)>,
}

type Selection = BTreeMap<String, Selected>;

fn raise(selected: &mut Selection, queue: &mut VecDeque<String>, id: &str, version: &str, pinned: bool) {
    let key = id.to_lowercase();
    let changed = match selected.get(&key) {
        None => true,
        Some(existing) if existing.pinned => false,
        Some(existing) => pinned || compare(version, &existing.version).is_gt(),
    };
    if changed {
        let entry = Selected { id: id.to_string(), version: version.to_string(), pinned, resolved: None, dependencies: vec![] };
        selected.insert(key.clone(), entry);
        queue.push_back(key);
    }
}

/// Dependency versions are lower bounds: when two mods need different versions of the same
/// package the newer one wins, which is what r2modman does. Explicitly requested versions are pinned.
pub fn resolve(catalog: &dyn Catalog, current: &Lock, requests: &[Request]) -> AppResult<Resolution> {
    let mut selected = Selection::new();
    let mut queue: VecDeque<String> = VecDeque::new();
    let mut roots: BTreeSet<String> = BTreeSet::new();
    let mut warnings = Vec::new();

    for locked in &current.mods {
        roots.insert(locked.id.to_lowercase());
        raise(&mut selected, &mut queue, &locked.id, &locked.version, false);
    }
    for request in requests {
        let version = match &request.version {
            Some(version) => version.clone(),
            None => match catalog.package(&request.id)? {
                Some(package) => package.latest().map(|v| v.version.clone()).unwrap_or_default(),
                None => {
                    warnings.push(Warning::MissingPackage { id: request.id.clone(), required_by: None });
                    continue;
                }
            },
        };
        roots.insert(request.id.to_lowercase());
        raise(&mut selected, &mut queue, &request.id, &version, request.version.is_some());
    }
    if !selected.contains_key(&LOADER_ID.to_lowercase()) {
        if let Some(latest) = catalog.package(LOADER_ID)?.as_ref().and_then(|p| p.latest().cloned()) {
            roots.insert(LOADER_ID.to_lowercase());
            raise(&mut selected, &mut queue, LOADER_ID, &latest.version, false);
        }
    }

    let mut deprecated = BTreeSet::new();
    while let Some(key) = queue.pop_front() {
        let wanted = selected[&key].version.clone();
        let Some(package) = catalog.package(&selected[&key].id)? else { continue };
        if package.is_deprecated {
            deprecated.insert(package.full_name.clone());
        }
        let Some(version) = package.version(&wanted).or_else(|| package.latest()).cloned() else { continue };
        if version.version != wanted {
            warnings.push(Warning::VersionUnavailable {
                id: package.full_name.clone(),
                requested: wanted.clone(),
                using: version.version.clone(),
            });
        }

        let dependencies: Vec<(String, String)> = version
            .dependencies
            .iter()
            .filter_map(|dep| split_dependency(dep).map(|(id, v)| (id.to_string(), v.to_string())))
            .collect();
        let entry = selected.get_mut(&key).expect("queued keys are selected");
        entry.version = version.version.clone();
        entry.resolved = Some(ResolvedMod {
            id: package.full_name.clone(),
            version: version.version.clone(),
            download_url: version.download_url.clone(),
            file_size: version.file_size,
        });
        entry.dependencies = dependencies.clone();

        for (dep_id, dep_version) in dependencies {
            if catalog.package(&dep_id)?.is_none() {
                warnings.push(Warning::MissingPackage { id: dep_id, required_by: Some(package.full_name.clone()) });
                continue;
            }
            raise(&mut selected, &mut queue, &dep_id, &dep_version, false);
        }
    }

    let reachable = reachable_from(&roots, &selected);
    let mut resolution = Resolution { warnings, ..Default::default() };
    for (key, entry) in selected {
        if !reachable.contains(&key) {
            continue;
        }
        match entry.resolved {
            Some(resolved) => resolution.mods.push(resolved),
            None if current.get(&key).is_some() => resolution.unlisted.push(entry.id),
            None => resolution.warnings.push(Warning::MissingPackage { id: entry.id, required_by: None }),
        }
    }
    resolution.warnings.extend(deprecated.into_iter().map(|id| Warning::Deprecated { id }));
    let mut seen = Vec::new();
    resolution.warnings.retain(|warning| {
        let first = !seen.contains(warning);
        seen.push(warning.clone());
        first
    });
    Ok(resolution)
}

/// Drops packages that were only pulled in by a version that later got superseded.
fn reachable_from(roots: &BTreeSet<String>, selected: &BTreeMap<String, Selected>) -> BTreeSet<String> {
    let mut seen = BTreeSet::new();
    let mut stack: Vec<String> = roots.iter().cloned().collect();
    while let Some(key) = stack.pop() {
        if !seen.insert(key.clone()) {
            continue;
        }
        if let Some(entry) = selected.get(&key) {
            stack.extend(entry.dependencies.iter().map(|(id, _)| id.to_lowercase()));
        }
    }
    seen
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::lock::LockedMod;
    use crate::thunderstore::listing::{CatalogPackage, VersionInfo};
    use std::collections::HashMap;

    #[derive(Default)]
    struct FakeCatalog(HashMap<String, CatalogPackage>);

    impl FakeCatalog {
        fn add(mut self, id: &str, versions: &[(&str, &[&str])]) -> Self {
            let versions = versions
                .iter()
                .map(|(version, deps)| VersionInfo {
                    version: version.to_string(),
                    dependencies: deps.iter().map(|d| d.to_string()).collect(),
                    download_url: format!("https://example/{id}/{version}"),
                    file_size: 1,
                    downloads: 0,
                    date_created: String::new(),
                })
                .collect();
            self.0.insert(
                id.to_string(),
                CatalogPackage { full_name: id.into(), is_deprecated: false, versions },
            );
            self
        }

        fn deprecate(mut self, id: &str) -> Self {
            self.0.get_mut(id).unwrap().is_deprecated = true;
            self
        }
    }

    impl Catalog for FakeCatalog {
        fn package(&self, full_name: &str) -> AppResult<Option<CatalogPackage>> {
            Ok(self.0.get(full_name).cloned())
        }
    }

    fn request(id: &str) -> Request {
        Request { id: id.into(), version: None }
    }

    fn versions(resolution: &Resolution) -> Vec<String> {
        resolution.mods.iter().map(|m| format!("{}@{}", m.id, m.version)).collect()
    }

    fn base() -> FakeCatalog {
        FakeCatalog::default().add(LOADER_ID, &[("5.4.2100", &[])])
    }

    #[test]
    fn resolves_transitive_dependencies_and_adds_loader() {
        let catalog = base()
            .add("A-App", &[("1.0.0", &["A-Lib-1.0.0"])])
            .add("A-Lib", &[("1.2.0", &[]), ("1.0.0", &["A-Core-2.0.0"])])
            .add("A-Core", &[("2.0.0", &[])]);
        let result = resolve(&catalog, &Lock::default(), &[request("A-App")]).unwrap();
        assert_eq!(versions(&result), ["A-App@1.0.0", "A-Core@2.0.0", "A-Lib@1.0.0", "BepInEx-BepInExPack@5.4.2100"]);
        assert!(result.warnings.is_empty());
    }

    #[test]
    fn diamond_picks_highest_required_version_and_prunes_stale_deps() {
        let catalog = base()
            .add("A-Left", &[("1.0.0", &["A-Shared-1.0.0"])])
            .add("A-Right", &[("1.0.0", &["A-Shared-2.0.0"])])
            .add("A-Shared", &[("2.0.0", &[]), ("1.0.0", &["A-OnlyOld-1.0.0"])])
            .add("A-OnlyOld", &[("1.0.0", &[])]);
        let result = resolve(&catalog, &Lock::default(), &[request("A-Left"), request("A-Right")]).unwrap();
        assert_eq!(
            versions(&result),
            ["A-Left@1.0.0", "A-Right@1.0.0", "A-Shared@2.0.0", "BepInEx-BepInExPack@5.4.2100"]
        );
    }

    #[test]
    fn survives_dependency_cycles() {
        let catalog = base().add("A-One", &[("1.0.0", &["A-Two-1.0.0"])]).add("A-Two", &[("1.0.0", &["A-One-1.0.0"])]);
        let result = resolve(&catalog, &Lock::default(), &[request("A-One")]).unwrap();
        assert_eq!(versions(&result), ["A-One@1.0.0", "A-Two@1.0.0", "BepInEx-BepInExPack@5.4.2100"]);
    }

    #[test]
    fn keeps_installed_versions_unless_a_dependency_needs_newer() {
        let catalog = base()
            .add("A-Lib", &[("3.0.0", &[]), ("2.0.0", &[]), ("1.0.0", &[])])
            .add("A-Old", &[("1.0.0", &[])])
            .add("A-New", &[("1.0.0", &["A-Lib-2.0.0"])]);
        let current = Lock::from_mods(vec![
            LockedMod { id: "A-Lib".into(), version: "1.0.0".into(), sha256: String::new(), enabled: true },
            LockedMod { id: "A-Old".into(), version: "1.0.0".into(), sha256: String::new(), enabled: true },
        ]);
        let result = resolve(&catalog, &current, &[]).unwrap();
        assert!(versions(&result).contains(&"A-Lib@1.0.0".to_string()));

        let result = resolve(&catalog, &current, &[request("A-New")]).unwrap();
        assert!(versions(&result).contains(&"A-Lib@2.0.0".to_string()));
    }

    #[test]
    fn explicit_version_is_pinned_even_when_older() {
        let catalog = base().add("A-Lib", &[("2.0.0", &[]), ("1.0.0", &[])]).add("A-App", &[("1.0.0", &["A-Lib-2.0.0"])]);
        let requests = [request("A-App"), Request { id: "A-Lib".into(), version: Some("1.0.0".into()) }];
        let result = resolve(&catalog, &Lock::default(), &requests).unwrap();
        assert!(versions(&result).contains(&"A-Lib@1.0.0".to_string()));
    }

    #[test]
    fn warns_about_missing_deprecated_and_unavailable_versions() {
        let catalog = base()
            .add("A-App", &[("1.0.0", &["A-Gone-1.0.0", "A-Lib-9.9.9"])])
            .add("A-Lib", &[("1.0.0", &[])])
            .deprecate("A-Lib");
        let result = resolve(&catalog, &Lock::default(), &[request("A-App")]).unwrap();
        assert!(result.warnings.contains(&Warning::MissingPackage { id: "A-Gone".into(), required_by: Some("A-App".into()) }));
        assert!(result.warnings.contains(&Warning::VersionUnavailable {
            id: "A-Lib".into(),
            requested: "9.9.9".into(),
            using: "1.0.0".into()
        }));
        assert!(result.warnings.contains(&Warning::Deprecated { id: "A-Lib".into() }));
    }

    #[test]
    fn warns_about_requested_packages_that_do_not_exist() {
        let requests = [Request { id: "Nobody-Missing".into(), version: Some("1.0.0".into()) }, request("Nobody-AlsoMissing")];
        let result = resolve(&base(), &Lock::default(), &requests).unwrap();
        assert!(result.warnings.contains(&Warning::MissingPackage { id: "Nobody-Missing".into(), required_by: None }));
        assert!(result.warnings.contains(&Warning::MissingPackage { id: "Nobody-AlsoMissing".into(), required_by: None }));
        assert_eq!(versions(&result), ["BepInEx-BepInExPack@5.4.2100"]);
    }

    #[test]
    fn unlisted_installed_mods_are_kept() {
        let current = Lock::from_mods(vec![LockedMod {
            id: "A-Removed".into(),
            version: "1.0.0".into(),
            sha256: "abc".into(),
            enabled: true,
        }]);
        let result = resolve(&base(), &current, &[]).unwrap();
        assert_eq!(result.unlisted, ["A-Removed"]);
    }
}
