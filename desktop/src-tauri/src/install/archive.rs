use std::fs;
use std::io::Write;
use std::path::Path;

use futures_util::StreamExt;
use rusqlite::{params, OptionalExtension};
use sha2::{Digest, Sha256};

use super::extract::extract_zip;
use super::resolver::ResolvedMod;
use crate::db::{now_unix, Db};
use crate::error::{AppError, AppResult};
use crate::jobs::{Job, ProgressSink};
use crate::paths::AppPaths;

pub fn cached_sha(db: &Db, paths: &AppPaths, id: &str, version: &str) -> AppResult<Option<String>> {
    let sha: Option<String> = db
        .conn()
        .query_row("SELECT sha256 FROM archives WHERE full_name = ?1 AND version = ?2", params![id, version], |row| row.get(0))
        .optional()?;
    Ok(sha.filter(|sha| paths.extracted_for(sha).is_dir()))
}

/// `expected_sha` comes from a lock file (e.g. a group build): the archive must be byte-identical
/// to what the author installed, otherwise players would silently end up on different builds.
pub async fn ensure_cached(
    http: &reqwest::Client,
    paths: &AppPaths,
    db: &Db,
    package: &ResolvedMod,
    expected_sha: Option<&str>,
    job: &Job,
) -> AppResult<String> {
    if let Some(sha) = cached_sha(db, paths, &package.id, &package.version)? {
        if expected_sha.is_none_or(|expected| expected.eq_ignore_ascii_case(&sha)) {
            return Ok(sha);
        }
    }

    let label = format!("{}@{}", package.id, package.version);
    let part = paths.temp().join(format!("{}.part", uuid::Uuid::new_v4().simple()));
    let result = download(http, &package.download_url, &part, package.file_size, &label, job).await;
    let sha = match result {
        Ok(sha) => sha,
        Err(err) => {
            let _ = fs::remove_file(&part);
            return Err(err);
        }
    };
    if let Some(expected) = expected_sha.filter(|expected| !expected.eq_ignore_ascii_case(&sha)) {
        let _ = fs::remove_file(&part);
        return Err(AppError::CorruptArchive(format!("{label}: sha256 {sha} does not match the expected {expected}")));
    }

    let archive = paths.archive_for(&sha);
    if archive.exists() {
        fs::remove_file(&part)?;
    } else {
        fs::rename(&part, &archive)?;
    }

    job.report("extract", Some(&label), 0, 0);
    let (archive_path, extracted, temp) = (archive.clone(), paths.extracted_for(&sha), paths.temp());
    tokio::task::spawn_blocking(move || unpack_into_cache(&archive_path, &extracted, &temp))
        .await
        .map_err(|err| AppError::Other(err.to_string()))?
        .inspect_err(|_| {
            let _ = fs::remove_file(&archive);
        })?;

    db.conn().execute(
        "INSERT INTO archives (sha256, full_name, version, size, downloaded_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(full_name, version) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size",
        params![sha, package.id, package.version, fs::metadata(paths.archive_for(&sha))?.len() as i64, now_unix()],
    )?;
    Ok(sha)
}

async fn download(
    http: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_size: i64,
    label: &str,
    job: &Job,
) -> AppResult<String> {
    let response = http.get(url).send().await?.error_for_status()?;
    let total = response.content_length().unwrap_or(expected_size.max(0) as u64);
    let mut stream = response.bytes_stream();
    let mut file = fs::File::create(dest)?;
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;

    while let Some(chunk) = stream.next().await {
        job.check()?;
        let chunk = chunk?;
        hasher.update(&chunk);
        file.write_all(&chunk)?;
        received += chunk.len() as u64;
        job.report("download", Some(label), received, total);
    }
    file.sync_all()?;

    if expected_size > 0 && received != expected_size as u64 {
        return Err(AppError::CorruptArchive(format!("{label}: got {received} bytes, expected {expected_size}")));
    }
    Ok(hex::encode(hasher.finalize()))
}

fn unpack_into_cache(archive: &Path, extracted: &Path, temp_root: &Path) -> AppResult<()> {
    if extracted.is_dir() {
        return Ok(());
    }
    let staging = temp_root.join(uuid::Uuid::new_v4().simple().to_string());
    if let Err(err) = extract_zip(archive, &staging) {
        let _ = fs::remove_dir_all(&staging);
        return Err(err);
    }
    if let Err(err) = fs::rename(&staging, extracted) {
        let _ = fs::remove_dir_all(&staging);
        if !extracted.is_dir() {
            return Err(err.into());
        }
    }
    Ok(())
}
