use super::{Request, SyncError};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tokio::time::Instant;

/// Passive, process-local health. Reading this handle never sends a request.
#[derive(Clone, Default)]
pub struct SyncHealth(Arc<Mutex<State>>);

#[derive(Default)]
struct State {
    watching: bool,
    sync: Channel,
    heartbeat: Channel,
    applied_at: Option<Instant>,
    observed: Option<String>,
    applied: Option<String>,
    status: String,
    rotation: Option<&'static str>,
}

#[derive(Default)]
struct Channel {
    success: Option<Instant>,
    failures: u32,
    error: Option<SyncError>,
}

impl Channel {
    fn record(&mut self, error: Option<SyncError>) {
        self.error = error;
        if error.is_some() {
            self.failures = self.failures.saturating_add(1);
        } else {
            self.success = Some(Instant::now());
            self.failures = 0;
        }
    }

    fn recent(&self, seconds: u64) -> bool {
        self.success
            .is_some_and(|t| t.elapsed().as_secs() < seconds)
            && self.failures < 2
            && !matches!(
                self.error,
                Some(
                    SyncError::Unauthorized
                        | SyncError::ProjectFrozen
                        | SyncError::Incompatible
                        | SyncError::InvalidSnapshot
                        | SyncError::MissingPendingCredential
                        | SyncError::Credential
                )
            )
    }
}

#[derive(Debug, Serialize)]
pub struct SyncStatus {
    pub healthy: bool,
    pub status: String,
    pub observed: Option<String>,
    pub applied: Option<String>,
    pub last_sync_secs_ago: Option<u64>,
    pub last_heartbeat_secs_ago: Option<u64>,
    pub last_applied_secs_ago: Option<u64>,
    pub sync_failures: u32,
    pub heartbeat_failures: u32,
    pub sync_error: Option<&'static str>,
    pub heartbeat_error: Option<&'static str>,
    pub rotation_phase: Option<&'static str>,
}

pub(crate) struct WatchGuard(Arc<Mutex<State>>);

impl Drop for WatchGuard {
    fn drop(&mut self) {
        let mut s = self.0.lock().unwrap();
        s.watching = false;
    }
}

impl SyncHealth {
    pub(crate) fn watching(&self) -> WatchGuard {
        self.0.lock().unwrap().watching = true;
        WatchGuard(self.0.clone())
    }

    pub fn snapshot(&self) -> SyncStatus {
        let s = self.0.lock().unwrap();
        let age = |t: Instant| t.elapsed().as_secs();
        SyncStatus {
            healthy: s.watching
                && s.status == "active"
                && s.observed.is_some()
                && s.observed == s.applied
                && s.sync.recent(45)
                && s.heartbeat.recent(30),
            status: s.status.clone(),
            observed: s.observed.clone(),
            applied: s.applied.clone(),
            last_sync_secs_ago: s.sync.success.map(age),
            last_heartbeat_secs_ago: s.heartbeat.success.map(age),
            last_applied_secs_ago: s.applied_at.map(age),
            sync_failures: s.sync.failures,
            heartbeat_failures: s.heartbeat.failures,
            sync_error: s.sync.error.map(SyncError::code),
            heartbeat_error: s.heartbeat.error.map(SyncError::code),
            rotation_phase: s.rotation,
        }
    }

    pub(crate) fn sync(&self, req: &Request, error: Option<SyncError>) {
        let mut s = self.0.lock().unwrap();
        s.sync.record(error);
        if req.applied != s.applied {
            s.applied_at = Some(Instant::now());
            s.applied.clone_from(&req.applied);
        }
        s.observed.clone_from(&req.observed);
        s.status.clone_from(&req.status);
    }

    pub(crate) fn heartbeat(&self, error: Option<SyncError>) {
        let mut s = self.0.lock().unwrap();
        if let Some(e) = error
            && s.heartbeat.error.map(SyncError::code) != Some(e.code())
        {
            eprintln!(
                "Meridian heartbeat failed ({}) {e}",
                s.rotation.unwrap_or("report")
            );
        }
        s.heartbeat.record(error);
        if error.is_none() {
            s.rotation = None;
        }
    }

    pub(crate) fn rotation(&self, phase: &'static str) {
        self.0.lock().unwrap().rotation = Some(phase);
    }
}

#[test]
fn healthy_requires_fresh_independent_channels_and_applied_version() {
    use std::time::Duration;
    let health = SyncHealth::default();
    let running = health.watching();
    let update = |seconds, heartbeat| {
        let mut s = health.0.lock().unwrap();
        s.observed = Some("2".into());
        s.applied = Some("2".into());
        s.status = "active".into();
        s.sync.success = Some(Instant::now() - Duration::from_secs(seconds));
        s.heartbeat.success = Some(Instant::now() - Duration::from_secs(heartbeat));
    };
    update(45, 0);
    assert!(!health.snapshot().healthy);
    update(0, 30);
    assert!(!health.snapshot().healthy);
    update(0, 0);
    health.heartbeat(Some(SyncError::Network));
    assert!(health.snapshot().healthy);
    health.heartbeat(Some(SyncError::Network));
    assert!(!health.snapshot().healthy);
    assert_eq!(health.snapshot().sync_failures, 0);
    health.heartbeat(None);
    assert!(health.snapshot().healthy);
    health.heartbeat(Some(SyncError::ProjectFrozen));
    assert!(!health.snapshot().healthy);
    health.heartbeat(None);
    health.0.lock().unwrap().observed = Some("3".into());
    assert!(!health.snapshot().healthy);
    update(0, 0);
    assert!(health.snapshot().healthy);
    drop(running);
    assert!(!health.snapshot().healthy);
}
