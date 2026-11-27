use std::io::Read;
use std::path::Path;

use flate2::read::{DeflateDecoder, GzDecoder};
use flate2::write::DeflateEncoder;
use flate2::Compression;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use futures_util::StreamExt;

use super::trending;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::jobs::{Job, ProgressSink};

pub const COMMUNITY: &str = "lethal-company";
const INDEX_URL: &str = "https://thunderstore.io/c/lethal-company/api/v1/package-listing-index/";
const LISTING_HASH_KEY: &str = "listing_hash";
const LISTING_UPDATED_KEY: &str = "listing_updated_at";
const LISTING_COUNT_KEY: &str = "listing_count";

#[derive(Deserialize)]
struct RawPackage {
    full_name: String,
    owner: String,
    name: String,
    package_url: String,
    date_updated: String,
    rating_score: i64,
    is_pinned: bool,
    is_deprecated: bool,
    has_nsfw_content: bool,
    categories: Vec<String>,
    versions: Vec<RawVersion>,
}

#[derive(Deserialize)]
struct RawVersion {
    version_number: String,
    description: String,
    icon: String,
    dependencies: Vec<String>,
    download_url: String,
    downloads: i64,
    date_created: String,
    #[serde(default)]
    file_size: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshResult {
    pub changed: bool,
    pub packages: u64,
}

/// The index URL redirects to a content-addressed blob, so the final URL doubles as a change marker.
/// Callers must not run two refreshes at once: both would build into the same staging tables.
pub async fn refresh(http: &reqwest::Client, db_path: &Path, db: &Db, job: &Job) -> AppResult<RefreshResult> {
    job.report("index", None, 0, 0);
    let response = http.get(INDEX_URL).send().await?.error_for_status()?;
    let marker = response.url().path().to_string();
    let index_gz = response.bytes().await?;

    let known = db.setting(LISTING_HASH_KEY)?;
    let stored_count = package_count(&db.conn())?;
    let expected_count = db.setting(LISTING_COUNT_KEY)?.and_then(|value| value.parse::<u64>().ok());
    if known.as_deref() == Some(marker.as_str()) && stored_count > 0 && expected_count == Some(stored_count) {
        // Starts the download history right away after an upgrade; a no-op when nothing moved.
        let conn = db.conn();
        trending::record(&conn, trending::today())?;
        compact(&conn)?;
        return Ok(RefreshResult { changed: false, packages: stored_count });
    }

    let chunk_urls: Vec<String> = serde_json::from_slice(&gunzip(&index_gz)?)?;
    let total = chunk_urls.len() as u64;
    let requests: Vec<_> = chunk_urls.into_iter().map(|url| fetch_chunk(http.clone(), url)).collect();
    let mut downloads = futures_util::stream::iter(requests).buffer_unordered(PARALLEL_CHUNKS);

    if stored_count == 0 {
        // First run: nothing to show yet, so every chunk goes straight into the live tables and the
        // list fills up while the rest downloads. The UI sorts, so the popular mods land on top.
        let mut done = 0;
        job.report("chunks", None, 0, total);
        while let Some(chunk) = downloads.next().await {
            job.check()?;
            let chunk = chunk?;
            let db_path = db_path.to_path_buf();
            tokio::task::spawn_blocking(move || store_live(&db_path, &chunk))
                .await
                .map_err(|err| AppError::Other(err.to_string()))??;
            done += 1;
            job.report("chunks", None, done, total);
        }
    } else {
        // A listing exists: keep showing it and swap the new one in at the end, all at once.
        let mut chunks = Vec::with_capacity(total as usize);
        while let Some(chunk) = downloads.next().await {
            job.check()?;
            chunks.push(chunk?);
            job.report("download", None, chunks.len() as u64, total);
        }
        job.report("store", None, 0, total);
        let db_path = db_path.to_path_buf();
        let store_job = job.clone();
        tokio::task::spawn_blocking(move || store_chunks(&db_path, &chunks, &store_job))
            .await
            .map_err(|err| AppError::Other(err.to_string()))??;
    }

    let packages = package_count(&db.conn())?;
    db.set_setting(LISTING_HASH_KEY, &marker)?;
    db.set_setting(LISTING_COUNT_KEY, &packages.to_string())?;
    db.set_setting(LISTING_UPDATED_KEY, &crate::db::now_unix().to_string())?;
    Ok(RefreshResult { changed: true, packages })
}

/// Builds the new listing in side tables with one short transaction per chunk, then swaps them in.
/// A single long write transaction would block every other write (installs, settings) for a minute.
fn store_chunks(db_path: &Path, chunks: &[bytes::Bytes], job: &Job) -> AppResult<()> {
    let mut writer = crate::db::open_cache(db_path)?;
    create_staging_tables(&writer)?;

    let total = chunks.len() as u64;
    let mut expected = std::collections::HashSet::new();
    for (index, chunk) in chunks.iter().enumerate() {
        job.check()?;
        job.report("store", None, index as u64, total);
        let packages: Vec<RawPackage> = serde_json::from_slice(&gunzip(chunk)?)?;
        expected.extend(packages.iter().filter(|p| !p.versions.is_empty()).map(|p| p.full_name.clone()));
        let tx = writer.transaction()?;
        insert_packages(&tx, &packages, STAGING_SUFFIX)?;
        tx.commit()?;
    }
    job.check()?;

    let stored: usize = writer.query_row("SELECT COUNT(*) FROM packages_next", [], |row| row.get(0))?;
    if stored != expected.len() {
        return Err(AppError::Other(format!("Listing refresh stored {stored} of {} packages; keeping the old list", expected.len())));
    }

    let tx = writer.transaction()?;
    tx.execute_batch(
        "DROP TABLE packages;
         ALTER TABLE packages_next RENAME TO packages;
         DROP TABLE packages_fts;
         ALTER TABLE packages_fts_next RENAME TO packages_fts;",
    )?;
    trending::record(&tx, trending::today())?;
    tx.commit()?;
    compact(&writer)?;
    job.report("store", None, total, total);
    Ok(())
}

/// Gives the pages of the replaced listing back to the file system. The pragma frees one page per
/// step, so it has to be stepped to the end; a single `execute` leaves the file at twice its size.
fn compact(conn: &Connection) -> AppResult<()> {
    let mut vacuum = conn.prepare("PRAGMA incremental_vacuum")?;
    let mut rows = vacuum.query([])?;
    while rows.next()?.is_some() {}
    drop(rows);
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    Ok(())
}

const STAGING_SUFFIX: &str = "_next";
/// Thunderstore's CDN is fast; a few chunks at a time keeps the first ones arriving quickly.
const PARALLEL_CHUNKS: usize = 6;

async fn fetch_chunk(http: reqwest::Client, url: String) -> AppResult<bytes::Bytes> {
    Ok(http.get(url).send().await?.error_for_status()?.bytes().await?)
}

/// One chunk straight into the live tables, in its own short transaction, for the first download.
fn store_live(db_path: &Path, chunk: &[u8]) -> AppResult<()> {
    let mut writer = crate::db::open_cache(db_path)?;
    let packages: Vec<RawPackage> = serde_json::from_slice(&gunzip(chunk)?)?;
    let tx = writer.transaction()?;
    insert_packages(&tx, &packages, "")?;
    trending::record(&tx, trending::today())?;
    tx.commit()?;
    Ok(())
}

/// Copies the live tables' definitions so the staging tables can never drift from the migrations.
fn create_staging_tables(conn: &Connection) -> AppResult<()> {
    conn.execute_batch("DROP TABLE IF EXISTS packages_next; DROP TABLE IF EXISTS packages_fts_next;")?;
    for table in ["packages", "packages_fts"] {
        let sql: String =
            conn.query_row("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?1", [table], |row| row.get(0))?;
        let (_, definition) = sql.split_once('(').ok_or_else(|| AppError::Other(format!("unexpected schema for {table}")))?;
        let create = if table == "packages_fts" { "CREATE VIRTUAL TABLE" } else { "CREATE TABLE" };
        let using = if table == "packages_fts" { " USING fts5" } else { "" };
        conn.execute_batch(&format!("{create} {table}{STAGING_SUFFIX}{using}({definition}"))?;
    }
    Ok(())
}

/// Modpacks repeat hundreds of dependencies in every version (a few hundred MB of text in total).
/// Consecutive versions are nearly identical, so deflating all versions of a package together
/// shrinks that by more than an order of magnitude.
fn encode_versions(versions: &[VersionInfo]) -> AppResult<Vec<u8>> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    serde_json::to_writer(&mut encoder, versions)?;
    Ok(encoder.finish()?)
}

fn decode_versions(blob: &[u8]) -> AppResult<Vec<VersionInfo>> {
    Ok(serde_json::from_reader(DeflateDecoder::new(blob))?)
}

fn gunzip(bytes: &[u8]) -> AppResult<Vec<u8>> {
    if !bytes.starts_with(&[0x1f, 0x8b]) {
        return Ok(bytes.to_vec());
    }
    let mut out = Vec::with_capacity(bytes.len() * 8);
    GzDecoder::new(bytes).read_to_end(&mut out)?;
    Ok(out)
}

fn insert_packages(conn: &Connection, packages: &[RawPackage], suffix: &str) -> AppResult<()> {
    let mut insert_package = conn.prepare_cached(&format!(
        "INSERT OR REPLACE INTO packages{suffix} (full_name, owner, name, description, icon, package_url, categories,
            rating, downloads, date_updated, is_pinned, is_deprecated, is_nsfw, latest, versions)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)"
    ))?;
    let mut insert_fts =
        conn.prepare_cached(&format!(
        "INSERT INTO packages_fts{suffix} (full_name, name, owner, description) VALUES (?1, ?2, ?3, ?4)"
    ))?;

    for package in packages {
        let Some(latest) = package.versions.first() else { continue };
        let downloads: i64 = package.versions.iter().map(|v| v.downloads).sum();
        let versions: Vec<VersionInfo> = package
            .versions
            .iter()
            .map(|v| VersionInfo {
                version: v.version_number.clone(),
                dependencies: v.dependencies.clone(),
                download_url: v.download_url.clone(),
                file_size: v.file_size,
                downloads: v.downloads,
                date_created: v.date_created.clone(),
            })
            .collect();
        insert_package.execute(params![
            package.full_name,
            package.owner,
            package.name,
            latest.description,
            latest.icon,
            package.package_url,
            serde_json::to_string(&package.categories)?,
            package.rating_score,
            downloads,
            package.date_updated,
            package.is_pinned,
            package.is_deprecated,
            package.has_nsfw_content,
            latest.version_number,
            encode_versions(&versions)?,
        ])?;
        insert_fts.execute(params![package.full_name, package.name, package.owner, latest.description])?;
    }
    Ok(())
}

pub fn package_count(conn: &Connection) -> AppResult<u64> {
    Ok(conn.query_row("SELECT COUNT(*) FROM packages", [], |row| row.get(0))?)
}

pub fn last_updated(db: &Db) -> AppResult<Option<i64>> {
    Ok(db.setting(LISTING_UPDATED_KEY)?.and_then(|value| value.parse().ok()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListingStatus {
    pub packages: u64,
    pub updated_at: Option<i64>,
}

pub fn status(db: &Db) -> AppResult<ListingStatus> {
    let packages = package_count(&db.conn())?;
    let updated_at = last_updated(db)?;
    Ok(ListingStatus { packages, updated_at })
}

#[derive(Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum SortOrder {
    #[default]
    Popular,
    Updated,
    Rating,
    TrendingWeek,
    TrendingMonth,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchQuery {
    pub text: String,
    pub categories: Vec<String>,
    pub sort: SortOrder,
    pub include_deprecated: bool,
    pub include_nsfw: bool,
    pub offset: u32,
    pub limit: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageSummary {
    pub full_name: String,
    pub owner: String,
    pub name: String,
    pub description: String,
    pub icon: String,
    pub package_url: String,
    pub categories: Vec<String>,
    pub rating: i64,
    pub downloads: i64,
    pub date_updated: String,
    pub is_deprecated: bool,
    pub latest: String,
    /// Downloads gained over the trending period, when sorting by it.
    pub growth: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    pub items: Vec<PackageSummary>,
    pub total: u64,
    /// Not enough history for the trending period yet: recently updated mods by downloads instead.
    pub history_pending: bool,
}

const SUMMARY_COLUMNS: &str = "p.full_name, p.owner, p.name, p.description, p.icon, p.package_url, p.categories,
    p.rating, p.downloads, p.date_updated, p.is_deprecated, p.latest";

fn summary_from_row(row: &rusqlite::Row) -> rusqlite::Result<PackageSummary> {
    let categories: String = row.get(6)?;
    Ok(PackageSummary {
        full_name: row.get(0)?,
        owner: row.get(1)?,
        name: row.get(2)?,
        description: row.get(3)?,
        icon: row.get(4)?,
        package_url: row.get(5)?,
        categories: serde_json::from_str(&categories).unwrap_or_default(),
        rating: row.get(7)?,
        downloads: row.get(8)?,
        date_updated: row.get(9)?,
        is_deprecated: row.get(10)?,
        latest: row.get(11)?,
        growth: row.get(12).ok(),
    })
}

/// The trigram index matches substrings ("compan" finds MoreCompany) but needs at least three characters,
/// so shorter terms fall back to LIKE on the name.
fn text_conditions(text: &str, conditions: &mut Vec<String>, values: &mut Vec<Box<dyn rusqlite::ToSql>>) {
    let terms = text.split(|c: char| !c.is_alphanumeric()).filter(|term| !term.is_empty());
    let (long, short): (Vec<&str>, Vec<&str>) = terms.partition(|term| term.chars().count() >= 3);
    if !long.is_empty() {
        let expression = long.iter().map(|term| format!("\"{term}\"")).collect::<Vec<_>>().join(" ");
        conditions.push("p.full_name IN (SELECT full_name FROM packages_fts WHERE packages_fts MATCH ?)".to_string());
        values.push(Box::new(expression));
    }
    for term in short {
        conditions.push("p.full_name LIKE ?".to_string());
        values.push(Box::new(format!("%{term}%")));
    }
}

pub fn search(conn: &Connection, query: &SearchQuery) -> AppResult<SearchPage> {
    search_on(conn, query, trending::today())
}

pub fn search_on(conn: &Connection, query: &SearchQuery, day: i64) -> AppResult<SearchPage> {
    let mut conditions = Vec::new();
    let mut values: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    text_conditions(&query.text, &mut conditions, &mut values);
    for category in &query.categories {
        conditions.push("EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = ?)".to_string());
        values.push(Box::new(category.clone()));
    }
    if !query.include_deprecated {
        conditions.push("p.is_deprecated = 0".to_string());
    }
    if !query.include_nsfw {
        conditions.push("p.is_nsfw = 0".to_string());
    }

    let period = match query.sort {
        SortOrder::TrendingWeek => Some(trending::WEEK),
        SortOrder::TrendingMonth => Some(trending::MONTH),
        _ => None,
    };
    let history_pending = match period {
        Some(period) => !trending::covers(conn, day, period)?,
        None => false,
    };
    if let (Some(period), true) = (period, history_pending) {
        conditions.push("p.date_updated >= ?".to_string());
        values.push(Box::new(trending::iso_days_ago(day, period)));
    }

    let filter = if conditions.is_empty() { String::new() } else { format!("WHERE {}", conditions.join(" AND ")) };
    let (extra, order) = match (query.sort, period) {
        (_, Some(period)) if !history_pending => {
            (format!(", {} AS growth", trending::growth_sql(day - period)), "growth DESC, p.downloads DESC")
        }
        (_, Some(_)) => (String::new(), "p.downloads DESC"),
        (SortOrder::Updated, None) => (String::new(), "p.date_updated DESC"),
        (SortOrder::Rating, None) => (String::new(), "p.rating DESC, p.downloads DESC"),
        _ => (String::new(), "p.is_pinned DESC, p.downloads DESC"),
    };
    let params: Vec<&dyn rusqlite::ToSql> = values.iter().map(|value| value.as_ref()).collect();

    let total: u64 =
        conn.query_row(&format!("SELECT COUNT(*) FROM packages p {filter}"), params.as_slice(), |row| row.get(0))?;
    let limit = query.limit.clamp(1, 200);
    let sql = format!("SELECT {SUMMARY_COLUMNS}{extra} FROM packages p {filter} ORDER BY {order} LIMIT {limit} OFFSET {}", query.offset);
    let items = conn
        .prepare(&sql)?
        .query_map(params.as_slice(), summary_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(SearchPage { items, total, history_pending })
}

pub fn categories(conn: &Connection) -> AppResult<Vec<String>> {
    Ok(conn
        .prepare("SELECT DISTINCT value FROM packages, json_each(packages.categories) ORDER BY value")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn summary(conn: &Connection, full_name: &str) -> AppResult<Option<PackageSummary>> {
    Ok(conn
        .query_row(&format!("SELECT {SUMMARY_COLUMNS} FROM packages p WHERE p.full_name = ?1"), [full_name], summary_from_row)
        .optional()?)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionInfo {
    pub version: String,
    pub dependencies: Vec<String>,
    pub download_url: String,
    pub file_size: i64,
    pub downloads: i64,
    pub date_created: String,
}

#[derive(Clone, Debug)]
pub struct CatalogPackage {
    pub full_name: String,
    pub is_deprecated: bool,
    /// Newest first.
    pub versions: Vec<VersionInfo>,
}

impl CatalogPackage {
    pub fn version(&self, version: &str) -> Option<&VersionInfo> {
        self.versions.iter().find(|v| v.version == version)
    }

    pub fn latest(&self) -> Option<&VersionInfo> {
        self.versions.first()
    }
}

pub trait Catalog {
    fn package(&self, full_name: &str) -> AppResult<Option<CatalogPackage>>;
}

pub struct DbCatalog<'a>(pub &'a Connection);

impl Catalog for DbCatalog<'_> {
    fn package(&self, full_name: &str) -> AppResult<Option<CatalogPackage>> {
        let header = self
            .0
            .query_row("SELECT is_deprecated FROM packages WHERE full_name = ?1", [full_name], |row| row.get::<_, bool>(0))
            .optional()?;
        let Some(is_deprecated) = header else { return Ok(None) };
        let mut versions = versions(self.0, full_name)?;
        versions.sort_by(|a, b| super::version::compare(&b.version, &a.version));
        Ok(Some(CatalogPackage {
            full_name: full_name.to_string(),
            is_deprecated,
            versions,
        }))
    }
}

pub fn versions(conn: &Connection, full_name: &str) -> AppResult<Vec<VersionInfo>> {
    let blob: Option<Vec<u8>> = conn
        .prepare_cached("SELECT versions FROM packages WHERE full_name = ?1")?
        .query_row([full_name], |row| row.get(0))
        .optional()?;
    let Some(blob) = blob else { return Ok(Vec::new()) };
    let mut versions = decode_versions(&blob)?;
    versions.sort_by(|a, b| super::version::compare(&b.version, &a.version));
    Ok(versions)
}

pub fn require_listing(conn: &Connection) -> AppResult<()> {
    if package_count(conn)? == 0 {
        return Err(AppError::ListingEmpty);
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn raw(full_name: &str, description: &str, categories: &[&str], downloads: i64) -> RawPackage {
        let (owner, name) = full_name.split_once('-').unwrap();
        RawPackage {
            full_name: full_name.into(),
            owner: owner.into(),
            name: name.into(),
            package_url: String::new(),
            date_updated: "2026-01-01".into(),
            rating_score: 1,
            is_pinned: false,
            is_deprecated: false,
            has_nsfw_content: false,
            categories: categories.iter().map(|c| c.to_string()).collect(),
            versions: vec![RawVersion {
                version_number: "1.0.0".into(),
                description: description.into(),
                icon: String::new(),
                dependencies: vec![],
                download_url: String::new(),
                downloads,
                date_created: "2026-01-01".into(),
                file_size: 10,
            }],
        }
    }

    fn gzip_chunk(packages: &[RawPackage]) -> bytes::Bytes {
        let json: Vec<serde_json::Value> = packages
            .iter()
            .map(|p| {
                serde_json::json!({
                    "full_name": p.full_name, "owner": p.owner, "name": p.name, "package_url": "",
                    "date_updated": p.date_updated, "rating_score": 1, "is_pinned": false, "is_deprecated": false,
                    "has_nsfw_content": false, "categories": p.categories,
                    "versions": [{ "version_number": "1.0.0", "description": "d", "icon": "", "dependencies": [],
                        "download_url": "", "downloads": 1, "date_created": "2026-01-01", "file_size": 1 }]
                })
            })
            .collect();
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), Compression::default());
        std::io::Write::write_all(&mut encoder, &serde_json::to_vec(&json).unwrap()).unwrap();
        encoder.finish().unwrap().into()
    }

    #[test]
    fn refresh_replaces_listing_and_status_does_not_deadlock() {
        let dir = tempfile::tempdir().unwrap();
        let files = crate::db::DbFiles {
            launcher: dir.path().join("launcher.db"),
            cache: dir.path().join("cache.db"),
            backups: dir.path().join("backups"),
        };
        let db = Db::open(&files).unwrap();
        let path = files.cache.clone();
        let job = Job::detached();

        store_chunks(&path, &[gzip_chunk(&[raw("A-Old", "x", &[], 1)])], &job).unwrap();
        store_chunks(&path, &[gzip_chunk(&[raw("A-One", "x", &[], 1)]), gzip_chunk(&[raw("B-Two", "y", &[], 1)])], &job).unwrap();

        let status = status(&db).unwrap();
        assert_eq!(status.packages, 2);
        let free: i64 = db.conn().query_row("PRAGMA freelist_count", [], |row| row.get(0)).unwrap();
        assert_eq!(free, 0, "the replaced listing's pages must be released");
        assert!(summary(&db.conn(), "A-Old").unwrap().is_none());
        let found = search(&db.conn(), &SearchQuery { text: "two".into(), ..Default::default() }).unwrap();
        assert_eq!(found.items[0].full_name, "B-Two");
    }

    #[test]
    fn stores_and_reads_back_all_versions() {
        let db = Db::in_memory().unwrap();
        let conn = db.conn();
        let mut package = raw("A-Pack", "modpack", &["Modpacks"], 1);
        package.versions[0].dependencies = vec!["BepInEx-BepInExPack-5.4.2100".into(), "A-Lib-1.0.0".into()];
        let mut older = raw("A-Pack", "modpack", &[], 1).versions.remove(0);
        older.version_number = "0.9.0".into();
        package.versions.push(older);
        insert_packages(&conn, &[package], "").unwrap();

        let stored = versions(&conn, "A-Pack").unwrap();
        assert_eq!(stored.iter().map(|v| v.version.as_str()).collect::<Vec<_>>(), ["1.0.0", "0.9.0"]);
        assert_eq!(stored[0].dependencies, ["BepInEx-BepInExPack-5.4.2100", "A-Lib-1.0.0"]);
        assert!(versions(&conn, "A-Missing").unwrap().is_empty());
    }

    #[test]
    fn searches_by_text_and_category() {
        let db = Db::in_memory().unwrap();
        let conn = db.conn();
        insert_packages(
            &conn,
            &[
                raw("notnotnotswipez-MoreCompany", "More players in lobby", &["Misc"], 100),
                raw("anon-LateCompany", "Join late", &["Misc", "Server-side"], 50),
                raw("anon-Suits", "Cosmetic suits", &["Suits"], 500),
            ],
            "",
        )
        .unwrap();

        let by_text = search(&conn, &SearchQuery { text: "compan".into(), ..Default::default() }).unwrap();
        assert_eq!(by_text.total, 2);
        assert_eq!(by_text.items[0].full_name, "notnotnotswipez-MoreCompany");

        let by_category =
            search(&conn, &SearchQuery { categories: vec!["Server-side".into()], ..Default::default() }).unwrap();
        assert_eq!(by_category.items.len(), 1);
        assert_eq!(by_category.items[0].name, "LateCompany");

        assert_eq!(categories(&conn).unwrap(), vec!["Misc", "Server-side", "Suits"]);
    }

    fn set_downloads(conn: &Connection, full_name: &str, downloads: i64) {
        conn.execute("UPDATE packages SET downloads = ?2 WHERE full_name = ?1", params![full_name, downloads]).unwrap();
    }

    fn trending_names(conn: &Connection, sort: SortOrder, day: i64) -> (Vec<String>, bool) {
        let page = search_on(conn, &SearchQuery { sort, limit: 50, ..Default::default() }, day).unwrap();
        (page.items.into_iter().map(|item| item.full_name).collect(), page.history_pending)
    }

    #[test]
    fn trending_ranks_by_growth_and_falls_back_while_history_is_short() {
        let db = Db::in_memory().unwrap();
        let conn = db.conn();
        let day = 20_000;
        let mut old = raw("A-Old", "big but quiet", &[], 0);
        old.date_updated = trending::iso_days_ago(day, 100);
        let mut fresh = raw("A-Fresh", "small but updated", &[], 0);
        fresh.date_updated = trending::iso_days_ago(day, 2);
        insert_packages(&conn, &[old, fresh], "").unwrap();

        set_downloads(&conn, "A-Old", 1_000_000);
        set_downloads(&conn, "A-Fresh", 100);
        trending::record(&conn, day - 10).unwrap();

        // Only ten days of history: the week works, the month falls back to recently updated mods.
        set_downloads(&conn, "A-Old", 1_000_050);
        set_downloads(&conn, "A-Fresh", 5_100);
        trending::record(&conn, day).unwrap();
        assert_eq!(trending_names(&conn, SortOrder::TrendingWeek, day), (vec!["A-Fresh".into(), "A-Old".into()], false));
        assert_eq!(trending_names(&conn, SortOrder::TrendingMonth, day), (vec!["A-Fresh".into()], true));

        let page = search_on(&conn, &SearchQuery { sort: SortOrder::TrendingWeek, limit: 50, ..Default::default() }, day).unwrap();
        assert_eq!(page.items[0].growth, Some(5_000));
        assert_eq!(page.items[1].growth, Some(50));

        // A package that appeared after the window started counts all its downloads as growth.
        insert_packages(&conn, &[raw("A-New", "brand new", &[], 0)], "").unwrap();
        set_downloads(&conn, "A-New", 9_000);
        trending::record(&conn, day + 1).unwrap();
        assert_eq!(trending_names(&conn, SortOrder::TrendingWeek, day + 1).0[0], "A-New");
    }

    #[test]
    fn history_only_grows_on_change_and_keeps_one_baseline_row() {
        let db = Db::in_memory().unwrap();
        let conn = db.conn();
        insert_packages(&conn, &[raw("A-One", "x", &[], 0), raw("A-Two", "y", &[], 0)], "").unwrap();
        let rows = |conn: &Connection| -> i64 { conn.query_row("SELECT COUNT(*) FROM download_history", [], |r| r.get(0)).unwrap() };

        for day in 0..60 {
            // A-One moves every day, A-Two never does.
            set_downloads(&conn, "A-One", day * 10);
            trending::record(&conn, 1_000 + day).unwrap();
        }
        // A-Two: its first row only. A-One: days 1028..=1059 (32) plus the baseline row before them.
        assert_eq!(rows(&conn), 1 + 33);
        assert!(trending::covers(&conn, 1_059, trending::MONTH).unwrap());

        conn.execute("DELETE FROM packages WHERE full_name = 'A-Two'", []).unwrap();
        trending::record(&conn, 1_060).unwrap();
        // The count did not move on day 1060: no new row, and day 1028 becomes the baseline.
        assert_eq!(rows(&conn), 32);
    }

    #[test]
    fn first_load_shows_each_chunk_at_once_and_a_later_refresh_swaps_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let files = crate::db::DbFiles {
            launcher: dir.path().join("launcher.db"),
            cache: dir.path().join("cache.db"),
            backups: dir.path().join("backups"),
        };
        let db = Db::open(&files).unwrap();
        let path = files.cache.clone();
        let job = Job::detached();
        let find = |db: &Db, text: &str| search(&db.conn(), &SearchQuery { text: text.into(), limit: 10, ..Default::default() }).unwrap().total;

        store_live(&path, &gzip_chunk(&[raw("A-MoreCompany", "x", &[], 1)])).unwrap();
        assert_eq!(find(&db, "morecomp"), 1, "the first chunk is searchable before the rest arrives");
        store_live(&path, &gzip_chunk(&[raw("B-LateCompany", "y", &[], 1)])).unwrap();
        assert_eq!(find(&db, "company"), 2);

        store_chunks(&path, &[gzip_chunk(&[raw("A-MoreCompany", "x", &[], 1), raw("C-Suits", "z", &[], 1)])], &job).unwrap();
        store_chunks(&path, &[gzip_chunk(&[raw("A-MoreCompany", "x", &[], 1), raw("C-Suits", "z", &[], 1)])], &job).unwrap();
        assert_eq!(find(&db, "suits"), 1);
        assert_eq!(find(&db, "latecomp"), 0);
        assert!(crate::db_repair::healthy(&path, false));
    }

    /// One small listing chunk into cache.db, as the first download does it.
    pub(crate) fn test_store_round(cache: &std::path::Path, round: u64) {
        let names: Vec<String> = (0..40).map(|i| format!("A-Round{round}x{i}")).collect();
        let mut packages: Vec<RawPackage> = names.iter().map(|name| raw(name, "filler text for the index", &[], 1)).collect();
        packages.push(raw(&format!("A-Round{round}"), "marker", &[], 1));
        store_live(cache, &gzip_chunk(&packages)).unwrap();
    }
}
