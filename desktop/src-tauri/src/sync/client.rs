use reqwest::{Method, StatusCode};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult, SyncErrorKind};

const DEFAULT_SERVER: &str = "https://fivelauncher-sync.5launcher-server.workers.dev";

/// `FIVELAUNCHER_SYNC_URL` points a dev build at `wrangler dev` instead of production.
pub fn server_url() -> String {
    std::env::var("FIVELAUNCHER_SYNC_URL").unwrap_or_else(|_| DEFAULT_SERVER.to_string())
}

#[derive(Deserialize)]
struct ServerError {
    code: String,
    message: String,
}

pub struct SyncClient<'a> {
    pub http: &'a reqwest::Client,
    pub base: String,
    pub token: Option<String>,
}

impl SyncClient<'_> {
    pub async fn send<B: Serialize, T: DeserializeOwned>(&self, method: Method, path: &str, body: Option<&B>) -> AppResult<Option<T>> {
        let mut request = self.http.request(method, format!("{}{path}", self.base)).timeout(std::time::Duration::from_secs(30));
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            request = request.json(body);
        }
        let response = request.send().await.map_err(|err| {
            tracing::warn!(%err, "sync server unreachable");
            AppError::Sync(SyncErrorKind::Unavailable, "The sync server cannot be reached right now.".into())
        })?;
        let status = response.status();
        if status == StatusCode::NO_CONTENT {
            return Ok(None);
        }
        if !status.is_success() {
            let text = response.text().await.unwrap_or_default();
            // Cloudflare answers a spent quota or an outage with its own page, not our JSON.
            let Ok(error) = serde_json::from_str::<ServerError>(&text) else {
                tracing::warn!(%status, "sync server unavailable");
                return Err(AppError::Sync(SyncErrorKind::Unavailable, format!("The sync server answered {status}.")));
            };
            let kind = if status.is_server_error() { SyncErrorKind::Unavailable } else { SyncErrorKind::from_server(&error.code) };
            return Err(AppError::Sync(kind, error.message));
        }
        Ok(Some(response.json().await?))
    }

    pub async fn get<T: DeserializeOwned>(&self, path: &str) -> AppResult<Option<T>> {
        self.send::<(), T>(Method::GET, path, None).await
    }

    pub async fn post<B: Serialize, T: DeserializeOwned>(&self, path: &str, body: &B) -> AppResult<T> {
        self.send(Method::POST, path, Some(body)).await?.ok_or_else(|| AppError::Other("Empty response".into()))
    }

    pub async fn call<B: Serialize>(&self, method: Method, path: &str, body: &B) -> AppResult<()> {
        self.send::<B, serde::de::IgnoredAny>(method, path, Some(body)).await.map(|_| ())
    }
}
