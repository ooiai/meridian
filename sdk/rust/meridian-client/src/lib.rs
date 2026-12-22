mod rotation;
use anyhow::{Context, Result, bail, ensure};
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
        })
    }
    async fn call(&self, op: &str) -> Result<Value> {
        let mut key = self.credential()?;
        loop {
            let error = match self.send(op, &key, "").await {
                Err(error) if error.to_string() == "unauthorized" => error,
                result => return result,
            };
            // A retried long poll can span another credential handoff.
            let current = self.credential()?;
            if current.trim() == key.trim() {
                return Err(error);
            }
            key = current;
        }
    }
    fn credential(&self) -> Result<String> {
        std::fs::read_to_string(&self.config.credential_file).context("credential")
    }
    async fn send(&self, op: &str, key: &str, rotation: &str) -> Result<Value> {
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
        if !rotation.is_empty() {
            request = request.header("X-Meridian-Rotation", rotation);
        }
        let mut response = request
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("offline"))?;
        match response.status().as_u16() {
            200 => (),
            401 | 403 => bail!("unauthorized"),
            422 => bail!("incompatible"),
            423 => bail!("project_frozen"),
            409 => bail!("unpublished"),
            _ => bail!("unavailable"),
        }
        let mut buf = vec![];
        while let Some(chunk) = response.chunk().await? {
            ensure!(buf.len() + chunk.len() <= 1100000, "oversize");
            buf.extend_from_slice(&chunk)
        }
        Ok(serde_json::from_slice(&buf)?)
    }
    async fn fetch(&self) -> Result<Snapshot> {
        self.validate(self.call("get").await?)
    }
    fn validate(&self, value: Value) -> Result<Snapshot> {
        let snap: Snapshot = serde_json::from_value(value)?;
        ensure!(
            snap.scope == self.request.scope
                && snap.deployment == self.request.deployment
                && self.config.supported.contains(&snap.contract),
            "incompatible"
        );
        let n = snap.version.parse::<u64>()?;
        ensure!(
            n > 0
                && self
                    .request
                    .observed
                    .as_ref()
                    .is_none_or(|v| v.parse::<u64>().is_ok_and(|old| n >= old)),
            "version regression"
        );
        Ok(snap)
    }
    pub async fn start(&mut self) -> Result<Snapshot> {
        let snap = timeout(Duration::from_secs(30), async {
            let mut delay = 1;
            loop {
                match self.fetch().await {
                    Ok(v) => return Ok(v),
                    Err(e) if matches!(e.to_string().as_str(), "offline" | "unavailable") => {
                        sleep(Duration::from_millis(
                            delay * 1000 + rand::random::<u64>() % 400,
                        ))
                        .await;
                        delay = (delay * 2).min(8)
                    }
                    Err(e) => return Err(e),
                }
            }
        })
        .await
        .context("startup timeout")??;
        self.request.observed = Some(snap.version.clone());
        Ok(snap)
    }
    /// Run only after application readiness. Apply must commit one complete snapshot.
    pub async fn watch(mut self, mut apply: impl FnMut(&Snapshot) -> Apply + Send + 'static) {
        self.request.applied = self.request.observed.clone();
        self.request.status = "active".into();
        let (tx, mut rx) = tokio::sync::watch::channel(Arc::new(self.clone()));
        let heartbeat = async move {
            loop {
                let state = rx.borrow_and_update().clone();
                if let Err(err) = state.heartbeat().await
                    && err.to_string() != "project_frozen"
                {
                    eprintln!("Meridian heartbeat unavailable")
                }
                match timeout(heartbeat_interval(rand::random()), rx.changed()).await {
                    Ok(Err(_)) => return,
                    _ => continue,
                }
            }
        };
        let poll = async move {
            let mut backoff = 1;
            let mut retries = 0;
            let mut retry = false;
            loop {
                let next = async {
                    if !retry && self.call("wait").await?["changed"] == false {
                        return Ok::<_, anyhow::Error>(None);
                    }
                    Ok(Some(self.fetch().await?))
                }
                .await;
                match next {
                    Ok(None) => {
                        backoff = 1;
                        continue;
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
                        self.request.status = match state {
                            Apply::Active => {
                                self.request.applied = self.request.observed.clone();
                                "active"
                            }
                            Apply::Restart => "pending_restart",
                            Apply::Invalid => "validation_failed",
                            Apply::Failed => "apply_failed",
                        }
                        .into();
                        tx.send_replace(Arc::new(self.clone()));
                        retry = state == Apply::Failed && retries < 3;
                        if retry {
                            retries += 1;
                            sleep(Duration::from_secs(1 << retries)).await;
                        }
                        backoff = 1;
                    }
                    Err(e) => {
                        // A frozen project denies all reads. Keep the loaded snapshot and
                        // fetch again after thaw, even when the version has not changed.
                        if e.to_string() == "project_frozen" {
                            retry = true;
                            sleep(Duration::from_millis(5000 + rand::random::<u64>() % 1000)).await;
                            continue;
                        }
                        let status = match e.to_string().as_str() {
                            "unauthorized" => "unauthorized",
                            "incompatible" => "incompatible",
                            _ => "stale",
                        };
                        eprintln!("Meridian {status}");
                        if status == "unauthorized" {
                            return;
                        }
                        if status == "incompatible" || status == "stale" {
                            retry = true;
                            self.request.status = status.into();
                            tx.send_replace(Arc::new(self.clone()));
                        }
                        sleep(Duration::from_millis(
                            backoff * 1000 + rand::random::<u64>() % 500,
                        ))
                        .await;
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
