use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio_util::sync::CancellationToken;

use crate::error::{AppError, AppResult};

pub const PROGRESS_EVENT: &str = "job://progress";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub job_id: String,
    pub stage: String,
    pub detail: Option<String>,
    pub done: u64,
    pub total: u64,
}

pub trait ProgressSink: Send + Sync {
    fn report(&self, stage: &str, detail: Option<&str>, done: u64, total: u64);
}

#[derive(Clone)]
pub struct Job {
    pub id: String,
    pub cancel: CancellationToken,
    app: Option<AppHandle>,
}

impl Job {
    pub fn check(&self) -> AppResult<()> {
        if self.cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn detached() -> Self {
        Self { id: "test".into(), cancel: CancellationToken::new(), app: None }
    }
}

impl ProgressSink for Job {
    fn report(&self, stage: &str, detail: Option<&str>, done: u64, total: u64) {
        let Some(app) = &self.app else { return };
        let _ = app.emit(
            PROGRESS_EVENT,
            Progress {
                job_id: self.id.clone(),
                stage: stage.to_string(),
                detail: detail.map(str::to_string),
                done,
                total,
            },
        );
    }
}

#[derive(Default)]
pub struct Jobs(Mutex<HashMap<String, CancellationToken>>);

impl Jobs {
    pub fn start(self: &Arc<Self>, app: &AppHandle, id: String) -> JobGuard {
        let cancel = CancellationToken::new();
        self.0.lock().unwrap().insert(id.clone(), cancel.clone());
        JobGuard {
            job: Job { id, cancel, app: Some(app.clone()) },
            jobs: Arc::clone(self),
        }
    }

    pub fn cancel(&self, id: &str) -> bool {
        match self.0.lock().unwrap().get(id) {
            Some(token) => {
                token.cancel();
                true
            }
            None => false,
        }
    }
}

pub struct JobGuard {
    pub job: Job,
    jobs: Arc<Jobs>,
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        self.jobs.0.lock().unwrap().remove(&self.job.id);
    }
}
