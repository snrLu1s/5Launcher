//! Two SQLite files with different stakes:
//!   launcher.db  profiles and settings: small, rarely written, by this one connection only;
//!   cache.db     Thunderstore listing, search index, download history, archive index: large,
//!                rewritten by every listing refresh, and safe to throw away.
//! The main connection attaches cache.db as `cache`, so unqualified table names resolve to
//! whichever file holds them and callers do not care where a table lives.

use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::thread::{self, ThreadId};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;

use crate::error::AppResult;

/// launcher.db. Versions 1 and 2 are the old single-file layout and stay as they were, so existing
/// files upgrade in order; version 3 moves the cache tables out (see `split_old_layout`).
const LAUNCHER_MIGRATIONS: &[&str] = &[
    r#"
CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE profiles (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at INTEGER NOT NULL
);
"#,
    "",
    r#"
DROP TABLE IF EXISTS packages_fts_next;
DROP TABLE IF EXISTS packages_next;
DROP TABLE IF EXISTS packages_fts;
DROP TABLE IF EXISTS packages;
DROP TABLE IF EXISTS download_history;
DROP TABLE IF EXISTS history_names;
DROP TABLE IF EXISTS archives;
"#,
    r#"
CREATE TABLE playtime (
    profile_id  TEXT PRIMARY KEY,
    seconds     INTEGER NOT NULL DEFAULT 0,
    together    INTEGER NOT NULL DEFAULT 0,
    last_played INTEGER,
    crashed     INTEGER NOT NULL DEFAULT 0
);
"#,
];

const CACHE_MIGRATIONS: &[&str] = &[r#"
CREATE TABLE packages (
    full_name    TEXT PRIMARY KEY,
    owner        TEXT NOT NULL,
    name         TEXT NOT NULL,
    description  TEXT NOT NULL,
    icon         TEXT NOT NULL,
    package_url  TEXT NOT NULL,
    categories   TEXT NOT NULL,
    rating       INTEGER NOT NULL,
    downloads    INTEGER NOT NULL,
    date_updated TEXT NOT NULL,
    is_pinned    INTEGER NOT NULL,
    is_deprecated INTEGER NOT NULL,
    is_nsfw      INTEGER NOT NULL,
    latest       TEXT NOT NULL,
    versions     BLOB NOT NULL
);

CREATE VIRTUAL TABLE packages_fts USING fts5(
    full_name UNINDEXED, name, owner, description,
    tokenize = 'trigram'
);

CREATE TABLE archives (
    sha256       TEXT PRIMARY KEY,
    full_name    TEXT NOT NULL,
    version      TEXT NOT NULL,
    size         INTEGER NOT NULL,
    downloaded_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX archives_by_version ON archives(full_name, version);

CREATE TABLE history_names (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);
CREATE TABLE download_history (
    pkg       INTEGER NOT NULL,
    day       INTEGER NOT NULL,
    downloads INTEGER NOT NULL,
    PRIMARY KEY (pkg, day)
) WITHOUT ROWID;
"#];

/// Settings that describe the cache; they go when the cache is rebuilt so the listing downloads again.
const CACHE_SETTINGS: &[&str] = &["listing_hash", "listing_count", "listing_updated_at"];

/// What the user should be told after launcher.db had to be repaired.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairNotice {
    pub profiles: usize,
    pub settings: usize,
    /// The repair used the daily backup because too little could be read from the damaged file.
    pub from_backup: bool,
    /// Where the damaged file was kept.
    pub kept_as: String,
}

pub struct Db {
    conn: Mutex<Connection>,
    holder: Mutex<Option<ThreadId>>,
    pub notice: Mutex<Option<RepairNotice>>,
}

/// Holding this while calling anything else that opens the database on the same thread would deadlock,
/// so `Db::conn` panics on re-entry instead of hanging the app.
pub struct ConnGuard<'a> {
    conn: MutexGuard<'a, Connection>,
    holder: &'a Mutex<Option<ThreadId>>,
}

impl Deref for ConnGuard<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        &self.conn
    }
}

impl Drop for ConnGuard<'_> {
    fn drop(&mut self) {
        *self.holder.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
}

pub struct DbFiles {
    pub launcher: PathBuf,
    pub cache: PathBuf,
    pub backups: PathBuf,
}

impl Db {
    /// Opens both files, checking each first: a damaged cache is silently rebuilt, a damaged
    /// launcher.db is repaired from what can still be read (or the daily backup) and reported.
    pub fn open(files: &DbFiles) -> AppResult<Self> {
        let mut notice = None;
        if files.launcher.exists() && !crate::db_repair::healthy(&files.launcher, true) {
            notice = Some(crate::db_repair::repair_launcher(&files.launcher, &files.backups, |conn| migrate(conn, LAUNCHER_MIGRATIONS))?);
        }
        let mut cache_reset = false;
        if files.cache.exists() && !crate::db_repair::healthy(&files.cache, false) {
            tracing::warn!("cache.db is damaged; rebuilding it");
            crate::db_repair::remove_with_sidecars(&files.cache)?;
            cache_reset = true;
        }
        prepare_cache(&files.cache)?;

        let mut conn = Connection::open(&files.launcher)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        // Small and rarely written: every commit goes to disk before it returns.
        conn.pragma_update(None, "synchronous", "FULL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.busy_timeout(Duration::from_secs(15))?;
        split_old_layout(&conn, &files.cache)?;
        migrate(&mut conn, LAUNCHER_MIGRATIONS)?;
        conn.execute("ATTACH DATABASE ?1 AS cache", [files.cache.to_string_lossy()])?;
        conn.execute_batch("PRAGMA cache.synchronous = NORMAL;")?;
        if cache_reset {
            forget_cache(&conn)?;
        }
        if let Err(err) = crate::db_repair::daily_backup(&conn, &files.backups) {
            tracing::warn!(%err, "could not back up launcher.db");
        }
        Ok(Self { conn: Mutex::new(conn), holder: Mutex::new(None), notice: Mutex::new(notice) })
    }

    #[cfg(test)]
    pub fn in_memory() -> AppResult<Self> {
        let mut conn = Connection::open_in_memory()?;
        migrate(&mut conn, LAUNCHER_MIGRATIONS)?;
        conn.execute_batch(CACHE_MIGRATIONS[0])?;
        Ok(Self { conn: Mutex::new(conn), holder: Mutex::new(None), notice: Mutex::new(None) })
    }

    pub fn conn(&self) -> ConnGuard<'_> {
        let current = thread::current().id();
        if *self.holder.lock().unwrap_or_else(|p| p.into_inner()) == Some(current) {
            panic!("database connection re-entered on the same thread");
        }
        let conn = self.conn.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        *self.holder.lock().unwrap_or_else(|p| p.into_inner()) = Some(current);
        ConnGuard { conn, holder: &self.holder }
    }

    pub fn setting(&self, key: &str) -> AppResult<Option<String>> {
        Ok(self
            .conn()
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| row.get(0))
            .optional()?)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> AppResult<()> {
        self.conn().execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [key, value],
        )?;
        Ok(())
    }

    pub fn remove_setting(&self, key: &str) -> AppResult<()> {
        self.conn().execute("DELETE FROM settings WHERE key = ?1", [key])?;
        Ok(())
    }
}

/// Opens cache.db on its own connection (the listing refresh writes through such connections too).
pub fn open_cache(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(30))?;
    Ok(conn)
}

fn prepare_cache(path: &Path) -> AppResult<()> {
    let mut conn = open_cache(path)?;
    // Only takes effect on a new file; lets a listing refresh give freed pages back to the disk.
    conn.pragma_update(None, "auto_vacuum", "INCREMENTAL")?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    migrate(&mut conn, CACHE_MIGRATIONS)
}

fn forget_cache(conn: &Connection) -> AppResult<()> {
    for key in CACHE_SETTINGS {
        conn.execute("DELETE FROM settings WHERE key = ?1", [key])?;
    }
    Ok(())
}

/// Before version 3 everything lived in launcher.db. The archive index and download history are
/// copied over so nothing has to be re-downloaded or re-learned; the listing itself is fetched again.
fn split_old_layout(conn: &Connection, cache: &Path) -> AppResult<()> {
    let version: usize = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let has_listing: bool =
        conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'archives')", [], |row| row.get(0))?;
    if version >= 3 || !has_listing {
        return Ok(());
    }
    tracing::info!("moving the cache tables out of launcher.db");
    conn.execute("ATTACH DATABASE ?1 AS cache", [cache.to_string_lossy()])?;
    for table in ["archives", "history_names", "download_history"] {
        if let Err(err) = conn.execute(&format!("INSERT OR IGNORE INTO cache.{table} SELECT * FROM main.{table}"), []) {
            tracing::warn!(table, %err, "could not carry a table over to cache.db");
        }
    }
    conn.execute("DETACH DATABASE cache", [])?;
    forget_cache(conn)?;
    Ok(())
}

fn migrate(conn: &mut Connection, migrations: &[&str]) -> AppResult<()> {
    let current: usize = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let upgraded = current < migrations.len();
    for (index, sql) in migrations.iter().enumerate().skip(current) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", index + 1)?;
        tx.commit()?;
    }
    // Dropping the old cache tables leaves launcher.db mostly empty pages; give them back once.
    if upgraded && current > 0 && current < 3 && std::ptr::eq(migrations, LAUNCHER_MIGRATIONS) {
        conn.execute_batch("VACUUM")?;
    }
    Ok(())
}

/// Read-only open that does not create the file: used for health checks.
pub(crate) fn open_existing(path: &Path) -> rusqlite::Result<Connection> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)
}

pub fn now_unix() -> i64 {
    chrono::Utc::now().timestamp()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[should_panic(expected = "re-entered")]
    fn reentering_the_connection_panics_instead_of_deadlocking() {
        let db = Db::in_memory().unwrap();
        let _held = db.conn();
        let _ = db.setting("anything");
    }

    #[test]
    fn sequential_use_from_several_threads_works() {
        let db = std::sync::Arc::new(Db::in_memory().unwrap());
        let handles: Vec<_> = (0..4)
            .map(|i| {
                let db = db.clone();
                thread::spawn(move || db.set_setting(&format!("k{i}"), "v").unwrap())
            })
            .collect();
        handles.into_iter().for_each(|h| h.join().unwrap());
        assert_eq!(db.setting("k3").unwrap().as_deref(), Some("v"));
    }
}
