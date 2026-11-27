//! Self-healing for the database. The Thunderstore listing is only a cache, so when its tables are
//! damaged they can be rebuilt or thrown away; profiles, settings and the archive index are what
//! must survive.

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::error::AppResult;

const FTS_SQL: &str = "CREATE VIRTUAL TABLE packages_fts USING fts5(
    full_name UNINDEXED, name, owner, description,
    tokenize = 'trigram'
)";

/// Tables worth carrying over into a fresh file; everything else is re-downloaded.
const KEEP: &[&str] = &["settings", "profiles", "archives"];

/// Reads a row from each listing table. A broken FTS5 table fails here with
/// "vtable constructor failed", a damaged page with "database disk image is malformed".
pub fn listing_readable(conn: &Connection) -> bool {
    let probe = |sql: &str| conn.query_row(sql, [], |_| Ok(())).map(|_| ()).or_else(|err| match err {
        rusqlite::Error::QueryReturnedNoRows => Ok(()),
        other => Err(other),
    });
    probe("SELECT full_name FROM packages LIMIT 1").is_ok()
        && probe("SELECT full_name FROM packages_fts LIMIT 1").is_ok()
        && probe("SELECT full_name FROM packages_fts WHERE packages_fts MATCH '\"com\"' LIMIT 1").is_ok()
}

/// Drops the search index (and any half-built staging tables) and rebuilds it from `packages`.
pub fn rebuild_search(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(&format!(
        "BEGIN;
         DROP TABLE IF EXISTS packages_fts_next;
         DROP TABLE IF EXISTS packages_next;
         DROP TABLE IF EXISTS packages_fts;
         {FTS_SQL};
         INSERT INTO packages_fts (full_name, name, owner, description)
             SELECT full_name, name, owner, description FROM packages;
         COMMIT;"
    ))?;
    Ok(())
}

fn sidecars(path: &Path) -> [PathBuf; 2] {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    [path.with_file_name(format!("{name}-wal")), path.with_file_name(format!("{name}-shm"))]
}

/// Moves what matters into a new file next to the damaged one and swaps them. The damaged file is
/// kept as `launcher.db.damaged` rather than deleted. Returns the path it was kept at.
pub fn salvage(path: &Path, migrate: impl Fn(&mut Connection) -> AppResult<()>) -> AppResult<PathBuf> {
    let fresh = path.with_extension("db.rebuild");
    let _ = fs::remove_file(&fresh);
    {
        let mut conn = Connection::open(&fresh)?;
        conn.pragma_update(None, "auto_vacuum", "INCREMENTAL")?;
        migrate(&mut conn)?;
        conn.execute("ATTACH DATABASE ?1 AS old", [path.to_string_lossy()])?;
        for table in KEEP {
            // Best effort per table: a damaged settings table should not cost the profiles.
            if let Err(err) = conn.execute(&format!("INSERT OR IGNORE INTO main.{table} SELECT * FROM old.{table}"), []) {
                tracing::warn!(table, %err, "could not carry a table over to the rebuilt database");
            }
        }
        // The listing starts empty, so the next refresh must download it again.
        conn.execute("DELETE FROM main.settings WHERE key IN ('listing_hash', 'listing_count', 'listing_updated_at')", [])?;
        conn.execute("DETACH DATABASE old", [])?;
    }
    let damaged = path.with_extension("db.damaged");
    let _ = fs::remove_file(&damaged);
    fs::rename(path, &damaged)?;
    for sidecar in sidecars(path) {
        let _ = fs::remove_file(sidecar);
    }
    fs::rename(&fresh, path)?;
    Ok(damaged)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    #[test]
    fn rebuilds_a_broken_search_index() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("launcher.db");
        {
            let db = Db::open(&path).unwrap();
            let conn = db.conn();
            conn.execute_batch(
                "INSERT INTO packages VALUES ('A-MoreCompany','A','MoreCompany','more players','','','[]',1,10,'2026',0,0,0,'1.0.0',x'');
                 INSERT INTO packages_fts (full_name, name, owner, description) VALUES ('A-MoreCompany','MoreCompany','A','more players');
                 INSERT INTO settings VALUES ('game_dir', 'C:/LC');",
            )
            .unwrap();
            // What the user saw: a damaged FTS5 shadow table, so the index cannot be constructed.
            conn.execute_batch("PRAGMA writable_schema = ON; DELETE FROM sqlite_master WHERE name = 'packages_fts_config'; PRAGMA writable_schema = OFF;").unwrap();
        }
        assert!(!listing_readable(&Connection::open(&path).unwrap()));
        // Rebuilt in place or moved to a fresh file: either way it opens, search works, settings survive.
        let db = Db::open(&path).unwrap();
        assert!(listing_readable(&db.conn()));
        assert_eq!(db.setting("game_dir").unwrap().as_deref(), Some("C:/LC"));
    }

    #[test]
    fn salvage_keeps_profiles_and_settings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("launcher.db");
        {
            let db = Db::open(&path).unwrap();
            db.set_setting("game_dir", "C:/LC").unwrap();
            db.set_setting("listing_hash", "old").unwrap();
        }
        let kept = salvage(&path, |conn| crate::db::migrate_for_repair(conn)).unwrap();
        assert!(kept.exists());
        let db = Db::open(&path).unwrap();
        assert_eq!(db.setting("game_dir").unwrap().as_deref(), Some("C:/LC"));
        assert_eq!(db.setting("listing_hash").unwrap(), None);
    }
}
