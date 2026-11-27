use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct AppPaths {
    pub root: PathBuf,
}

impl AppPaths {
    pub fn new(root: PathBuf) -> std::io::Result<Self> {
        let paths = Self { root };
        for dir in [paths.archives(), paths.extracted(), paths.profiles(), paths.logs(), paths.temp()] {
            std::fs::create_dir_all(dir)?;
        }
        Ok(paths)
    }

    pub fn database(&self) -> PathBuf {
        self.root.join("launcher.db")
    }

    /// The throwaway half: listing, search index, download history, archive index.
    pub fn cache_database(&self) -> PathBuf {
        self.root.join("cache.db")
    }

    pub fn db_files(&self) -> crate::db::DbFiles {
        crate::db::DbFiles { launcher: self.database(), cache: self.cache_database(), backups: self.root.join("backups") }
    }

    pub fn archives(&self) -> PathBuf {
        self.root.join("cache").join("archives")
    }

    pub fn extracted(&self) -> PathBuf {
        self.root.join("cache").join("extracted")
    }

    pub fn profiles(&self) -> PathBuf {
        self.root.join("profiles")
    }

    pub fn profile(&self, id: &str) -> PathBuf {
        self.profiles().join(id)
    }

    pub fn logs(&self) -> PathBuf {
        self.root.join("logs")
    }

    /// Kept on the same volume as the profiles so staged folders can be renamed into place.
    pub fn temp(&self) -> PathBuf {
        self.root.join("tmp")
    }

    pub fn archive_for(&self, sha256: &str) -> PathBuf {
        self.archives().join(format!("{sha256}.zip"))
    }

    pub fn extracted_for(&self, sha256: &str) -> PathBuf {
        self.extracted().join(sha256)
    }
}
