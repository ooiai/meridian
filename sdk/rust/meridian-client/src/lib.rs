pub mod application;
pub use application::Meridian;
pub mod config;
mod enrollment;
mod layout;
pub mod managed;
pub use enrollment::Enrollment;
mod error;
mod health;
mod rotation;
use anyhow::{Result, ensure};
pub use error::SyncError;
pub use health::{SyncHealth, SyncStatus};
use meridian_protocol::Request;
pub use meridian_protocol::{Contract, Scope, Snapshot};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio::time::{sleep, timeout};

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Bootstrap {
    pub endpoint: String,
    pub deployment: String,
    pub scope: Scope,
    pub supported: Vec<Contract>,
    pub instance: String,
    pub credential_file: PathBuf,
    pub ca_file: Option<PathBuf>,
}
#[derive(Clone)]
pub struct MeridianClient {
    http: Client,
    config: Bootstrap,
    request: Request,
    automatic: bool,
    instance_lock: Option<Arc<std::fs::File>>,
    health: SyncHealth,
}
#[derive(PartialEq, Eq, Debug, Clone, Copy)]
pub enum Apply {
    Active,
    Restart,
    Invalid,
    Failed,
}

// Spread periodic heartbeats across replicas without delaying startup or
// acknowledgements triggered by the configuration watch channel.
fn heartbeat_interval(jitter_ms: u64) -> Duration {
    Duration::from_millis(9_000 + jitter_ms % 2_001)
}

impl MeridianClient {
    pub fn new(config: Bootstrap, build: String) -> Result<Self> {
        let url = Url::parse(&config.endpoint)?;
        ensure!(
            url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.path() == "/",
            "invalid machine origin"
        );
        ensure!(
            url.scheme() == "https"
                || (url.scheme() == "http"
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))),
            "TLS required"
        );
        ensure!(!config.supported.is_empty(), "missing supported contracts");
        let mut builder = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(4));
        if let Some(path) = &config.ca_file {
            builder =
                builder.add_root_certificate(reqwest::Certificate::from_pem(&std::fs::read(path)?)?)
        }
        let request = Request {
            scope: config.scope.clone(),
            deployment: config.deployment.clone(),
            supported: config.supported.clone(),
            instance: config.instance.clone(),
            run_id: hex::encode(rand::random::<[u8; 16]>()),
            build,
            observed: None,
            applied: None,
            status: "starting".into(),
        };
        Ok(Self {
            http: builder.build()?,
            config,
            request,
            automatic: false,
            instance_lock: None,
            health: SyncHealth::default(),
        })
    }
    /// Obtain this before passing the client to watch.
    pub fn health(&self) -> SyncHealth {
        self.health.clone()
    }
    async fn call(&self, mut op: &str) -> Result<Value, SyncError> {
        let mut key = self.credential()?;
        loop {
            let error = match self.send(op, &key, "").await {
                Err(SyncError::Unauthorized) => SyncError::Unauthorized,
                result => return result,
            };
            let current = self.credential()?;
            if current.trim() == key.trim() {
                return Err(error);
            }
            key = current;
            // The old wait may already have spent 30s. Recheck the version
            // immediately with the installed key, before the 45s sync deadline.
            if op == "wait" {
                op = "version";
            }
        }
    }
    fn credential(&self) -> Result<String, SyncError> {
        std::fs::read_to_string(&self.config.credential_file).map_err(Into::into)
    }
    async fn send(&self, op: &str, key: &str, rotation: &str) -> Result<Value, SyncError> {
        let url = format!(
            "{}/internal/v1/config/{op}",
            self.config.endpoint.trim_end_matches('/')
        );
        let mut request = self
            .http
            .post(url)
            .timeout(Duration::from_secs(if op == "wait" { 36 } else { 6 }))
            // Older servers ignore this header. The pinned protocol still gates
            // every fetch, but a release may add fields within that protocol.
            .header("X-Meridian-Fields", "dynamic")
            .bearer_auth(key.trim())
            .json(&self.request);
        if op == "wait" {
            request = request.header("X-Meridian-Wait", "snapshot-v1");
        }
        if !rotation.is_empty() {
            request = request.header("X-Meridian-Rotation", rotation);
        }
        let mut response = request.send().await.map_err(|_| SyncError::Network)?;
        match response.status().as_u16() {
            200 => (),
            401 | 403 => return Err(SyncError::Unauthorized),
            422 => return Err(SyncError::Incompatible),
            423 => return Err(SyncError::ProjectFrozen),
            429 => return Err(SyncError::busy(response.headers())),
            409 if op == "rotate" => return Err(SyncError::Rotation),
            409 => return Err(SyncError::Unpublished),
            _ => return Err(SyncError::Unavailable),
        }
        let mut buf = vec![];
        while let Some(chunk) = response.chunk().await.map_err(|_| SyncError::Network)? {
            if buf.len() + chunk.len() > 1100000 {
                return Err(SyncError::InvalidSnapshot);
            }
            buf.extend_from_slice(&chunk)
        }
        serde_json::from_slice(&buf).map_err(|_| SyncError::InvalidSnapshot)
    }
    async fn fetch(&self) -> Result<Snapshot, SyncError> {
        self.validate(self.call("get").await?)
    }
    fn validate(&self, value: Value) -> Result<Snapshot, SyncError> {
        let snap: Snapshot =
            serde_json::from_value(value).map_err(|_| SyncError::InvalidSnapshot)?;
        if snap.scope != self.request.scope
            || snap.deployment != self.request.deployment
            || !self.config.supported.contains(&snap.contract)
        {
            return Err(SyncError::Incompatible);
        }
        let n = snap
            .version
            .parse::<u64>()
            .map_err(|_| SyncError::InvalidSnapshot)?;
        if n == 0
            || self
                .request
                .observed
                .as_ref()
                .is_some_and(|v| !v.parse::<u64>().is_ok_and(|old| n >= old))
        {
            return Err(SyncError::InvalidSnapshot);
        }
        Ok(snap)
    }
    pub async fn start(&mut self) -> Result<Snapshot> {
        let snap = timeout(Duration::from_secs(30), async {
            let mut delay = 1;
            loop {
                match self.fetch().await {
                    Ok(v) => return Ok(v),
                    Err(
                        e @ (SyncError::Network
                        | SyncError::Unavailable
                        | SyncError::RateLimited { .. }),
                    ) => {
                        sleep(e.delay(delay)).await;
                        delay = (delay * 2).min(8)
                    }
                    Err(e) => return Err(e),
                }
            }
        })
        .await
        .map_err(|_| SyncError::StartupTimeout)??;
        self.request.observed = Some(snap.version.clone());
        Ok(snap)
    }
    /// Run only after application readiness. Apply must commit one complete snapshot.
    pub async fn watch(mut self, mut apply: impl FnMut(&Snapshot) -> Apply + Send + 'static) {
        self.request.applied = self.request.observed.clone();
        self.request.status = "active".into();
        let _running = self.health.watching();
        self.health.sync(&self.request, None);
        let (tx, mut rx) = tokio::sync::watch::channel(Arc::new(self.clone()));
        let heartbeat = async move {
            let mut backoff = 10;
            loop {
                let state = rx.borrow_and_update().clone();
                let error = state.heartbeat().await.err();
                state.health.heartbeat(error);
                if let Some(e @ SyncError::RateLimited { .. }) = error {
                    // A status change must not override the server's quiet period.
                    sleep(e.delay(backoff)).await;
                    backoff = (backoff * 2).min(30);
                    continue;
                }
                backoff = 10;
                if matches!(
                    timeout(heartbeat_interval(rand::random()), rx.changed()).await,
                    Ok(Err(_))
                ) {
                    return;
                }
            }
        };
        let poll = async move {
            let mut backoff = 1;
            let mut retries = 0;
            let mut op = "wait";
            let mut applied_status = "active";
            loop {
                let next = async {
                    if op != "get" {
                        let mut reply = self.call(op).await?;
                        match reply["changed"].as_bool() {
                            Some(false) => return Ok(None),
                            Some(true) => {
                                if let Some(value) = reply.get_mut("snapshot") {
                                    return self.validate(value.take()).map(Some);
                                }
                                // A server without inline delivery returns metadata only.
                                op = "get";
                            }
                            None => return Err(SyncError::InvalidSnapshot),
                        }
                    }
                    self.fetch().await.map(Some)
                }
                .await;
                match next {
                    Ok(None) => {
                        backoff = 1;
                        let recovered = op == "version" || self.request.status != applied_status;
                        op = "wait";
                        self.request.status = applied_status.into();
                        self.health.sync(&self.request, None);
                        if recovered {
                            tx.send_replace(Arc::new(self.clone()));
                        }
                    }
                    Ok(Some(snap)) => {
                        if self.request.observed.as_ref() != Some(&snap.version) {
                            retries = 0;
                        }
                        self.request.observed = Some(snap.version.clone());
                        let state = if self.request.applied.as_ref() == Some(&snap.version) {
                            Apply::Active
                        } else {
                            apply(&snap)
                        };
                        applied_status = match state {
                            Apply::Active => {
                                self.request.applied = self.request.observed.clone();
                                "active"
                            }
                            Apply::Restart => "pending_restart",
                            Apply::Invalid => "validation_failed",
                            Apply::Failed => "apply_failed",
                        };
                        self.request.status = applied_status.into();
                        self.health.sync(&self.request, None);
                        tx.send_replace(Arc::new(self.clone()));
                        op = "wait";
                        if state == Apply::Failed && retries < 3 {
                            op = "get";
                            retries += 1;
                            sleep(Duration::from_secs(1 << retries)).await;
                        }
                        backoff = 1;
                    }
                    Err(e) => {
                        let status = match e {
                            SyncError::Unauthorized => "unauthorized",
                            SyncError::Incompatible => "incompatible",
                            SyncError::ProjectFrozen => {
                                op = "get";
                                "stale"
                            }
                            SyncError::Network | SyncError::Unavailable => {
                                // A new wait may block for 30s even after connectivity returns.
                                // Keep outstanding fetches, including failed application retries.
                                if op == "wait" {
                                    op = "version";
                                }
                                if self.health.snapshot().sync_failures == 0 {
                                    self.request.status.as_str()
                                } else {
                                    "stale"
                                }
                            }
                            SyncError::RateLimited { .. } => self.request.status.as_str(),
                            _ => "stale",
                        };
                        let changed = self.request.status != status;
                        if changed {
                            self.request.status = status.into();
                        }
                        self.health.sync(&self.request, Some(e));
                        if e == SyncError::Unauthorized {
                            return;
                        }
                        if changed && e != SyncError::ProjectFrozen {
                            tx.send_replace(Arc::new(self.clone()));
                        }
                        sleep(e.delay(backoff)).await;
                        backoff = (backoff * 2).min(30);
                    }
                }
            }
        };
        tokio::select! {_=heartbeat=>(),_=poll=>()}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn periodic_heartbeats_spread_around_ten_seconds() {
        assert_eq!(heartbeat_interval(0), Duration::from_secs(9));
        assert_eq!(heartbeat_interval(2_000), Duration::from_secs(11));
        let total: Duration = (0..2_001).map(heartbeat_interval).sum();
        assert_eq!(total / 2_001, Duration::from_secs(10));
    }
}
