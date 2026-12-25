use super::*;
use meridian_domain::compose::{Document, project_name};

struct Stack<'a> {
    host: i64,
    rev: i64,
    name: &'a str,
}

impl Stack<'_> {
    fn context(&self, job: i64) -> String {
        format!("compose:{}:{}:{}:{job}", self.host, self.rev, self.name)
    }
    fn read(&self, key: &[u8], row: &PgRow) -> Result<Document> {
        let data: Vec<u8> = row.try_get("document")?;
        Ok(serde_json::from_slice(&open(
            key,
            &self.context(row.get("id")),
            &data,
        )?)?)
    }
    async fn version(
        &self,
        tx: &mut Tx<'_>,
        number: Option<i64>,
        preview: bool,
    ) -> Result<Option<PgRow>> {
        Ok(sqlx::query("SELECT * FROM compose_jobs WHERE host_id=$1 AND revision=$2 AND project=$3 AND state='ok'
            AND (action='preview')=$4 AND ($5::bigint IS NULL OR id=$5) ORDER BY id DESC LIMIT 1")
            .bind(self.host)
            .bind(self.rev)
            .bind(self.name)
            .bind(preview)
            .bind(number)
            .fetch_optional(&mut **tx).await?)
    }
}

impl Service {
    pub async fn bind_agent(&self, host: i64, token: &str) -> Result<()> {
        ensure!(
            token.len() == 64 && token.bytes().all(|c| c.is_ascii_hexdigit()),
            "invalid"
        );
        let mut tx = self.db.begin().await?;
        let rev: i64 = sqlx::query_scalar("SELECT revision FROM docker_hosts WHERE deployment=$1 AND id=$2 AND (busy_until IS NULL OR busy_until<now()) FOR UPDATE")
            .bind(&self.deployment)
            .bind(host)
            .fetch_optional(&mut *tx).await?.context("conflict")?;
        sqlx::query("INSERT INTO compose_agents(host_id,revision,token_digest) VALUES($1,$2,$3)
            ON CONFLICT(host_id) DO UPDATE SET revision=$2,token_digest=$3,projects='[]',seen_at=NULL")
            .bind(host)
            .bind(rev)
            .bind(digest(token))
            .execute(&mut *tx).await?;
        sqlx::query(
            "INSERT INTO audit_events(actor,action,metadata) VALUES('system','compose.bind',$1)",
        )
        .bind(json!({"deployment":self.deployment,"host":host.to_string()}))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn compose(&self, uid: i64, v: &V, write: bool) -> Result<V> {
        ensure!(v["deployment"] == self.deployment, "forbidden");
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, uid).await?;
        if !write && v.get("host").is_none() {
            let hosts: Vec<V> = sqlx::query_scalar("SELECT jsonb_build_object('id',h.id::text,'name',h.name,'revision',h.revision::text,
                'online',coalesce(a.seen_at>now()-interval '35 seconds',false),'projects',coalesce(a.projects,'[]'))
                FROM docker_hosts h LEFT JOIN compose_agents a ON a.host_id=h.id AND a.revision=h.revision
                WHERE h.deployment=$1 ORDER BY h.name")
            .bind(&self.deployment)
            .fetch_all(&mut *tx).await?;
            return Ok(json!({"hosts":hosts}));
        }
        let stack = Stack {
            host: id(v, "host")?,
            rev: id(v, "revision")?,
            name: string(v, "project")?,
        };
        let host = sqlx::query("SELECT h.busy_until>now() AS busy,a.seen_at>now()-interval '35 seconds' AS online
            FROM docker_hosts h JOIN compose_agents a ON a.host_id=h.id AND h.revision=a.revision
            WHERE h.deployment=$1 AND h.id=$2 AND h.revision=$3 AND a.projects ? $4 FOR UPDATE OF h")
            .bind(&self.deployment)
            .bind(stack.host)
            .bind(stack.rev)
            .bind(stack.name)
            .fetch_optional(&mut *tx).await?.context("conflict")?;
        let current = stack.version(&mut tx, None, false).await?;
        let base = current.as_ref().map(|r| r.get::<i64, _>("id"));
        if !write {
            let history: Vec<V> = sqlx::query_scalar("SELECT jsonb_build_object('id',id::text,'action',action,'actor',actor::text,'target',target_id::text,
                'state',CASE WHEN state IN ('queued','running') AND created_at<now()-interval '3 minutes' THEN 'expired' ELSE state END,
                'detail',detail,'services',services,'time',created_at) FROM compose_jobs WHERE host_id=$1 AND revision=$2 AND project=$3 ORDER BY id DESC LIMIT 100")
                .bind(stack.host)
                .bind(stack.rev)
                .bind(stack.name)
                .fetch_all(&mut *tx).await?;
            let doc = current
                .as_ref()
                .map(|r| stack.read(&self.root, r))
                .transpose()?;
            let review = if let Some(job) = history.first()
                && job["action"] == "preview"
                && job["state"] == "ok"
                && id(job, "actor")? == uid
            {
                let row = stack
                    .version(&mut tx, Some(id(job, "id")?), true)
                    .await?
                    .context("conflict")?;
                Some(stack.read(&self.root, &row)?)
            } else {
                None
            };
            return Ok(
                json!({"base":base.map(|b|b.to_string()),"document":doc,"history":history,"review":review}),
            );
        }
        ensure!(
            host.get::<Option<bool>, _>("online") == Some(true)
                && host.get::<Option<bool>, _>("busy") != Some(true),
            "busy"
        );
        ensure!(v["base"] == json!(base.map(|b| b.to_string())), "conflict");
        let op = string(v, "op")?;
        let target = if v["target"].is_null() {
            None
        } else {
            Some(id(v, "target")?)
        };
        let mut services = json!([]);
        let (action, doc, target) = match op {
            "import" => ("import", None, None),
            "preview" => {
                let original = stack.read(&self.root, current.as_ref().context("conflict")?)?;
                let next = if target.is_some() {
                    stack.read(
                        &self.root,
                        &stack
                            .version(&mut tx, target, false)
                            .await?
                            .context("conflict")?,
                    )?
                } else {
                    serde_json::from_value(v["document"].clone())?
                };
                next.validate()?;
                ensure!(next.same_files(&original) && next != original, "invalid");
                ("preview", Some(next), target)
            }
            "deploy" => {
                let preview = stack
                    .version(&mut tx, Some(id(v, "preview")?), true)
                    .await?
                    .context("conflict")?;
                ensure!(
                    preview.get::<Option<i64>, _>("base_id") == base
                        && preview.get::<i64, _>("actor") == uid,
                    "conflict"
                );
                services = preview.get("services");
                let target = preview.get::<Option<i64>, _>("target_id");
                (
                    if target.is_some() {
                        "rollback"
                    } else {
                        "deploy"
                    },
                    Some(stack.read(&self.root, &preview)?),
                    target,
                )
            }
            _ => anyhow::bail!("invalid"),
        };
        sqlx::query("UPDATE compose_jobs SET state='expired',finished_at=now() WHERE host_id=$1 AND state IN ('queued','running') AND created_at<=now()-interval '3 minutes'")
            .bind(stack.host)
            .execute(&mut *tx).await?;
        let job: i64 = sqlx::query_scalar(
            "INSERT INTO compose_jobs(host_id,revision,project,actor,action,base_id,target_id,services)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
        )
        .bind(stack.host)
        .bind(stack.rev)
        .bind(stack.name)
        .bind(uid)
        .bind(action)
        .bind(base)
        .bind(target)
        .bind(services)
        .fetch_one(&mut *tx)
        .await?;
        if let Some(doc) = doc {
            sqlx::query("UPDATE compose_jobs SET document=$2 WHERE id=$1")
                .bind(job)
                .bind(seal(
                    &self.root,
                    &stack.context(job),
                    &serde_json::to_vec(&doc)?,
                )?)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("UPDATE docker_hosts SET operation=$2,busy_until=now()+interval '3 minutes' WHERE id=$1")
            .bind(stack.host)
            .bind(format!("compose-{job}"))
            .execute(&mut *tx).await?;
        let meta = json!({
            "deployment":self.deployment,"host":stack.host.to_string(),"project":stack.name,
            "action":action,"job":job.to_string(),"target":target
        });
        audit(&mut tx, None, None, uid, "compose.request", meta).await?;
        tx.commit().await?;
        self.compose_wake.notify_waiters();
        // A slow deployment survives an HTTP disconnect. Never replay a command.
        let _ = tokio::time::timeout(Duration::from_secs(6), async {
            loop {
                let wake = self.compose_wake.notified();
                let done = sqlx::query_scalar::<_, bool>(
                    "SELECT state NOT IN ('queued','running') FROM compose_jobs WHERE id=$1",
                )
                .bind(job)
                .fetch_one(&self.db)
                .await;
                if !matches!(done, Ok(false)) {
                    break;
                }
                wake.await;
            }
        })
        .await;
        Ok(json!({"id":job.to_string()}))
    }

    pub async fn compose_agent(&self, token: &str, op: &str, v: &V) -> Result<V> {
        ensure!(token.len() == 64, "unauthorized");
        let wake = self.compose_wake.notified();
        let mut tx = self.db.begin().await?;
        let (host, rev): (i64, i64) = sqlx::query_as("SELECT h.id,h.revision FROM docker_hosts h JOIN compose_agents a ON a.host_id=h.id AND h.revision=a.revision
            WHERE h.deployment=$1 AND a.token_digest=$2 FOR UPDATE OF h,a")
            .bind(&self.deployment)
            .bind(digest(token))
            .fetch_optional(&mut *tx).await?.context("unauthorized")?;
        if op == "next" {
            let names = v["projects"].as_array().context("invalid")?;
            ensure!(
                names.len() <= 100 && names.iter().all(|n| n.as_str().is_some_and(project_name)),
                "invalid"
            );
            sqlx::query(
                "UPDATE compose_agents SET projects=$2,seen_at=now() WHERE host_id=$1
                AND (projects<>$2 OR seen_at IS NULL OR seen_at<now()-interval '12 seconds')",
            )
            .bind(host)
            .bind(&v["projects"])
            .execute(&mut *tx)
            .await?;
            let row = sqlx::query("UPDATE compose_jobs SET state='running' WHERE host_id=$1 AND revision=$2 AND state='queued' AND created_at>now()-interval '25 seconds' RETURNING *")
                .bind(host)
                .bind(rev)
                .fetch_optional(&mut *tx).await?;
            if let Some(row) = row {
                let stack = Stack {
                    host,
                    rev,
                    name: row.get("project"),
                };
                let action: &str = row.get("action");
                let mut out = json!({"id":row.get::<i64,_>("id").to_string(),"project":stack.name,"action":action});
                if action != "import" {
                    out["services"] = row.get("services");
                    out["document"] = json!(stack.read(&self.root, &row)?);
                    let base = stack
                        .version(&mut tx, row.get("base_id"), false)
                        .await?
                        .context("conflict")?;
                    out["fingerprint"] = json!(base.get::<String, _>("fingerprint"));
                }
                tx.commit().await?;
                return Ok(out);
            }
            tx.commit().await?;
            let _ = tokio::time::timeout(Duration::from_secs(6), wake).await;
            return Ok(json!({}));
        }
        ensure!(op == "finish", "invalid");
        let job = id(v, "id")?;
        let row = sqlx::query("SELECT project,actor,action FROM compose_jobs WHERE id=$1 AND host_id=$2 AND revision=$3 AND state='running' AND created_at>now()-interval '3 minutes' FOR UPDATE")
            .bind(job)
            .bind(host)
            .bind(rev)
            .fetch_optional(&mut *tx).await?.context("conflict")?;
        let stack = Stack {
            host,
            rev,
            name: row.get("project"),
        };
        let detail = string(v, "detail")?;
        ensure!(
            matches!(
                detail,
                "imported"
                    | "validated"
                    | "applied"
                    | "unchanged"
                    | "drift"
                    | "invalid"
                    | "unavailable"
                    | "restored"
                    | "recovery_required"
            ),
            "invalid"
        );
        let successful = matches!(
            (row.get::<&str, _>("action"), detail),
            ("import", "imported")
                | ("preview", "validated" | "unchanged")
                | ("deploy" | "rollback", "applied")
        );
        let mut data = None;
        let mut fingerprint = None;
        if successful && matches!(detail, "imported" | "applied") {
            let hash = string(v, "fingerprint")?;
            ensure!(
                hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()),
                "invalid"
            );
            fingerprint = Some(hash);
            let doc: Document = serde_json::from_value(v["document"].clone())?;
            doc.validate()?;
            data = Some(seal(
                &self.root,
                &stack.context(job),
                &serde_json::to_vec(&doc)?,
            )?);
        }
        if successful && matches!(detail, "validated" | "unchanged") {
            let names = v["services"].as_array().context("invalid")?;
            ensure!(
                names.len() <= 256
                    && names
                        .iter()
                        .all(|n| n.as_str().is_some_and(|s| s.len() <= 128
                            && s.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)))),
                "invalid"
            );
            sqlx::query("UPDATE compose_jobs SET services=$2 WHERE id=$1")
                .bind(job)
                .bind(&v["services"])
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("UPDATE compose_jobs SET state=$2,detail=$3,fingerprint=$4,document=coalesce($5,document),finished_at=now() WHERE id=$1")
            .bind(job)
            .bind(if successful{"ok"}else{"failed"})
            .bind(detail)
            .bind(fingerprint)
            .bind(data)
            .execute(&mut *tx).await?;
        sqlx::query(
            "UPDATE docker_hosts SET operation=NULL,busy_until=NULL WHERE id=$1 AND operation=$2",
        )
        .bind(host)
        .bind(format!("compose-{job}"))
        .execute(&mut *tx)
        .await?;
        let meta = json!({
            "deployment":self.deployment,"host":host.to_string(),"project":stack.name,
            "job":job.to_string(),"detail":detail,"ok":successful
        });
        audit(
            &mut tx,
            None,
            None,
            row.get("actor"),
            "compose.result",
            meta,
        )
        .await?;
        tx.commit().await?;
        self.compose_wake.notify_waiters();
        Ok(json!({}))
    }
}
