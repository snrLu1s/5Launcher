//! Integrity checks, repair and backups for the two database files (see `db.rs`).

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use rusqlite::Connection;

use crate::db::RepairNotice;
use crate::error::{AppError, AppResult};

/// One backup a day, the last five kept.
const BACKUP_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
const BACKUPS_KEPT: usize = 5;
/// Tables of launcher.db worth carrying over from a damaged file.
const KEEP: &[&str] = &["settings", "profiles"];

fn sidecars(path: &Path) -> [PathBuf; 2] {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    [path.with_file_name(format!("{name}-wal")), path.with_file_name(format!("{name}-shm"))]
}

/// Anything that cannot even be opened counts as damaged. `thorough` runs `integrity_check`, which
/// also matches every index against its table: `quick_check` skips that, and an index that
/// disagrees with its table was exactly how the settings table broke. It costs milliseconds on the
/// small launcher.db; the large cache.db gets the quick check.
pub fn healthy(path: &Path, thorough: bool) -> bool {
    let Ok(conn) = crate::db::open_existing(path) else { return false };
    let check = if thorough { "PRAGMA integrity_check" } else { "PRAGMA quick_check" };
    match conn.query_row(check, [], |row| row.get::<_, String>(0)) {
        Ok(result) if result == "ok" => true,
        Ok(result) => {
            tracing::warn!(file = %path.display(), %result, "database failed its integrity check");
            false
        }
        Err(err) => {
            tracing::warn!(file = %path.display(), %err, "database could not be checked");
            false
        }
    }
}

pub fn remove_with_sidecars(path: &Path) -> AppResult<()> {
    if path.exists() {
        fs::remove_file(path)?;
    }
    for sidecar in sidecars(path) {
        let _ = fs::remove_file(sidecar);
    }
    Ok(())
}

fn move_with_sidecars(from: &Path, to: &Path) -> AppResult<()> {
    fs::rename(from, to)?;
    for (old, new) in sidecars(from).into_iter().zip(sidecars(to)) {
        if old.exists() {
            let _ = fs::rename(old, new);
        }
    }
    Ok(())
}

fn count(conn: &Connection, table: &str) -> usize {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get::<_, i64>(0)).unwrap_or(0) as usize
}

/// Builds a new launcher.db from whatever rows of the damaged one can still be read. If no profile
/// survives but a backup exists, the newest backup is used instead. The damaged file is kept next
/// to it as `launcher.db.corrupt-<date>`.
pub fn repair_launcher(
    path: &Path,
    backups: &Path,
    migrate: impl Fn(&mut Connection) -> AppResult<()>,
) -> AppResult<RepairNotice> {
    let fresh = path.with_extension("db.rebuild");
    remove_with_sidecars(&fresh)?;
    let (mut profiles, mut settings);
    {
        let mut conn = Connection::open(&fresh)?;
        migrate(&mut conn)?;
        if conn.execute("ATTACH DATABASE ?1 AS old", [path.to_string_lossy()]).is_ok() {
            for table in KEEP {
                // Read through the table itself. The WHERE clause matters: without it SQLite copies a
                // same-shaped table by moving its index entries over verbatim, damage included.
                let copied = conn.execute(&format!("INSERT OR IGNORE INTO main.{table} SELECT * FROM old.{table} NOT INDEXED WHERE 1"), []);
                if let Err(err) = copied {
                    tracing::warn!(table, %err, "could not read a table from the damaged launcher.db");
                }
            }
            let _ = conn.execute("DETACH DATABASE old", []);
        }
        profiles = count(&conn, "profiles");
        settings = count(&conn, "settings");
    }

    let mut from_backup = false;
    if profiles == 0 {
        if let Some(backup) = newest_backup(backups) {
            fs::copy(&backup, &fresh)?;
            let conn = Connection::open(&fresh)?;
            profiles = count(&conn, "profiles");
            settings = count(&conn, "settings");
            from_backup = true;
        }
    }

    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let kept = path.with_file_name(format!("launcher.db.corrupt-{stamp}"));
    move_with_sidecars(path, &kept)?;
    fs::rename(&fresh, path)?;
    tracing::error!(kept = %kept.display(), profiles, settings, from_backup, "repaired launcher.db");
    Ok(RepairNotice { profiles, settings, from_backup, kept_as: kept.to_string_lossy().into_owned() })
}

fn backups_newest_first(dir: &Path) -> Vec<(PathBuf, SystemTime)> {
    let mut files: Vec<(PathBuf, SystemTime)> = fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.extension().is_some_and(|ext| ext == "db"))
                .filter_map(|path| Some((path.clone(), path.metadata().ok()?.modified().ok()?)))
                .collect()
        })
        .unwrap_or_default();
    files.sort_by(|a, b| b.1.cmp(&a.1));
    files
}

fn newest_backup(dir: &Path) -> Option<PathBuf> {
    backups_newest_first(dir).into_iter().map(|(path, _)| path).find(|path| healthy(path, true))
}

/// `VACUUM INTO` writes a consistent, compact copy even while the app is using the file.
pub fn daily_backup(conn: &Connection, dir: &Path) -> AppResult<()> {
    fs::create_dir_all(dir)?;
    let recent = backups_newest_first(dir).first().is_some_and(|(_, at)| at.elapsed().unwrap_or_default() < BACKUP_EVERY);
    if !recent {
        let target = dir.join(format!("launcher-{}.db", chrono::Local::now().format("%Y%m%d-%H%M%S")));
        conn.execute("VACUUM main INTO ?1", [target.to_string_lossy()])
            .map_err(|err| AppError::Other(format!("backup failed: {err}")))?;
    }
    for (old, _) in backups_newest_first(dir).into_iter().skip(BACKUPS_KEPT) {
        let _ = fs::remove_file(old);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{Db, DbFiles};
    use std::io::{Seek, SeekFrom, Write};

    fn files(dir: &Path) -> DbFiles {
        DbFiles { launcher: dir.join("launcher.db"), cache: dir.join("cache.db"), backups: dir.join("backups") }
    }

    /// Overwrites a stretch of the file past the header with junk, the way a torn write would.
    fn damage(path: &Path) {
        let mut file = fs::OpenOptions::new().write(true).open(path).unwrap();
        let length = file.metadata().unwrap().len();
        file.seek(SeekFrom::Start(4096.min(length / 2))).unwrap();
        file.write_all(&vec![0xA5; 8192]).unwrap();
    }

    /// Moves everything from the WAL into the main file, so damaging the file really damages data.
    fn settle(db: Db) {
        db.conn().query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
        db.conn().query_row("PRAGMA cache.wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
    }

    #[test]
    fn a_damaged_cache_is_rebuilt_quietly() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        let db = Db::open(&files).unwrap();
        db.set_setting("game_dir", "C:/LC").unwrap();
        db.set_setting("listing_hash", "old").unwrap();
        for i in 0..2000 {
            db.conn()
                .execute("INSERT INTO packages VALUES (?1,'A','N','d','','','[]',1,10,'2026',0,0,0,'1.0.0',x'00')", [format!("A-Mod{i}")])
                .unwrap();
        }
        settle(db);
        damage(&files.cache);
        assert!(!healthy(&files.cache, false));

        let db = Db::open(&files).unwrap();
        assert!(healthy(&files.cache, false));
        assert_eq!(db.conn().query_row("SELECT COUNT(*) FROM packages", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        assert_eq!(db.setting("game_dir").unwrap().as_deref(), Some("C:/LC"));
        assert_eq!(db.setting("listing_hash").unwrap(), None, "the listing must download again");
        assert!(db.notice.lock().unwrap().is_none(), "nothing to tell the user");
    }

    #[test]
    fn a_damaged_launcher_db_is_kept_aside_and_restored() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        let db = Db::open(&files).unwrap();
        db.conn().execute("INSERT INTO profiles (id, name, created_at) VALUES ('p1', 'Default', 0)", []).unwrap();
        // Tomorrow's start takes the next backup; do it now, with the profile in it.
        for (old, _) in backups_newest_first(&files.backups) {
            fs::remove_file(old).unwrap();
        }
        daily_backup(&db.conn(), &files.backups).unwrap();
        for i in 0..400 {
            db.set_setting(&format!("filler{i}"), &"x".repeat(200)).unwrap();
        }
        settle(db);
        damage(&files.launcher);
        assert!(!healthy(&files.launcher, true));

        let db = Db::open(&files).unwrap();
        let notice = db.notice.lock().unwrap().clone().expect("the user is told");
        assert!(Path::new(&notice.kept_as).exists(), "the damaged file is kept");
        assert!(notice.kept_as.contains("launcher.db.corrupt-"));
        assert!(healthy(&files.launcher, true));
        let name: String = db.conn().query_row("SELECT name FROM profiles WHERE id = 'p1'", [], |r| r.get(0)).unwrap();
        assert_eq!(name, "Default");
    }

    /// The damage seen in the wild: the table is readable, but its index still lists a key the table
    /// no longer has. Made by hiding the index from SQLite while a row is deleted.
    #[test]
    fn a_launcher_db_with_a_stray_index_is_rebuilt_clean() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        let db = Db::open(&files).unwrap();
        db.set_setting("game_dir", "C:/LC").unwrap();
        db.set_setting("gone", "1").unwrap();
        db.conn().execute("INSERT INTO profiles (id, name, created_at) VALUES ('p1', 'Default', 0)", []).unwrap();
        settle(db);
        let (sql, root): (String, i64) = {
            let conn = Connection::open(&files.launcher).unwrap();
            let sql = conn.query_row("SELECT sql FROM sqlite_master WHERE name = 'settings'", [], |r| r.get(0)).unwrap();
            let root = conn.query_row("SELECT rootpage FROM sqlite_master WHERE name = 'sqlite_autoindex_settings_1'", [], |r| r.get(0)).unwrap();
            conn.execute_batch(
                "PRAGMA writable_schema = ON;
                 UPDATE sqlite_master SET sql = 'CREATE TABLE settings (key TEXT, value TEXT NOT NULL)' WHERE name = 'settings';
                 DELETE FROM sqlite_master WHERE name = 'sqlite_autoindex_settings_1';",
            )
            .unwrap();
            (sql, root)
        };
        Connection::open(&files.launcher).unwrap().execute("DELETE FROM settings WHERE key = 'gone'", []).unwrap();
        {
            let conn = Connection::open(&files.launcher).unwrap();
            conn.execute_batch("PRAGMA writable_schema = ON;").unwrap();
            conn.execute("UPDATE sqlite_master SET sql = ?1 WHERE name = 'settings'", [&sql]).unwrap();
            conn.execute("INSERT INTO sqlite_master VALUES ('index', 'sqlite_autoindex_settings_1', 'settings', ?1, NULL)", [root]).unwrap();
        }
        assert!(!healthy(&files.launcher, true));

        let db = Db::open(&files).unwrap();
        assert!(db.notice.lock().unwrap().is_some());
        assert!(healthy(&files.launcher, true), "the rebuilt file must not inherit the broken index");
        assert_eq!(db.setting("game_dir").unwrap().as_deref(), Some("C:/LC"));
    }

    #[test]
    fn keeps_five_daily_backups() {
        let dir = tempfile::tempdir().unwrap();
        let backups = dir.path().join("backups");
        fs::create_dir_all(&backups).unwrap();
        for i in 0..7 {
            let file = backups.join(format!("launcher-old{i}.db"));
            fs::write(&file, b"x").unwrap();
            let at = SystemTime::now() - Duration::from_secs(3 * 24 * 3600 + i * 3600);
            fs::File::options().write(true).open(&file).unwrap().set_modified(at).unwrap();
        }
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE t (x); INSERT INTO t VALUES (1);").unwrap();
        daily_backup(&conn, &backups).unwrap();
        assert_eq!(backups_newest_first(&backups).len(), BACKUPS_KEPT);
    }

    /// Run as a child by `killing_mid_refresh_leaves_both_files_usable`: writes listing chunks to
    /// cache.db in a loop until the parent kills the process.
    #[test]
    #[ignore = "helper process for the kill test"]
    fn child_writes_listing_until_killed() {
        let Some(dir) = std::env::var_os("FIVELAUNCHER_KILL_TEST_DIR") else { return };
        let files = files(Path::new(&dir));
        let db = Db::open(&files).unwrap();
        db.set_setting("game_dir", "C:/LC").unwrap();
        drop(db);
        let mut round = 0u64;
        loop {
            crate::thunderstore::listing::tests::test_store_round(&files.cache, round);
            round += 1;
        }
    }

    #[test]
    fn killing_mid_refresh_leaves_both_files_usable() {
        let dir = tempfile::tempdir().unwrap();
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "db_repair::tests::child_writes_listing_until_killed", "--nocapture"])
            .env("FIVELAUNCHER_KILL_TEST_DIR", dir.path())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        // Let it get well into writing, then pull the plug the hard way.
        std::thread::sleep(Duration::from_millis(2500));
        child.kill().unwrap();
        child.wait().unwrap();

        let files = files(dir.path());
        assert!(healthy(&files.launcher, true), "launcher.db survives");
        assert!(healthy(&files.cache, false), "cache.db survives");
        let db = Db::open(&files).unwrap();
        assert_eq!(db.setting("game_dir").unwrap().as_deref(), Some("C:/LC"));
        assert!(db.notice.lock().unwrap().is_none());
        crate::thunderstore::listing::tests::test_store_round(&files.cache, 9_999);
        let found = crate::thunderstore::listing::search(
            &db.conn(),
            &crate::thunderstore::listing::SearchQuery { text: "round9999x39".into(), limit: 5, ..Default::default() },
        )
        .unwrap();
        assert_eq!(found.total, 1);
    }
}
