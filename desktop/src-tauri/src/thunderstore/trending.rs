//! Thunderstore only reports all-time download counts, so "popular this week" is computed from
//! our own snapshots: one row per package and day, and only when its count changed.

use rusqlite::{params, Connection};

use crate::error::AppResult;

pub const WEEK: i64 = 7;
pub const MONTH: i64 = 30;
/// A month of history plus the day the month is measured from.
const KEEP_DAYS: i64 = MONTH + 1;

pub fn today() -> i64 {
    chrono::Utc::now().timestamp().div_euclid(86_400)
}

/// Stores today's counts for the packages whose count moved since their last snapshot,
/// then drops what the longest period no longer needs.
pub fn record(conn: &Connection, day: i64) -> AppResult<()> {
    conn.execute("INSERT OR IGNORE INTO history_names (name) SELECT full_name FROM packages", [])?;
    conn.execute(
        "INSERT INTO download_history (pkg, day, downloads)
         SELECT n.id, ?1, p.downloads FROM packages p JOIN history_names n ON n.name = p.full_name
         WHERE p.downloads IS NOT (SELECT h.downloads FROM download_history h WHERE h.pkg = n.id ORDER BY h.day DESC LIMIT 1)
         ON CONFLICT (pkg, day) DO UPDATE SET downloads = excluded.downloads",
        params![day],
    )?;
    prune(conn, day)
}

fn prune(conn: &Connection, day: i64) -> AppResult<()> {
    let keep_from = day - KEEP_DAYS;
    // The newest row before the window is the package's count on the window's first day: keep it.
    conn.execute(
        "DELETE FROM download_history WHERE day < ?1
         AND day < (SELECT MAX(h.day) FROM download_history h WHERE h.pkg = download_history.pkg AND h.day < ?1)",
        params![keep_from],
    )?;
    conn.execute_batch(
        "DELETE FROM history_names WHERE name NOT IN (SELECT full_name FROM packages);
         DELETE FROM download_history WHERE pkg NOT IN (SELECT id FROM history_names);",
    )?;
    Ok(())
}

/// History is usable for a period once it reaches back that far.
pub fn covers(conn: &Connection, day: i64, period: i64) -> AppResult<bool> {
    let first: Option<i64> = conn.query_row("SELECT MIN(day) FROM download_history", [], |row| row.get(0))?;
    Ok(first.is_some_and(|first| first <= day - period))
}

/// SQL for a package's downloads gained since day `cut`. A package with no snapshot that old appeared
/// later, so everything it has counts as growth.
pub fn growth_sql(cut: i64) -> String {
    format!(
        "p.downloads - COALESCE((SELECT h.downloads FROM history_names n JOIN download_history h ON h.pkg = n.id
         WHERE n.name = p.full_name AND h.day <= {cut} ORDER BY h.day DESC LIMIT 1), 0)"
    )
}

/// ISO date `period` days before `day`, comparable with Thunderstore's `date_updated` strings.
pub fn iso_days_ago(day: i64, period: i64) -> String {
    chrono::DateTime::from_timestamp((day - period) * 86_400, 0).unwrap_or_default().format("%Y-%m-%dT%H:%M:%S").to_string()
}
