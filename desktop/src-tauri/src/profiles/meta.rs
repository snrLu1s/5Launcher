use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::fsutil::write_atomic;
use crate::install::health::Side;

const META_FILE: &str = "profile.meta.json";

/// Per-profile choices that are not part of the build itself.
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProfileMeta {
    /// Manual overrides of who needs a mod; keys are lowercase package ids.
    pub sides: BTreeMap<String, Side>,
    /// Config files (relative to `BepInEx/config`) that never leave or get overwritten by group sync.
    pub local_files: BTreeSet<String>,
    /// Single settings kept local, e.g. graphics, audio or key binds.
    pub local_keys: BTreeSet<LocalKey>,
    pub group: Option<GroupLink>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalKey {
    pub path: String,
    pub section: String,
    pub key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupLink {
    pub group_id: String,
    /// The group revision this profile last matched; 0 means it never synced.
    pub applied_rev: i64,
}

impl ProfileMeta {
    pub fn read(profile_dir: &Path) -> AppResult<Self> {
        match std::fs::read(profile_dir.join(META_FILE)) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(err) => Err(err.into()),
        }
    }

    pub fn write(&self, profile_dir: &Path) -> AppResult<()> {
        write_atomic(&profile_dir.join(META_FILE), &serde_json::to_vec_pretty(self)?)
    }

    pub fn side_override(&self, id: &str) -> Option<Side> {
        self.sides.get(&id.to_lowercase()).copied()
    }

    pub fn set_side(&mut self, id: &str, side: Option<Side>) {
        match side {
            Some(side) => self.sides.insert(id.to_lowercase(), side),
            None => self.sides.remove(&id.to_lowercase()),
        };
    }
}
