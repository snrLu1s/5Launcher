use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Lethal Company not found. Choose the game folder in settings.")]
    GameNotFound,
    #[error("Steam not found.")]
    SteamNotFound,
    #[error("Profile not found: {0}")]
    ProfileNotFound(String),
    #[error("A profile named \"{0}\" already exists.")]
    ProfileExists(String),
    #[error("Another operation is already running for this profile.")]
    ProfileBusy,
    #[error("The mod cache is being cleaned or used right now.")]
    CacheBusy,
    #[error("Invalid name.")]
    InvalidName,
    #[error("Package not found on Thunderstore: {0}")]
    PackageNotFound(String),
    #[error("Mod list is empty. Refresh the Thunderstore cache first.")]
    ListingEmpty,
    #[error("BepInEx is not installed in this profile.")]
    LoaderMissing,
    #[error("Downloaded archive is damaged: {0}")]
    CorruptArchive(String),
    #[error("Archive contains an unsafe path: {0}")]
    UnsafePath(String),
    #[error("Operation cancelled.")]
    Cancelled,
    #[error("{1}")]
    Sync(SyncErrorKind, String),
    #[error("Network error: {0}")]
    Network(String),
    #[error("Disk error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("Unexpected data: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Other(String),
}

impl AppError {
    fn code(&self) -> &'static str {
        match self {
            Self::GameNotFound => "game_not_found",
            Self::SteamNotFound => "steam_not_found",
            Self::ProfileNotFound(_) => "profile_not_found",
            Self::ProfileExists(_) => "profile_exists",
            Self::ProfileBusy => "profile_busy",
            Self::CacheBusy => "cache_busy",
            Self::InvalidName => "invalid_name",
            Self::PackageNotFound(_) => "package_not_found",
            Self::ListingEmpty => "listing_empty",
            Self::LoaderMissing => "loader_missing",
            Self::CorruptArchive(_) => "corrupt_archive",
            Self::UnsafePath(_) => "unsafe_path",
            Self::Cancelled => "cancelled",
            Self::Sync(kind, _) => kind.code(),
            Self::Network(_) => "network",
            Self::Io(_) => "io",
            Self::Db(_) => "db",
            Self::Json(_) => "json",
            Self::Other(_) => "other",
        }
    }
}

impl From<reqwest::Error> for AppError {
    fn from(err: reqwest::Error) -> Self {
        Self::Network(err.to_string())
    }
}

impl From<zip::result::ZipError> for AppError {
    fn from(err: zip::result::ZipError) -> Self {
        Self::CorruptArchive(err.to_string())
    }
}

#[derive(Serialize)]
struct ErrorPayload<'a> {
    code: &'a str,
    message: String,
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if !matches!(self, Self::Cancelled) {
            tracing::warn!(code = self.code(), "{self}");
        }
        ErrorPayload { code: self.code(), message: self.to_string() }.serialize(serializer)
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncErrorKind {
    NotSignedIn,
    Unauthorized,
    Forbidden,
    NotFound,
    Conflict,
    RateLimited,
    TooLarge,
    Invalid,
    Server,
    /// The server is out of reach or over its free quota; everything local keeps working.
    Unavailable,
}

impl SyncErrorKind {
    pub fn from_server(code: &str) -> Self {
        match code {
            "unauthorized" => Self::Unauthorized,
            "forbidden" => Self::Forbidden,
            "not_found" => Self::NotFound,
            "conflict" => Self::Conflict,
            "rate_limited" => Self::RateLimited,
            "too_large" => Self::TooLarge,
            "bad_request" => Self::Invalid,
            _ => Self::Server,
        }
    }

    fn code(self) -> &'static str {
        match self {
            Self::NotSignedIn => "sync_not_signed_in",
            Self::Unauthorized => "sync_unauthorized",
            Self::Forbidden => "sync_forbidden",
            Self::NotFound => "sync_not_found",
            Self::Conflict => "sync_conflict",
            Self::RateLimited => "sync_rate_limited",
            Self::TooLarge => "sync_too_large",
            Self::Unavailable => "sync_unavailable",
            Self::Invalid => "sync_invalid",
            Self::Server => "sync_server",
        }
    }
}
