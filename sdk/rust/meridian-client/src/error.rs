use reqwest::header::{HeaderMap, RETRY_AFTER};
use std::time::{Duration, SystemTime};

/// Redacted machine errors. Startup errors can be downcast to this type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncError {
    Unauthorized,
    RateLimited { retry_after: Option<u64> },
    ProjectFrozen,
    Incompatible,
    Unpublished,
    StartupTimeout,
    Network,
    Unavailable,
    InvalidSnapshot,
    Credential,
    Rotation,
    MissingPendingCredential,
}

impl SyncError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Unauthorized => "unauthorized",
            Self::RateLimited { .. } => "rate_limited",
            Self::ProjectFrozen => "project_frozen",
            Self::Incompatible => "incompatible",
            Self::Unpublished => "unpublished",
            Self::StartupTimeout => "startup_timeout",
            Self::Network => "offline",
            Self::Unavailable => "unavailable",
            Self::InvalidSnapshot => "invalid_snapshot",
            Self::Credential => "credential",
            Self::Rotation => "rotation",
            Self::MissingPendingCredential => "missing_pending_credential",
        }
    }

    pub(crate) fn busy(headers: &HeaderMap) -> Self {
        let retry_after = headers.get(RETRY_AFTER).and_then(|v| {
            let text = v.to_str().ok()?.trim();
            text.parse::<u64>().ok().or_else(|| {
                let remaining = httpdate::parse_http_date(text)
                    .ok()?
                    .duration_since(SystemTime::now())
                    .ok()?;
                Some(remaining.as_secs() + 1)
            })
        });
        Self::RateLimited { retry_after }
    }

    pub(crate) fn delay(self, backoff: u64) -> Duration {
        let seconds = match self {
            Self::ProjectFrozen => 5,
            Self::RateLimited { retry_after } => backoff.max(retry_after.unwrap_or(0).min(300)),
            _ => backoff,
        };
        Duration::from_millis(seconds * 1000 + rand::random::<u64>() % 500)
    }
}

impl std::fmt::Display for SyncError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for SyncError {}
impl From<std::io::Error> for SyncError {
    fn from(_: std::io::Error) -> Self {
        Self::Credential
    }
}

#[test]
fn retry_after_handles_dates_invalid_headers_and_bounds() {
    let delay = |value: &str| {
        let mut headers = HeaderMap::new();
        headers.insert(RETRY_AFTER, value.parse().unwrap());
        SyncError::busy(&headers).delay(4).as_secs()
    };
    assert_eq!(delay("invalid"), 4);
    assert_eq!(delay("1"), 4);
    assert_eq!(delay("999999"), 300);
    let date = httpdate::fmt_http_date(SystemTime::now() + Duration::from_secs(60));
    assert!((59..=61).contains(&delay(&date)));
}
