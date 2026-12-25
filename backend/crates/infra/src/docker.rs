use super::*;
use reqwest::{Certificate, Client, Identity, StatusCode, redirect::Policy};
use serde::Deserialize;
use std::{collections::BTreeMap, fs, net::SocketAddrV4, path::Path};

const LABEL: &str = "tech.digidoug.meridian.deployment";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyHost {
    id: String,
    address: SocketAddrV4,
}

struct Engine {
    base: String,
    client: Client,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct Container {
    id: String,
    names: Vec<String>,
    image: String,
    state: String,
    labels: Option<BTreeMap<String, String>>,
}

impl Container {
    fn managed(&self, deployment: &str) -> bool {
        self.id.len() == 64
            && self.id.bytes().all(|c| c.is_ascii_hexdigit())
            && self
                .labels
                .as_ref()
                .and_then(|m| m.get(LABEL))
                .is_some_and(|v| v == deployment)
    }

    fn name(&self) -> &str {
        self.names.first().map_or("", |s| s.trim_start_matches('/'))
    }

    pub(super) fn summary(&self) -> V {
        let actions = [
            DockerAction::Start,
            DockerAction::Stop,
            DockerAction::Restart,
            DockerAction::Remove,
        ]
        .into_iter()
        .filter(|action| action.allowed(&self.state))
        .collect::<Vec<_>>();
        json!({"id":self.id,"name":self.name(),"image":self.image,"state":self.state,"actions":actions})
    }
}

impl Engine {
    fn load(address: SocketAddrV4, dir: &Path) -> Result<Self> {
        let mut pem = fs::read(dir.join("cert.pem"))?;
        pem.push(b'\n');
        pem.extend(fs::read(dir.join("key.pem"))?);
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .tls_built_in_root_certs(false)
            .add_root_certificate(Certificate::from_pem(&fs::read(dir.join("ca.pem"))?)?)
            .identity(Identity::from_pem(&pem)?)
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(11))
            .build()?;
        Ok(Self {
            base: format!("https://{}/v1.44/containers", address),
            client,
        })
    }

    async fn list(&self, deployment: &str) -> Result<Vec<Container>> {
        let filters = json!({"label":[format!("{LABEL}={deployment}")]});
        let mut res = self
            .client
            .get(format!("{}/json", self.base))
            .query(&[("all", "1"), ("filters", &filters.to_string())])
            .timeout(Duration::from_secs(3))
            .send()
            .await?;
        ensure!(res.status() == StatusCode::OK);
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await? {
            ensure!(bytes.len() + chunk.len() <= 8 * 1024 * 1024);
            bytes.extend(chunk);
        }
        let mut rows: Vec<Container> = serde_json::from_slice(&bytes)?;
        rows.retain(|row| row.managed(deployment));
        rows.sort_by(|a, b| a.name().cmp(b.name()));
        Ok(rows)
    }

    async fn execute(&self, id: &str, action: DockerAction) -> Result<()> {
        let url = format!("{}/{id}", self.base);
        let req = match action {
            DockerAction::Start => self.client.post(format!("{url}/start")),
            DockerAction::Stop => self.client.post(format!("{url}/stop")),
            DockerAction::Restart => self.client.post(format!("{url}/restart")),
            DockerAction::Remove => self.client.delete(url),
        };
        match req.send().await.context("docker_unavailable")?.status() {
            StatusCode::NO_CONTENT => Ok(()),
            StatusCode::CONFLICT | StatusCode::NOT_FOUND | StatusCode::NOT_MODIFIED => {
                anyhow::bail!("conflict")
            }
            _ => anyhow::bail!("docker_unavailable"),
        }
    }
}

pub(super) fn unique_host(err: sqlx::Error) -> anyhow::Error {
    if err
        .as_database_error()
        .is_some_and(|e| e.is_unique_violation())
    {
        anyhow::anyhow!("docker_duplicate")
    } else {
        err.into()
    }
}

async fn insert_host(tx: &mut Tx<'_>, deployment: &str, host: &DockerHost) -> Result<i64> {
    sqlx::query_scalar(
        "INSERT INTO docker_hosts(deployment,name,address,profile)
            VALUES($1,$2,$3,$4) RETURNING id",
    )
    .bind(deployment)
    .bind(&host.name)
    .bind(host.address.to_string())
    .bind(&host.profile)
    .fetch_one(&mut **tx)
    .await
    .map_err(unique_host)
}

impl Service {
    pub async fn with_docker(mut self, dir: &Path, serve: bool) -> Result<Self> {
        ensure!(dir.is_dir(), "invalid Docker certificate directory");
        self.docker = Some(dir.to_owned());
        let legacy = dir.join("hosts.json");
        if serve && legacy.try_exists()? {
            // Import once per deployment, including when all imported hosts are later deleted.
            let mut tx = self.db.begin().await?;
            sqlx::query("LOCK TABLE docker_hosts IN SHARE ROW EXCLUSIVE MODE")
                .execute(&mut *tx)
                .await?;
            let imported:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM audit_events WHERE action='docker.import' AND metadata->>'deployment'=$1)")
                .bind(&self.deployment).fetch_one(&mut *tx).await?;
            if !imported {
                let hosts: Vec<LegacyHost> = serde_json::from_slice(&fs::read(legacy)?)?;
                for h in hosts {
                    let host = DockerHost {
                        name: h.id.clone(),
                        profile: h.id,
                        address: h.address,
                    };
                    host.validate(&self.deployment)?;
                    insert_host(&mut tx, &self.deployment, &host).await?;
                }
                sqlx::query("INSERT INTO audit_events(actor,action,metadata) VALUES('system','docker.import',$1)")
                    .bind(json!({"deployment":self.deployment})).execute(&mut *tx).await?;
            }
            tx.commit().await?;
        }
        Ok(self)
    }

    async fn engine(&self, host: &DockerHost) -> Result<Engine> {
        host.validate(&self.deployment)?;
        let dir = self
            .docker
            .as_ref()
            .context("docker_profile")?
            .join(&host.profile);
        let address = host.address;
        tokio::task::spawn_blocking(move || Engine::load(address, &dir))
            .await?
            .context("docker_profile")
    }

    async fn host_catalog(&self) -> Result<V> {
        let hosts=sqlx::query_scalar::<_,V>("SELECT jsonb_build_object('id',id::text,'revision',h.revision::text,
                'name',name,'address',coalesce(address,''),'profile',coalesce(profile,''),'agent',address IS NULL,
                'bound',a.host_id IS NOT NULL,'online',coalesce(a.seen_at>now()-interval '35 seconds',false))
                FROM docker_hosts h LEFT JOIN compose_agents a ON h.id=a.host_id AND a.revision=h.revision WHERE deployment=$1 ORDER BY name")
            .bind(&self.deployment).fetch_all(&self.db).await?;
        let mut profiles = vec![];
        if let Some(dir) = &self.docker {
            for entry in fs::read_dir(dir)? {
                let entry = entry?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if code(&name)
                    && entry.file_type()?.is_dir()
                    && ["ca.pem", "key.pem", "cert.pem"]
                        .iter()
                        .all(|p| entry.path().join(p).is_file())
                {
                    profiles.push(name);
                }
            }
            profiles.sort();
        }
        Ok(json!({"hosts":hosts,"profiles":profiles}))
    }

    pub async fn docker_host(&self, uid: i64, v: &V) -> Result<V> {
        ensure!(v["deployment"] == self.deployment, "forbidden");
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, uid).await?;
        let op = string(v, "op")?;
        if matches!(op, "agent" | "invite") {
            return self.invite_agent(tx, uid, v).await;
        }
        let host_id = if op == "rename" {
            let name = string(v, "name")?;
            DockerHost::validate_name(name)?;
            sqlx::query_scalar("UPDATE docker_hosts SET name=$4 WHERE deployment=$1 AND id=$2 AND revision=$3 AND address IS NULL RETURNING id")
               .bind(&self.deployment).bind(id(v,"host")?).bind(id(v,"revision")?).bind(name)
               .fetch_optional(&mut *tx).await.map_err(unique_host)?.context("conflict")?
        } else if op == "delete" {
            sqlx::query_scalar::<_, i64>(
                "DELETE FROM docker_hosts WHERE deployment=$1 AND id=$2 AND revision=$3
                AND (busy_until IS NULL OR busy_until<now()) RETURNING id",
            )
            .bind(&self.deployment)
            .bind(id(v, "host")?)
            .bind(id(v, "revision")?)
            .fetch_optional(&mut *tx)
            .await?
            .context("conflict")?
        } else {
            let host: DockerHost = serde_json::from_value(v["item"].clone())?;
            host.validate(&self.deployment)?;
            match op {
                "test" => {
                    audit(&mut tx,None,None,uid,"docker.test",json!({"deployment":self.deployment,"address":host.address,"profile":host.profile})).await?;
                    tx.commit().await?;
                    let rows=self.engine(&host).await?.list(&self.deployment).await.context("docker_unavailable")?;
                    return Ok(json!({"count":rows.len()}));
                }
                "create" => insert_host(&mut tx,&self.deployment,&host).await?,
                "update" => sqlx::query_scalar("UPDATE docker_hosts SET name=$4,address=$5,profile=$6,revision=revision+1,join_digest=NULL,join_until=NULL
                    WHERE deployment=$1 AND id=$2 AND revision=$3 AND address IS NOT NULL AND NOT ssh_managed AND (busy_until IS NULL OR busy_until<now()) RETURNING id")
                    .bind(&self.deployment).bind(id(v,"host")?).bind(id(v,"revision")?)
                    .bind(host.name).bind(host.address.to_string()).bind(host.profile)
                    .fetch_optional(&mut *tx).await.map_err(unique_host)?.context("conflict")?,
                _=>anyhow::bail!("invalid")
            }
        };
        audit(
            &mut tx,
            None,
            None,
            uid,
            &format!("docker.host.{op}"),
            json!({"deployment":self.deployment,"host":host_id.to_string()}),
        )
        .await?;
        tx.commit().await?;
        Ok(json!({"id":host_id.to_string()}))
    }

    pub async fn docker(&self, uid: i64, v: &V, write: bool) -> Result<V> {
        ensure!(v["deployment"] == self.deployment, "forbidden");
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, uid).await?;
        if !write && v.get("host").is_none() {
            tx.commit().await?;
            return self.host_catalog().await;
        }
        let hid = id(v, "host")?;
        let revision = id(v, "revision")?;
        let entry=sqlx::query("SELECT name,address,profile,coalesce(busy_until>now(),false) AS busy, EXISTS(
             SELECT 1 FROM compose_agents a WHERE a.host_id=h.id AND a.revision=h.revision AND a.seen_at>now()-interval '35 seconds'
             ) AS online FROM docker_hosts h WHERE deployment=$1 AND id=$2 AND revision=$3 FOR UPDATE")
            .bind(&self.deployment).bind(hid).bind(revision).fetch_optional(&mut *tx).await?.context("conflict")?;
        if entry.get::<Option<String>, _>("address").is_none() {
            ensure!(entry.get::<bool, _>("online"), "docker_unavailable");
            ensure!(!entry.get::<bool, _>("busy"), "busy");
            return self.agent_docker(tx, uid, v, write).await;
        }
        tx.commit().await?;
        let host = DockerHost {
            name: entry.get("name"),
            address: entry.get::<String, _>("address").parse()?,
            profile: entry.get("profile"),
        };
        let engine = self.engine(&host).await?;
        let list = engine
            .list(&self.deployment)
            .await
            .context("docker_unavailable")?;
        if !write {
            return Ok(
                json!({"containers":list.iter().map(Container::summary).collect::<Vec<_>>()}),
            );
        }
        let action: DockerAction = serde_json::from_value(v["action"].clone())?;
        let row = list
            .iter()
            .find(|c| v["id"] == c.id && v["name"] == c.name() && v["state"] == c.state)
            .context("conflict")?;
        ensure!(action.allowed(&row.state), "conflict");
        // Claim this revision across replicas, without holding a transaction over Docker I/O.
        let operation = token();
        let mut meta = json!({"operation":operation,"deployment":self.deployment,"host":hid.to_string(),
            "server":host.name,"id":row.id,"name":row.name(),"action":action,"state":row.state});
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, uid).await?;
        sqlx::query("UPDATE docker_hosts SET operation=$4,busy_until=now()+interval '20 seconds'
            WHERE deployment=$1 AND id=$2 AND revision=$3 AND address IS NOT NULL AND (busy_until IS NULL OR busy_until<now()) RETURNING id")
            .bind(&self.deployment).bind(hid).bind(revision).bind(&operation)
            .fetch_optional(&mut *tx).await?.context("conflict")?;
        audit(&mut tx, None, None, uid, "docker.request", meta.clone()).await?;
        tx.commit().await?;
        let outcome = engine.execute(&row.id, action).await;
        meta["confirmed"] = json!(outcome.is_ok());
        let mut tx = self.db.begin().await?;
        sqlx::query(
            "UPDATE docker_hosts SET operation=NULL,busy_until=NULL WHERE id=$1 AND operation=$2",
        )
        .bind(hid)
        .bind(operation)
        .execute(&mut *tx)
        .await?;
        audit(&mut tx, None, None, uid, "docker.result", meta).await?;
        tx.commit().await?;
        outcome?;
        Ok(json!({"ok":true}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_by_exact_deployment_and_redacts_container_details() {
        let mut row:Container = serde_json::from_value(json!({"Id":"a".repeat(64),"Names":["/web"],"Image":"web:1","State":"running","Labels":{(LABEL):"test","other":"private"},"Command":"hidden"})).unwrap();
        assert!(row.managed("test"));
        assert!(!row.managed("production"));
        assert_eq!(
            row.summary(),
            json!({"id":row.id,"name":"web","image":"web:1","state":"running","actions":["stop","restart"]})
        );
        row.id = "../untrusted".into();
        assert!(!row.managed("test"));
        row.labels = None;
        assert!(!row.managed("test"));
    }
}
