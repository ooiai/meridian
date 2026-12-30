use super::*;

pub(super) async fn summary(tx: &mut Tx<'_>, rid: i64) -> Result<V> {
    Ok(sqlx::query_scalar::<_,V>("SELECT jsonb_build_object('state',state,'instances',targets,'at',extract(epoch FROM run_at)::bigint)
        FROM release_plans WHERE release_id=$1")
        .bind(rid).fetch_optional(&mut **tx).await?.unwrap_or(V::Null))
}

pub(super) async fn transition(tx: &mut Tx<'_>, rid: i64, state: &str) -> Result<()> {
    sqlx::query("UPDATE release_plans SET state=$2,updated_at=now() WHERE release_id=$1")
        .bind(rid)
        .bind(state)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

impl Service {
    pub(super) async fn validate_plan(
        &self,
        tx: &mut Tx<'_>,
        row: &PgRow,
        plan: &Delivery,
        mode: Mode,
    ) -> Result<()> {
        let base = row
            .get::<Option<i64>, _>("current_release_id")
            .context("plan_invalid")?;
        let mut live = V::Null;
        if matches!(plan, Delivery::Canary { .. }) {
            let version: String =
                sqlx::query_scalar("SELECT version::text FROM config_releases WHERE id=$1")
                    .bind(base)
                    .fetch_one(&mut **tx)
                    .await?;
            live = self.instances(row.get("id")).await?;
            if let Some(items) = live.as_array_mut() {
                items.retain(|i| i["applied"] == version);
            }
        }
        plan.validate(now() as i64, mode, &live)
    }

    pub(super) async fn verify_plan(&self, tx: &mut Tx<'_>, row: &PgRow, rid: i64) -> Result<()> {
        let c: i64 = row.get("id");
        let (author,managed,sid,reviewer):(i64,bool,i64,Option<i64>)=sqlx::query_as(
            "SELECT r.created_by,p.managed,r.schema_id,q.reviewer FROM config_releases r
             JOIN release_plans p ON p.release_id=r.id LEFT JOIN release_reviews q ON q.release_id=r.id AND q.decision='approved'
             WHERE r.id=$1 AND r.cluster_id=$2 AND r.base_release_id=$3 AND r.schema_id=$4")
            .bind(rid).bind(c).bind(row.get::<Option<i64>,_>("current_release_id"))
            .bind(row.get::<i64,_>("target_schema_id")).fetch_one(&mut **tx).await?;
        self.snapshot(tx, row, rid).await?;
        let (_, contract) = protocol(tx, sid).await?;
        self.compatible(tx, row, &contract).await?;
        authorize(tx, author, c, "publish").await?;
        authorize(tx, author, c, "read").await?;
        if managed {
            authorize(tx, author, c, "import").await?;
        }
        if row.get::<bool, _>("require_review") {
            let reviewer = reviewer.context("forbidden")?;
            authorize(tx, reviewer, c, "activate").await?;
            authorize(tx, reviewer, c, "read").await?;
        }
        Ok(())
    }

    async fn scheduled(&self, c: i64, rid: i64) -> Result<()> {
        let mut tx = self.db.begin().await?;
        let Some(row) = sqlx::query(concat!(
            include_str!("cluster.sql"),
            " AND c.pending_release_id=$2 FOR SHARE OF p,e,a FOR UPDATE OF c SKIP LOCKED"
        ))
        .bind(c)
        .bind(rid)
        .fetch_optional(&mut *tx)
        .await?
        else {
            return Ok(());
        };
        let Some(actor) = sqlx::query_scalar::<_, i64>(
            "SELECT r.created_by FROM release_plans p JOIN config_releases r ON r.id=p.release_id
            WHERE p.release_id=$1 AND p.state='scheduled' AND p.run_at<=now()",
        )
        .bind(rid)
        .fetch_optional(&mut *tx)
        .await?
        else {
            return Ok(());
        };
        let valid = row.get::<bool, _>("project_enabled")
            && self.verify_plan(&mut tx, &row, rid).await.is_ok();
        if valid {
            sqlx::query("INSERT INTO release_events(release_id,action,operator_id) VALUES($1,'activated',$2)")
                .bind(rid).bind(actor).execute(&mut *tx).await?;
            sqlx::query(
                "UPDATE clusters SET current_release_id=$2,pending_release_id=NULL WHERE id=$1",
            )
            .bind(c)
            .bind(rid)
            .execute(&mut *tx)
            .await?;
        }
        let state = if valid { "activated" } else { "failed" };
        transition(&mut tx, rid, state).await?;
        audit(
            &mut tx,
            Some(row.get("project_id")),
            Some(c),
            actor,
            "schedule",
            json!({"release_id":rid.to_string(),"state":state}),
        )
        .await?;
        tx.commit().await?;
        if valid {
            self.notify(c).await;
        }
        Ok(())
    }

    pub async fn run_plans(self, mut shutdown: tokio::sync::watch::Receiver<()>) {
        let mut ticks = tokio::time::interval(Duration::from_secs(2));
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut cleanup = 0;
        loop {
            tokio::select! {
                biased;
                _ = shutdown.changed() => return,
                _ = ticks.tick() => {}
            }
            let Ok(jobs) = sqlx::query_as::<_, (i64, i64)>(
                "SELECT cluster_id,release_id FROM release_plans
                WHERE state='scheduled' AND run_at<=now() ORDER BY run_at LIMIT 100",
            )
            .fetch_all(&self.db)
            .await
            else {
                continue;
            };
            self.scheduler
                .store(now(), std::sync::atomic::Ordering::Relaxed);
            for (c, r) in jobs {
                if self.scheduled(c, r).await.is_err() {
                    eprintln!("Scheduled publication failed for cluster {c}");
                }
            }
            if now() >= cleanup {
                cleanup = now() + 300;
                for sql in [
                    "DELETE FROM operator_sessions WHERE expires_at<now() OR revoked_at IS NOT NULL",
                    "DELETE FROM sso_attempts WHERE expires_at<now()",
                    // Registered successors remain recoverable until confirmation or revocation.
                    "DELETE FROM client_rotations WHERE NOT staged AND requested_at<=now()-interval '10 minutes'",
                ] {
                    if sqlx::query(sql).execute(&self.db).await.is_err() {
                        eprintln!("Expired record cleanup failed");
                    }
                }
            }
        }
    }
}
