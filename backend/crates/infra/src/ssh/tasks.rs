use super::*;

struct Task {
    uid: i64,
    host: i64,
    id: String,
    action: String,
    engine: bool,
    ticket: String,
    origins: Vec<String>,
}
impl Service {
    pub(super) async fn start_ssh(
        &self,
        mut tx: Tx<'_>,
        uid: i64,
        host: i64,
        op: &str,
        session: Session,
    ) -> Result<V> {
        let task = token();
        let ticket = token();
        let origins: Vec<String> = serde_json::from_value(
            sqlx::query_scalar("SELECT origins FROM agent_endpoints WHERE deployment=$1")
                .bind(&self.deployment)
                .fetch_optional(&mut *tx)
                .await?
                .unwrap_or(json!([])),
        )?;
        let install = op == "install";
        ensure!(!install || !origins.is_empty(), "ssh_endpoint");
        let engine:bool=sqlx::query_scalar("UPDATE docker_hosts h SET ssh_task=$2,operation=$2,busy_until=now()+interval '3 minutes',ssh_stage='checking',
        join_digest=$3,join_until=CASE WHEN $4 THEN now()+interval '3 minutes' END
        WHERE id=$1 AND $4<>EXISTS(SELECT 1 FROM compose_agents a WHERE a.host_id=h.id AND a.revision=h.revision) RETURNING address IS NULL")
        .bind(host).bind(&task).bind(install.then(||digest(&ticket))).bind(install)
        .fetch_optional(&mut *tx).await?.context("conflict")?;
        tx.commit().await?;
        let job = Task {
            uid,
            host,
            id: task.clone(),
            action: op.to_owned(),
            engine,
            ticket,
            origins,
        };
        let service = self.clone();
        tokio::spawn(async move {
            if service.run_ssh(job, session).await.is_err() {
                eprintln!("SSH task status unavailable");
            }
        });
        Ok(json!({"id":host.to_string(),"task":task,"stage":"checking"}))
    }

    async fn run_ssh(&self, job: Task, session: Session) -> Result<()> {
        let result = timeout(Duration::from_secs(145), job.execute(self, session)).await;
        let detail = match result {
            Ok(Ok(())) => "done".to_owned(),
            Ok(Err(err)) => match err.to_string().as_str() {
                s @ ("platform" | "docker" | "systemd" | "exists" | "callback" | "register"
                | "linger" | "binary" | "service" | "offline") => s.to_owned(),
                _ => "failed".to_owned(),
            },
            Err(_) => "timeout".to_owned(),
        };
        let mut tx = self.db.begin().await?;
        sqlx::query("UPDATE docker_hosts SET ssh_stage=$3,operation=NULL,busy_until=NULL,join_digest=NULL,join_until=NULL,
        ssh_managed=CASE WHEN $4='uninstall' AND $3='done' THEN false WHEN $4='install' AND EXISTS
        (SELECT 1 FROM compose_agents a WHERE a.host_id=$1 AND a.revision=docker_hosts.revision) THEN true ELSE ssh_managed END
        WHERE id=$1 AND operation=$2 RETURNING id")
        .bind(job.host).bind(&job.id).bind(&detail).bind(&job.action).fetch_optional(&mut *tx).await?.context("conflict")?;
        if job.action == "uninstall" && detail == "done" {
            sqlx::query("DELETE FROM compose_agents WHERE host_id=$1")
                .bind(job.host)
                .execute(&mut *tx)
                .await?;
        }
        audit(
            &mut tx,
            None,
            None,
            job.uid,
            &format!("ssh.{}.result", job.action),
            json!({"deployment":self.deployment,"host":job.host,"detail":detail}),
        )
        .await?;
        tx.commit().await?;
        self.compose_wake.notify_waiters();
        Ok(())
    }
}

impl Task {
    async fn stage(&self, s: &Service, stage: &str) -> Result<()> {
        sqlx::query(
            "UPDATE docker_hosts SET ssh_stage=$3 WHERE id=$1 AND operation=$2 RETURNING id",
        )
        .bind(self.host)
        .bind(&self.id)
        .bind(stage)
        .fetch_optional(&s.db)
        .await?
        .context("conflict")?;
        s.compose_wake.notify_waiters();
        Ok(())
    }
    async fn execute(&self, s: &Service, session: Session) -> Result<()> {
        let upload = matches!(self.action.as_str(), "install" | "update");
        let mut hash = String::from("-");
        let binary = if upload {
            let arch = session.platform().await?;
            let path = if arch == std::env::consts::ARCH {
                "/proc/self/exe".to_owned()
            } else {
                format!("/opt/meridian/agents/meridian-{arch}")
            };
            let bytes = tokio::fs::read(path).await.context("binary")?;
            hash = digest(&bytes);
            Some(bytes)
        } else {
            None
        };
        let owner = mac(
            &s.root,
            "ssh-owner",
            format!("{}:{}", s.deployment, self.host).as_bytes(),
        );
        let mut header = format!("{} {owner} {hash}\n", self.action);
        if self.action == "install" {
            let mut origins = self.origins.clone();
            origins.resize(2, String::new());
            header.push_str(&format!(
                "{} {}\n{}\n{}\n",
                self.ticket, self.engine, origins[0], origins[1]
            ));
        }
        self.stage(s, "uploading").await?;
        session.apply(&header, binary.as_deref()).await?;
        if self.action == "uninstall" {
            return Ok(());
        }
        self.stage(s, "discovering").await?;
        sqlx::query("UPDATE compose_agents SET scan_requested=true WHERE host_id=$1")
            .bind(self.host)
            .execute(&s.db)
            .await?;
        s.compose_wake.notify_waiters();
        timeout(Duration::from_secs(30),async{
        loop{
            let wake=s.compose_wake.notified();
            let online:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM compose_agents WHERE host_id=$1 AND NOT scan_requested AND seen_at>now()-interval '35 seconds' AND jsonb_typeof(projects)='object')")
             .bind(self.host).fetch_one(&s.db).await?;
            if online{return Ok::<_,anyhow::Error>(());}
            let _=timeout(Duration::from_secs(3),wake).await;
        }
    }).await.context("offline")??;
        Ok(())
    }
}
