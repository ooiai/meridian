use super::*;

// Only an unbound host can receive a ticket. A replacement invalidates the
// earlier ticket without changing the host revision or Compose history.
impl Service {
    pub(super) async fn invite_agent(&self, mut tx: Tx<'_>, uid: i64, v: &V) -> Result<V> {
        let ticket = token();
        let name = string(v, "name")?;
        DockerHost::validate_name(name)?;
        let host = if v["op"] == "agent" {
            sqlx::query_scalar::<_, i64>(
                "INSERT INTO docker_hosts(deployment,name) VALUES($1,$2) RETURNING id",
            )
            .bind(&self.deployment)
            .bind(name)
            .fetch_one(&mut *tx)
            .await
            .map_err(docker::unique_host)?
        } else {
            sqlx::query_scalar("SELECT id FROM docker_hosts WHERE deployment=$1 AND id=$2 AND revision=$3 AND name=$4
                AND (busy_until IS NULL OR busy_until<now()) FOR UPDATE")
               .bind(&self.deployment).bind(id(v,"host")?).bind(id(v,"revision")?).bind(name)
               .fetch_optional(&mut *tx).await?.context("conflict")?
        };
        sqlx::query("UPDATE docker_hosts h SET join_digest=$2,join_until=now()+interval '10 minutes'
          WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM compose_agents a WHERE a.host_id=h.id AND a.revision=h.revision) RETURNING id")
           .bind(host).bind(digest(&ticket)).fetch_optional(&mut *tx).await?.context("conflict")?;
        audit(
            &mut tx,
            None,
            None,
            uid,
            "docker.agent.invite",
            json!({"deployment":self.deployment,"host":host.to_string()}),
        )
        .await?;
        let engine: bool =
            sqlx::query_scalar("SELECT address IS NULL FROM docker_hosts WHERE id=$1")
                .bind(host)
                .fetch_one(&mut *tx)
                .await?;
        tx.commit().await?;
        Ok(json!({"id":host.to_string(),"ticket":ticket,"engine":engine}))
    }

    pub async fn valid_invitation(&self, ticket: &str) -> Result<bool> {
        ensure!(ticket.len() == 64, "unauthorized");
        Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM docker_hosts WHERE deployment=$1 AND join_digest=$2 AND join_until>now())")
           .bind(&self.deployment).bind(digest(ticket)).fetch_one(&self.db).await?)
    }

    pub(super) async fn register_agent(&self, ticket: &str, v: &V) -> Result<V> {
        let hash = string(v, "digest")?;
        ensure!(
            hash.len() == 64
                && hash.bytes().all(|c| c.is_ascii_hexdigit())
                && hash != digest(ticket),
            "invalid"
        );
        let mut tx = self.db.begin().await?;
        let (host, rev, engine): (i64, i64, bool) = sqlx::query_as(
            "UPDATE docker_hosts SET join_digest=NULL,join_until=NULL
          WHERE deployment=$1 AND join_digest=$2 AND join_until>now() RETURNING id,revision,address IS NULL",
        )
        .bind(&self.deployment)
        .bind(digest(ticket))
        .fetch_optional(&mut *tx)
        .await?
        .context("unauthorized")?;
        ensure!(v["engine"] == engine, "invalid");
        sqlx::query("INSERT INTO compose_agents(host_id,revision,token_digest) VALUES($1,$2,$3)
           ON CONFLICT(host_id) DO UPDATE SET revision=$2,token_digest=$3,projects='[]',seen_at=NULL,
             directory_request=NULL,directory_reply=NULL,scan_requested=false WHERE compose_agents.revision<>$2 RETURNING host_id")
          .bind(host).bind(rev).bind(hash).fetch_optional(&mut *tx).await?.context("conflict")?;
        sqlx::query("INSERT INTO audit_events(actor,action,metadata) VALUES('system','docker.agent.register',$1)")
            .bind(json!({"deployment":self.deployment,"host":host.to_string()})).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(json!({"registered":true}))
    }

    pub(super) async fn agent_docker(
        &self,
        mut tx: Tx<'_>,
        uid: i64,
        v: &V,
        write: bool,
    ) -> Result<V> {
        let host = id(v, "host")?;
        let op = format!("engine-{}", token());
        let mut job = json!({"id":op,"action":"engine"});
        let mut meta = json!({"host":host.to_string(),"deployment":self.deployment,"operation":op});
        if write {
            let action: DockerAction = serde_json::from_value(v["action"].clone())?;
            let cid = string(v, "id")?;
            ensure!(
                cid.len() == 64
                    && cid.bytes().all(|b| b.is_ascii_hexdigit())
                    && action.allowed(string(v, "state")?),
                "invalid"
            );
            let change =
                json!({"id":cid,"name":string(v,"name")?,"state":v["state"],"action":action});
            job["change"] = change.clone();
            meta["change"] = change;
            audit(&mut tx, None, None, uid, "docker.request", meta.clone()).await?;
        }
        let (mut tx, reply) = self.agent_exchange(tx, host, &op, &job).await?;
        let ok = reply["detail"] == "engine";
        if write {
            meta["confirmed"] = json!(ok);
            audit(&mut tx, None, None, uid, "docker.result", meta).await?;
        }
        tx.commit().await?;
        ensure!(reply["detail"] != "drift", "conflict");
        ensure!(ok, "docker_unavailable");
        if write {
            return Ok(json!({"ok":true}));
        }
        let rows: Vec<docker::Container> = serde_json::from_value(reply["containers"].clone())?;
        Ok(json!({"containers":rows.iter().map(docker::Container::summary).collect::<Vec<_>>()}))
    }
}
