use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::AppResult;
use crate::fsutil::write_atomic;
use crate::thunderstore::listing::COMMUNITY;

pub const LOCK_FILE: &str = "profile.lock.json";
const SCHEMA: u32 = 1;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockedMod {
    pub id: String,
    pub version: String,
    pub sha256: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lock {
    pub schema: u32,
    pub community: String,
    pub mods: Vec<LockedMod>,
    pub hash: String,
}

impl Default for Lock {
    fn default() -> Self {
        Self::from_mods(Vec::new())
    }
}

impl Lock {
    pub fn from_mods(mut mods: Vec<LockedMod>) -> Self {
        mods.sort_by(|a, b| a.id.to_lowercase().cmp(&b.id.to_lowercase()));
        mods.dedup_by(|a, b| a.id.eq_ignore_ascii_case(&b.id));
        let hash = hash_mods(&mods);
        Self { schema: SCHEMA, community: COMMUNITY.to_string(), mods, hash }
    }

    pub fn get(&self, id: &str) -> Option<&LockedMod> {
        self.mods.iter().find(|m| m.id.eq_ignore_ascii_case(id))
    }

    pub fn read(profile_dir: &Path) -> AppResult<Self> {
        let path = profile_dir.join(LOCK_FILE);
        if !path.exists() {
            return Ok(Self::default());
        }
        let stored: Self = serde_json::from_slice(&std::fs::read(path)?)?;
        Ok(Self::from_mods(stored.mods))
    }

    pub fn write(&self, profile_dir: &Path) -> AppResult<()> {
        write_atomic(&profile_dir.join(LOCK_FILE), &serde_json::to_vec_pretty(self)?)
    }
}

/// Archive hashes are left out on purpose: the same id@version is the same build for every player,
/// and the server can recompute this from plain text.
pub fn hash_mods(mods: &[LockedMod]) -> String {
    let mut hasher = Sha256::new();
    for m in mods {
        hasher.update(format!("{}@{}:{}\n", m.id.to_lowercase(), m.version, if m.enabled { 1 } else { 0 }));
    }
    hex::encode(hasher.finalize())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionChange {
    pub id: String,
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Toggle {
    pub id: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LockDiff {
    pub added: Vec<LockedMod>,
    pub removed: Vec<LockedMod>,
    pub updated: Vec<VersionChange>,
    pub toggled: Vec<Toggle>,
}

impl LockDiff {
    pub fn is_empty(&self) -> bool {
        self.added.is_empty() && self.removed.is_empty() && self.updated.is_empty() && self.toggled.is_empty()
    }
}

pub fn diff(from: &Lock, to: &Lock) -> LockDiff {
    let index = |lock: &Lock| -> BTreeMap<String, LockedMod> {
        lock.mods.iter().map(|m| (m.id.to_lowercase(), m.clone())).collect()
    };
    let before = index(from);
    let after = index(to);
    let mut result = LockDiff::default();

    for (key, new) in &after {
        let Some(old) = before.get(key) else {
            result.added.push(new.clone());
            continue;
        };
        if old.version != new.version {
            result.updated.push(VersionChange { id: new.id.clone(), from: old.version.clone(), to: new.version.clone() });
        }
        if old.enabled != new.enabled {
            result.toggled.push(Toggle { id: new.id.clone(), enabled: new.enabled });
        }
    }
    result.removed = before.iter().filter(|(key, _)| !after.contains_key(*key)).map(|(_, m)| m.clone()).collect();
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn locked(id: &str, version: &str, enabled: bool) -> LockedMod {
        LockedMod { id: id.into(), version: version.into(), sha256: format!("sha-{id}-{version}"), enabled }
    }

    #[test]
    fn hash_ignores_order_and_archive_hash() {
        let a = Lock::from_mods(vec![locked("B-Two", "1.0.0", true), locked("A-One", "2.0.0", true)]);
        let mut shuffled = vec![locked("A-One", "2.0.0", true), locked("B-Two", "1.0.0", true)];
        shuffled[0].sha256 = "different".into();
        assert_eq!(a.hash, Lock::from_mods(shuffled).hash);
        assert_eq!(a.mods[0].id, "A-One");
    }

    #[test]
    fn hash_changes_with_version_or_enabled_state() {
        let base = Lock::from_mods(vec![locked("A-One", "1.0.0", true)]);
        assert_ne!(base.hash, Lock::from_mods(vec![locked("A-One", "1.0.1", true)]).hash);
        assert_ne!(base.hash, Lock::from_mods(vec![locked("A-One", "1.0.0", false)]).hash);
    }

    #[test]
    fn diff_reports_every_kind_of_change() {
        let from = Lock::from_mods(vec![
            locked("A-Kept", "1.0.0", true),
            locked("A-Updated", "1.0.0", true),
            locked("A-Removed", "1.0.0", true),
            locked("A-Toggled", "1.0.0", true),
        ]);
        let to = Lock::from_mods(vec![
            locked("A-Kept", "1.0.0", true),
            locked("a-updated", "1.2.0", true),
            locked("A-Toggled", "1.0.0", false),
            locked("A-Added", "3.0.0", true),
        ]);

        let result = diff(&from, &to);
        assert_eq!(result.added.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["A-Added"]);
        assert_eq!(result.removed.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["A-Removed"]);
        assert_eq!(result.updated, [VersionChange { id: "a-updated".into(), from: "1.0.0".into(), to: "1.2.0".into() }]);
        assert_eq!(result.toggled, [Toggle { id: "A-Toggled".into(), enabled: false }]);
        assert!(diff(&to, &to).is_empty());
    }

    #[test]
    fn roundtrips_through_disk() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(Lock::read(dir.path()).unwrap(), Lock::default());
        let lock = Lock::from_mods(vec![locked("A-One", "1.0.0", true)]);
        lock.write(dir.path()).unwrap();
        assert_eq!(Lock::read(dir.path()).unwrap(), lock);
    }
}
