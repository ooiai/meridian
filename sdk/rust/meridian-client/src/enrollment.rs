//! A shared, non-secret profile. Each replica owns a separate persistent state directory.
use super::{Bootstrap, Contract, MeridianClient, Scope, rotation};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{fs, path::PathBuf, sync::Arc, time::Duration};

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Enrollment {
    pub endpoint: String,
    pub deployment: String,
    pub scope: Scope,
    pub contract: Contract,
    pub token_file: PathBuf,
    pub state_dir: PathBuf,
    pub ca_file: Option<PathBuf>,
}

impl MeridianClient {
    pub fn bootstrap(&self) -> &Bootstrap {
        &self.config
    }

    /// Register once. The token is needed only while an enrollment is pending.
    /// A revoked or expired installed credential never triggers re-enrollment.
    pub async fn enroll(profile: Enrollment, build: String) -> Result<Self> {
        let dir = &profile.state_dir;
        let mut options = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            options.mode(0o700);
        }
        options.recursive(true).create(dir)?;
        let metadata = dir.symlink_metadata()?;
        ensure!(metadata.is_dir(), "invalid state directory");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            ensure!(
                metadata.permissions().mode() & 0o077 == 0,
                "private state directory required"
            );
        }
        let lock = fs::File::open(dir)?;
        lock.try_lock().context("instance state already in use")?;
        let identity = dir.join("identity.json");
        let secret = dir.join("client.secret");
        let pending = dir.join("pending.secret");
        let mut cfg = Bootstrap {
            endpoint: profile.endpoint,
            deployment: profile.deployment,
            scope: profile.scope,
            supported: vec![profile.contract],
            instance: String::new(),
            credential_file: secret.clone(),
            ca_file: profile.ca_file,
        };
        let existing = identity.try_exists()?;
        if existing {
            let saved: Bootstrap =
                serde_json::from_slice(&fs::read(&identity)?).context("invalid instance state")?;
            ensure!(
                saved.scope == cfg.scope
                    && saved.deployment == cfg.deployment
                    && saved.endpoint == cfg.endpoint,
                "instance belongs to another cluster or origin"
            );
            cfg.instance = saved.instance;
        } else {
            ensure!(!secret.try_exists()?, "missing instance identity");
            cfg.instance = format!("node-{}", hex::encode(rand::random::<[u8; 12]>()));
        }
        let mut client = Self::new(cfg, build)?;
        client.instance_lock = Some(Arc::new(lock));
        if !secret.try_exists()? {
            if !existing {
                rotation::write_private(&pending, &hex::encode(rand::random::<[u8; 32]>()))?;
                rotation::write_private(&identity, &serde_json::to_string(&client.config)?)?;
            }
            ensure!(
                rotation::writable(&pending),
                "missing or unsafe pending key"
            );
            let key = fs::read_to_string(&pending)?;
            ensure!(hex_key(&key), "invalid pending key");
            // A previous response may have been lost after the transaction committed.
            // The staged key can prove ownership even after the invitation expired.
            let registered = if existing {
                match client.send("get", &key, "").await {
                    Err(super::SyncError::Unauthorized) => false,
                    result => {
                        client.validate(result?)?;
                        // The next heartbeat repairs the public ID after a lost receipt.
                        if !secret.with_extension("id").try_exists()? {
                            rotation::write_private(&secret.with_extension("id"), "")?;
                        }
                        true
                    }
                }
            } else {
                false
            };
            if !registered {
                let token =
                    fs::read_to_string(profile.token_file).context("missing enrollment token")?;
                let token = token.trim();
                ensure!(
                    token.strip_prefix("mrj_").is_some_and(hex_key),
                    "invalid enrollment token"
                );
                client.register(token, &key).await?;
            }
            fs::rename(&pending, &secret)?;
            rotation::sync_parent(&secret)?;
        }
        ensure!(rotation::writable(&secret), "unsafe instance key");
        Ok(client.with_automatic_rotation())
    }

    async fn register(&self, token: &str, key: &str) -> Result<()> {
        let cfg = &self.config;
        let url = format!(
            "{}/internal/v1/config/enroll",
            cfg.endpoint.trim_end_matches('/')
        );
        let response = self
            .http
            .post(url)
            .timeout(Duration::from_secs(8))
            .bearer_auth(token)
            .json(
                &json!({"deployment":cfg.deployment,"scope":cfg.scope,"contract":cfg.supported[0],
                "instance":cfg.instance,"digest":hex::encode(Sha256::digest(key.as_bytes()))}),
            )
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("enrollment unavailable"))?;
        ensure!(
            response.status().as_u16() == 200,
            "enrollment rejected (HTTP {})",
            response.status().as_u16()
        );
        #[derive(Deserialize)]
        struct Receipt {
            public_id: String,
        }
        let receipt = response
            .json::<Receipt>()
            .await
            .context("invalid enrollment response")?;
        ensure!(
            receipt.public_id.len() == 16
                && receipt.public_id.bytes().all(|c| c.is_ascii_hexdigit()),
            "invalid key id"
        );
        rotation::write_private(
            &cfg.credential_file.with_extension("id"),
            &receipt.public_id,
        )?;
        Ok(())
    }
}

fn hex_key(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
