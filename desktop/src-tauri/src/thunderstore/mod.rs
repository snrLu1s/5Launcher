pub mod listing;
pub mod profile_code;
pub mod trending;
pub mod version;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::AppResult;
use crate::AppState;
use listing::{ListingStatus, PackageSummary, RefreshResult, SearchPage, SearchQuery, VersionInfo};

#[tauri::command(async)]
pub fn listing_status(state: State<'_, AppState>) -> AppResult<ListingStatus> {
    listing::status(&state.db)
}

#[tauri::command]
pub async fn refresh_listing(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    job_id: String,
) -> AppResult<RefreshResult> {
    let guard = state.jobs.start(&app, job_id);
    // A webview reload starts a second refresh while the first is still running in Rust; the second
    // waits here and then finds the listing already up to date.
    let _single = state.listing_refresh.lock().await;
    listing::refresh(&state.http, &state.paths.cache_database(), &state.db, &guard.job).await
}

#[tauri::command(async)]
pub fn search_packages(state: State<'_, AppState>, query: SearchQuery) -> AppResult<SearchPage> {
    listing::search(&state.db.conn(), &query)
}

#[tauri::command(async)]
pub fn package_categories(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    listing::categories(&state.db.conn())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageDetails {
    pub summary: PackageSummary,
    pub versions: Vec<VersionInfo>,
}

#[tauri::command(async)]
pub fn package_details(state: State<'_, AppState>, full_name: String) -> AppResult<PackageDetails> {
    let conn = state.db.conn();
    let summary =
        listing::summary(&conn, &full_name)?.ok_or_else(|| crate::error::AppError::PackageNotFound(full_name.clone()))?;
    Ok(PackageDetails { summary, versions: listing::versions(&conn, &full_name)? })
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PackageDocument {
    Readme,
    Changelog,
}

#[derive(Deserialize)]
struct DocumentResponse {
    html: String,
}

/// Returns `None` when the package has no such document (Thunderstore answers 404).
pub async fn fetch_document(
    http: &reqwest::Client,
    owner: &str,
    name: &str,
    version: &str,
    document: PackageDocument,
) -> AppResult<Option<String>> {
    let kind = match document {
        PackageDocument::Readme => "readme",
        PackageDocument::Changelog => "changelog",
    };
    let url = format!("https://thunderstore.io/api/cyberstorm/package/{owner}/{name}/v/{version}/{kind}/");
    let response = http.get(url).send().await?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    Ok(Some(response.error_for_status()?.json::<DocumentResponse>().await?.html))
}

#[tauri::command]
pub async fn package_document(
    state: State<'_, AppState>,
    owner: String,
    name: String,
    version: String,
    document: PackageDocument,
) -> AppResult<Option<String>> {
    fetch_document(&state.http, &owner, &name, &version, document).await
}

/// Uploads the profile as an r2modman-compatible code; anyone can import it in r2modman or Gale.
#[tauri::command]
pub async fn export_profile_code(state: State<'_, AppState>, profile_id: String) -> AppResult<String> {
    let name = crate::profiles::require(&state.db, &profile_id)?;
    let profile_dir = state.paths.profile(&profile_id);
    let zip = tokio::task::spawn_blocking(move || {
        let lock = crate::profiles::lock::Lock::read(&profile_dir)?;
        profile_code::build_export_zip(&profile_dir, &name, &lock)
    })
    .await
    .map_err(|err| crate::error::AppError::Other(err.to_string()))??;
    profile_code::upload(&state.http, zip).await
}
