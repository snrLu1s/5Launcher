use std::path::Path;
use std::ops::Deref;
use std::sync::{Mutex, MutexGuard};
use std::thread::{self, ThreadId};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension};

use crate::error::{AppError, AppResult};

const MIGRATIONS: &[&str] = &[r#"
CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE profiles (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at INTEGER NOT NULL
);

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
"#, r#"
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

pub struct Db {
    conn: Mutex<Connection>,
    holder: Mutex<Option<ThreadId>>,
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

impl Db {
    /// Opens the database and heals a damaged listing: first by rebuilding the search index, and if
    /// the damage goes deeper, by moving profiles and settings into a fresh file (the listing is a
    /// cache and downloads again).
    pub fn open(path: &Path) -> AppResult<Self> {
        match Self::open_checked(path) {
            Ok(Some(db)) => return Ok(db),
            Ok(None) => {}
            Err(AppError::Db(err)) if is_damage(&err) => tracing::error!(%err, "database is damaged"),
            Err(err) => return Err(err),
        }
        let kept = crate::db_repair::salvage(path, migrate)?;
        tracing::warn!(kept = %kept.display(), "rebuilt the database; profiles and settings were carried over");
        Self::init(Connection::open(path)?)
    }

    fn open_checked(path: &Path) -> AppResult<Option<Self>> {
        let db = Self::init(Connection::open(path)?)?;
        let healthy = {
            let conn = db.conn();
            crate::db_repair::listing_readable(&conn) || {
                tracing::warn!("the mod listing cannot be read; rebuilding its search index");
                crate::db_repair::rebuild_search(&conn).is_ok() && crate::db_repair::listing_readable(&conn)
            }
        };
        Ok(healthy.then_some(db))
    }

    #[cfg(test)]
    pub fn in_memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> AppResult<Self> {
        // Only takes effect on a brand new file; lets a listing refresh hand freed pages back to the OS.
        conn.pragma_update(None, "auto_vacuum", "INCREMENTAL")?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        // The listing refresh writes on its own connection; short waits for it beat "database is locked".
        conn.busy_timeout(Duration::from_secs(15))?;
        migrate(&mut conn)?;
        Ok(Self { conn: Mutex::new(conn), holder: Mutex::new(None) })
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

fn migrate(conn: &mut Connection) -> AppResult<()> {
    let current: usize = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", index + 1)?;
        tx.commit()?;
    }
    Ok(())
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

fn is_damage(err: &rusqlite::Error) -> bool {
    matches!(
        err.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
    ) || err.to_string().contains("vtable constructor failed")
}

#[cfg(test)]
pub fn migrate_for_repair(conn: &mut Connection) -> AppResult<()> {
    migrate(conn)
}
