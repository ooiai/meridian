mod tasks;
pub(super) mod terminal;
mod transport;
use super::*;
use meridian_domain::ssh as rules;
use serde::{Deserialize, Serialize};
use tokio::time::timeout;
use transport::Session;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Login {
    username: String,
    kind: String,
    secret: String,
    passphrase: Option<String>,
}
impl Login {
    fn validate(&self) -> Result<()> {
        rules::username(&self.username)?;
        ensure!(
            !self.secret.is_empty()
                && self.secret.len() <= 65536
                && matches!(self.kind.as_str(), "password" | "key")
                && self.passphrase.as_ref().is_none_or(|p| p.len() <= 4096),
            "invalid"
        );
        Ok(())
    }
}

struct EncryptedLogin {
    key: String,
    username: String,
    kind: String,
    cipher: Vec<u8>,
}

fn address(v: &V) -> Result<std::net::SocketAddr> {
    rules::target(string(v, "ip")?, serde_json::from_value(v["port"].clone())?)
}
fn reference(v: &V) -> Result<Option<i64>> {
    if v["host"].is_null() {
        Ok(None)
    } else {
        Ok(Some(id(v, "host")?))
    }
}

impl Service {
    fn ssh_input_key(&self, uid: i64) -> crypto_box::SecretKey {
        let material = mac(
            &self.root,
            "meridian/ssh-input/v1",
            format!("{}:{uid}", self.deployment).as_bytes(),
        );
        crypto_box::SecretKey::from_bytes(hex::FromHex::from_hex(material).expect("HMAC"))
    }

    pub async fn servers(&self, uid: i64, v: &V) -> Result<V> {
        ensure!(v["deployment"] == self.deployment, "forbidden");
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, uid).await?;
        if let Some(task) = v["wait"].as_str() {
            let host = id(v, "host")?;
            tx.commit().await?;
            let wake = self.compose_wake.notified();
            let query = "SELECT CASE WHEN busy_until<now() AND operation=ssh_task THEN 'timeout' ELSE ssh_stage END FROM docker_hosts WHERE id=$1 AND deployment=$2 AND ssh_task=$3";
            let current = || {
                sqlx::query_scalar::<_, String>(query)
                    .bind(host)
                    .bind(&self.deployment)
                    .bind(task)
                    .fetch_optional(&self.db)
            };
            let mut stage = current().await?.context("conflict")?;
            if v["stage"] == stage
                && matches!(stage.as_str(), "checking" | "uploading" | "discovering")
            {
                let _ = timeout(Duration::from_secs(9), wake).await;
                stage = current().await?.context("conflict")?;
            }
            return Ok(json!({"stage":stage}));
        }
        let hosts:Vec<V>=sqlx::query_scalar("SELECT jsonb_build_object('id',h.id::text,'revision',h.revision::text,'name',h.name,
      'agent',address IS NULL,'address',address,'bound',a.host_id IS NOT NULL,'online',coalesce(a.seen_at>now()-interval '35 seconds',false),
      'projects',CASE WHEN jsonb_typeof(a.projects)='object' THEN (SELECT count(*) FROM jsonb_object_keys(a.projects)) ELSE jsonb_array_length(a.projects) END,
      'version',a.agent_version,'ip',ssh_ip,'port',ssh_port,'pin',ssh_pin,'credential',ssh_credential,'username',coalesce(c.username,ssh_username),
      'checked',ssh_checked_at,'ssh_revision',ssh_revision::text,'managed',ssh_managed,
      'stage',CASE WHEN busy_until<now() AND operation=ssh_task THEN 'timeout' ELSE ssh_stage END,'task',ssh_task)
      FROM docker_hosts h LEFT JOIN compose_agents a ON a.host_id=h.id AND a.revision=h.revision LEFT JOIN ssh_credentials c ON c.deployment=h.deployment AND c.id=h.ssh_credential
      WHERE h.deployment=$1 ORDER BY h.name").bind(&self.deployment).fetch_all(&mut *tx).await?;
        let credentials:Vec<V>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'name',name,'username',username,'kind',kind,'revision',revision::text,
      'uses',(SELECT count(*) FROM docker_hosts h WHERE h.deployment=c.deployment AND h.ssh_credential=c.id)) FROM ssh_credentials c WHERE deployment=$1 ORDER BY name")
        .bind(&self.deployment).fetch_all(&mut *tx).await?;
        let origins: V =
            sqlx::query_scalar("SELECT origins FROM agent_endpoints WHERE deployment=$1")
                .bind(&self.deployment)
                .fetch_optional(&mut *tx)
                .await?
                .unwrap_or(json!([]));
        Ok(
            json!({"hosts":hosts,"credentials":credentials,"origins":origins,"input_key":hex::encode(self.ssh_input_key(uid).public_key().as_bytes())}),
        )
    }

    fn temporary(&self, uid: i64, v: &V) -> Result<Login> {
        let bytes = hex::decode(string(v, "sealed")?)?;
        ensure!(bytes.len() < 100000, "invalid");
        let plain = self
            .ssh_input_key(uid)
            .unseal(&bytes)
            .ok()
            .context("invalid")?;
        let login: Login = serde_json::from_slice(&plain)?;
        login.validate()?;
        Ok(login)
    }

    async fn saved_login(&self, tx: &mut Tx<'_>, key: &str, revision: i64) -> Result<Login> {
        let cipher: Vec<u8> = sqlx::query_scalar(
            "SELECT ciphertext FROM ssh_credentials WHERE deployment=$1 AND id=$2 AND revision=$3",
        )
        .bind(&self.deployment)
        .bind(key)
        .bind(revision)
        .fetch_optional(&mut **tx)
        .await?
        .context("conflict")?;
        serde_json::from_slice(&open(
            &self.root,
            &format!("ssh:{}:{key}", self.deployment),
            &cipher,
        )?)
        .map_err(Into::into)
    }

    fn encrypt_login(&self, key: String, login: &Login) -> Result<EncryptedLogin> {
        let cipher = seal(
            &self.root,
            &format!("ssh:{}:{key}", self.deployment),
            &serde_json::to_vec(login)?,
        )?;
        Ok(EncryptedLogin {
            key,
            username: login.username.clone(),
            kind: login.kind.clone(),
            cipher,
        })
    }

    async fn write_credential(
        &self,
        tx: &mut Tx<'_>,
        uid: i64,
        name: &str,
        login: EncryptedLogin,
        revision: Option<i64>,
    ) -> Result<String> {
        DockerHost::validate_name(name)?;
        let sql = if revision.is_none() {
            "INSERT INTO ssh_credentials(deployment,id,name,username,kind,ciphertext) VALUES($1,$2,$3,$4,$5,$6) RETURNING id"
        } else {
            "UPDATE ssh_credentials SET name=$3,username=$4,kind=$5,ciphertext=$6,revision=revision+1 WHERE deployment=$1 AND id=$2 AND revision=$7
            AND (username=$4 OR NOT EXISTS(SELECT 1 FROM docker_hosts WHERE deployment=$1 AND ssh_credential=$2 AND (ssh_managed OR busy_until>now()))) RETURNING id"
        };
        let mut q = sqlx::query(sql)
            .bind(&self.deployment)
            .bind(&login.key)
            .bind(name)
            .bind(login.username)
            .bind(login.kind)
            .bind(login.cipher);
        if let Some(revision) = revision {
            q = q.bind(revision);
        }
        q.fetch_optional(&mut **tx)
            .await
            .map_err(docker::unique_host)?
            .context("conflict")?;
        audit(
            tx,
            None,
            None,
            uid,
            "ssh.credential",
            json!({"deployment":self.deployment,"credential":login.key}),
        )
        .await?;
        Ok(login.key)
    }

    async fn credential_action(&self, mut tx: Tx<'_>, uid: i64, op: &str, v: &V) -> Result<V> {
        let key = if op == "delete_credential" {
            let key = string(v, "credential")?;
            sqlx::query("DELETE FROM ssh_credentials WHERE deployment=$1 AND id=$2 AND revision=$3 RETURNING id")
          .bind(&self.deployment).bind(key).bind(id(v,"revision")?).fetch_optional(&mut *tx).await.map_err(|err| {
            if err.as_database_error().is_some_and(|db|db.is_foreign_key_violation()) {
                anyhow::anyhow!("resource_in_use")
            } else { err.into() }
          })?.context("conflict")?;
            audit(
                &mut tx,
                None,
                None,
                uid,
                "ssh.delete_credential",
                json!({"deployment":self.deployment,"credential":key}),
            )
            .await?;
            key.to_owned()
        } else {
            let (key, revision) = if v["credential"].is_null() {
                (token(), None)
            } else {
                (
                    string(v, "credential")?.to_owned(),
                    Some(id(v, "revision")?),
                )
            };
            let login = self.encrypt_login(key, &self.temporary(uid, v)?)?;
            self.write_credential(&mut tx, uid, string(v, "name")?, login, revision)
                .await?
        };
        tx.commit().await?;
        Ok(json!({"id":key}))
    }

    pub async fn ssh_action(&self, uid: i64, v: &V) -> Result<V> {
        ensure!(v["deployment"] == self.deployment, "forbidden");
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, uid).await?;
        let op = string(v, "op")?;
        match op {
            "credential" | "delete_credential" => {
                return self.credential_action(tx, uid, op, v).await;
            }
            "settings" => {
                let origins: Vec<String> = serde_json::from_value(v["origins"].clone())?;
                ensure!(origins.len() <= 2, "invalid");
                for origin in origins {
                    rules::origin(&origin)?;
                }
                sqlx::query("INSERT INTO agent_endpoints(deployment,origins) VALUES($1,$2) ON CONFLICT(deployment) DO UPDATE SET origins=$2")
              .bind(&self.deployment).bind(&v["origins"]).execute(&mut *tx).await?;
                audit(
                    &mut tx,
                    None,
                    None,
                    uid,
                    "ssh.settings",
                    json!({"deployment":self.deployment}),
                )
                .await?;
                tx.commit().await?;
                return Ok(json!({"ok":true}));
            }
            "fingerprint" | "test" | "save" | "install" | "restart" | "update" | "uninstall" => {}
            _ => anyhow::bail!("invalid"),
        }
        let addr = address(v)?;
        let host = reference(v)?;
        let old: Option<String> = sqlx::query_scalar(
            "SELECT ssh_pin FROM docker_hosts WHERE deployment=$1 AND ssh_ip=$2 AND ssh_port=$3",
        )
        .bind(&self.deployment)
        .bind(addr.ip().to_string())
        .bind(i32::from(addr.port()))
        .fetch_optional(&mut *tx)
        .await?;
        audit(
            &mut tx,
            None,
            None,
            uid,
            &format!("ssh.{op}.request"),
            json!({"deployment":self.deployment,"host":host,"endpoint":addr}),
        )
        .await?;
        if op == "fingerprint" {
            tx.commit().await?;
            let pin = timeout(Duration::from_secs(7), transport::fingerprint(addr))
                .await
                .context("ssh_unreachable")??;
            ensure!(old.is_none_or(|p| p == pin), "ssh_changed");
            return Ok(json!({"pin":pin}));
        }
        let pin = string(v, "pin")?;
        ensure!(old.is_none_or(|p| p == pin), "ssh_changed");
        // Older consoles explicitly promised that inline secrets were temporary.
        let save = match v.get("save_credential") {
            None => false,
            Some(value) => value.as_bool().context("invalid")?,
        };
        let credential = v["credential"].as_str();
        ensure!(credential.is_none() || v["sealed"].is_null(), "invalid");
        ensure!(
            !save || (credential.is_none() && matches!(op, "save" | "install")),
            "invalid"
        );
        let login = match credential {
            Some(key) => {
                self.saved_login(&mut tx, key, id(v, "credential_revision")?)
                    .await?
            }
            None => self.temporary(uid, v)?,
        };
        if let Some(host) = host {
            let row = sqlx::query(
                "SELECT ssh_pin,ssh_managed,ssh_username FROM docker_hosts
                WHERE deployment=$1 AND id=$2 AND revision=$3 AND ssh_revision=$4",
            )
            .bind(&self.deployment)
            .bind(host)
            .bind(id(v, "revision")?)
            .bind(id(v, "ssh_revision")?)
            .fetch_optional(&mut *tx)
            .await?
            .context("conflict")?;
            ensure!(
                row.get::<Option<String>, _>("ssh_pin")
                    .is_none_or(|saved| saved == pin),
                "ssh_changed"
            );
            if row.get::<bool, _>("ssh_managed") {
                ensure!(
                    row.get::<String, _>("ssh_username") == login.username,
                    "conflict"
                );
            }
        }
        let fresh = save
            .then(|| self.encrypt_login(token(), &login))
            .transpose()?;
        let username = login.username.clone();
        tx.commit().await?;
        let session = timeout(Duration::from_secs(10), Session::connect(addr, pin, login))
            .await
            .context("ssh_unreachable")??;
        if op == "test" {
            // Exercise the same PTY and shell requests as the browser. Never send a command.
            let probe = timeout(
                Duration::from_secs(8),
                terminal::Terminal::open(session, 80, 24),
            )
            .await
            .context("ssh_timeout")??;
            let _ = timeout(Duration::from_secs(2), probe.close()).await;
            let mut tx = self.db.begin().await?;
            admin::require_admin(&mut tx, uid).await?;
            audit(
                &mut tx,
                None,
                None,
                uid,
                "ssh.test.ok",
                json!({"deployment":self.deployment,"host":host}),
            )
            .await?;
            tx.commit().await?;
            return Ok(json!({"ok":true,"shell":true}));
        }
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, uid).await?;
        let name = string(v, "name")?;
        DockerHost::validate_name(name)?;
        let host = if let Some(host) = host {
            let row=sqlx::query("SELECT ssh_pin,ssh_managed FROM docker_hosts
            WHERE deployment=$1 AND id=$2 AND revision=$3 AND ssh_revision=$4 AND (busy_until IS NULL OR busy_until<now()) FOR UPDATE")
            .bind(&self.deployment).bind(host).bind(id(v,"revision")?).bind(id(v,"ssh_revision")?).fetch_optional(&mut *tx).await?.context("conflict")?;
            if !matches!(op, "save" | "install") {
                ensure!(
                    row.get::<bool, _>("ssh_managed")
                        && row.get::<Option<String>, _>("ssh_pin").as_deref() == Some(pin),
                    "conflict"
                );
            }
            if let Some(saved) = row.get::<Option<String>, _>("ssh_pin") {
                ensure!(saved == pin, "ssh_changed");
            }
            host
        } else {
            ensure!(matches!(op, "save" | "install"), "invalid");
            sqlx::query_scalar(
                "INSERT INTO docker_hosts(deployment,name) VALUES($1,$2) RETURNING id",
            )
            .bind(&self.deployment)
            .bind(name)
            .fetch_one(&mut *tx)
            .await
            .map_err(docker::unique_host)?
        };
        if let Some(key) = credential {
            sqlx::query("SELECT id FROM ssh_credentials WHERE deployment=$1 AND id=$2 AND revision=$3 FOR SHARE")
         .bind(&self.deployment).bind(key).bind(id(v,"credential_revision")?).fetch_optional(&mut *tx).await?.context("conflict")?;
        }
        // Create a separate credential, never overwrite one shared by other hosts.
        let credential = if let Some(login) = fresh {
            let label = format!(
                "{} · {}",
                name.chars().take(53).collect::<String>(),
                &login.key[..8]
            );
            Some(
                self.write_credential(&mut tx, uid, &label, login, None)
                    .await?,
            )
        } else {
            credential.map(str::to_owned)
        };
        let ssh_revision: i64 = sqlx::query_scalar("UPDATE docker_hosts SET name=$2,ssh_ip=$3,ssh_port=$4,ssh_username=$5,ssh_pin=$6,ssh_credential=$7,ssh_checked_at=now(),ssh_revision=ssh_revision+1 WHERE id=$1 RETURNING ssh_revision")
        .bind(host).bind(name).bind(addr.ip().to_string()).bind(i32::from(addr.port())).bind(username).bind(pin).bind(&credential)
        .fetch_one(&mut *tx).await.map_err(docker::unique_host)?;
        audit(
            &mut tx,
            None,
            None,
            uid,
            "ssh.host.save",
            json!({"deployment":self.deployment,"host":host}),
        )
        .await?;
        if op == "save" {
            tx.commit().await?;
            return Ok(
                json!({"id":host.to_string(),"credential":credential,"ssh_revision":ssh_revision.to_string()}),
            );
        }
        self.start_ssh(tx, uid, host, op, session).await
    }
}
