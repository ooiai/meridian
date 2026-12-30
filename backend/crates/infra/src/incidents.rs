use super::*;
use std::collections::BTreeMap;

impl Service {
    pub async fn alerts(&self, uid: i64, v: &V, write: bool) -> Result<V> {
        let c = id(&v["scope"], "cluster")?;
        let mut tx = self.db.begin().await?;
        let row = authorize(&mut tx, uid, c, "read").await?;
        ensure!(
            v["scope"] == json!(scope(&row)) && v["deployment"] == self.deployment,
            "forbidden"
        );
        if !write {
            let closed = v["resolved"] == true;
            let rows:Vec<V>=sqlx::query_scalar("SELECT jsonb_build_object('id',i.id::text,'instance',instance,'event',event,
                'opened',started_at,'updated',changed_at,'resolved',resolved_at,'muted',CASE WHEN muted_until>now() THEN muted_until END,
                'ack',o.login,'ack_at',acknowledged_at,'seconds',extract(epoch from coalesce(resolved_at,now())-started_at)::bigint,
                'escalated',acknowledged_by IS NULL AND resolved_at IS NULL AND started_at<=now()-interval '1 hour')
                FROM incidents i LEFT JOIN operators o ON o.id=i.acknowledged_by
                WHERE cluster_id=$1 AND (resolved_at IS NOT NULL)=$2 AND i.id<$3
                ORDER BY i.id DESC LIMIT 51")
                .bind(c).bind(closed).bind(id(v,"before").unwrap_or(i64::MAX)).fetch_all(&mut *tx).await?;
            let last: Option<String> = sqlx::query_scalar(
                "SELECT (due-interval '15 seconds')::text FROM cluster_checks WHERE cluster_id=$1",
            )
            .bind(c)
            .fetch_optional(&mut *tx)
            .await?;
            return Ok(
                json!({"items":rows.iter().take(50).collect::<Vec<_>>(),"more":rows.len()>50,"checked":last}),
            );
        }
        if !sqlx::query_scalar::<_, bool>("SELECT admin FROM operators WHERE id=$1 AND enabled")
            .bind(uid)
            .fetch_one(&mut *tx)
            .await?
        {
            authorize(&mut tx, uid, c, "issue").await?;
        }
        let key = id(v, "id")?;
        let op = string(v, "op")?;
        let minutes = v["minutes"].as_i64().unwrap_or(0);
        ensure!(
            matches!(op, "ack" | "resume") || (op == "mute" && (1..=1440).contains(&minutes)),
            "invalid"
        );
        let updated=sqlx::query("UPDATE incidents SET
            acknowledged_by=CASE WHEN $3='ack' THEN $4 ELSE acknowledged_by END,
            acknowledged_at=CASE WHEN $3='ack' THEN now() ELSE acknowledged_at END,
            muted_until=CASE WHEN $3='mute' THEN now()+$5::bigint*interval '1 minute' WHEN $3='resume' THEN NULL ELSE muted_until END
            WHERE id=$1 AND cluster_id=$2 AND resolved_at IS NULL AND event=$6 AND ($3<>'ack' OR acknowledged_by IS NULL)")
            .bind(key).bind(c).bind(op).bind(uid).bind(minutes).bind(string(v,"event")?).execute(&mut *tx).await?;
        ensure!(updated.rows_affected() == 1, "conflict");
        audit(
            &mut tx,
            Some(row.get("project_id")),
            Some(c),
            uid,
            "incident",
            json!({"id":key.to_string(),"op":op,"minutes":minutes}),
        )
        .await?;
        tx.commit().await?;
        Ok(json!({}))
    }

    pub async fn renewal(&self, uid: i64, v: &V) -> Result<V> {
        let c = id(&v["scope"], "cluster")?;
        let mut tx = self.db.begin().await?;
        let row = authorize(&mut tx, uid, c, "issue").await?;
        authorize(&mut tx, uid, c, "read").await?;
        ensure!(
            v["scope"] == json!(scope(&row)) && v["deployment"] == self.deployment,
            "forbidden"
        );
        let enabled = v["enabled"].as_bool().context("invalid")?;
        let lead = v["lead"].as_i64().context("invalid")?;
        let hours = v["hours"].as_i64().context("invalid")?;
        ensure!(
            (1..=359).contains(&lead) && (2 * lead..=720).contains(&hours),
            "renewal_interval"
        );
        let update=sqlx::query("UPDATE clusters SET renewal_actor=$2,renewal_lead=$3,renewal_hours=$4,renewal_revision=renewal_revision+1 WHERE id=$1 AND renewal_revision=$5")
            .bind(c).bind(enabled.then_some(uid)).bind(lead as i32).bind(hours as i32).bind(id(v,"revision")?).execute(&mut *tx).await?;
        ensure!(update.rows_affected() == 1, "conflict");
        if enabled {
            sqlx::query("UPDATE client_credentials k SET renewal_paused=false FROM clients l WHERE k.client_id=l.id AND l.cluster_id=$1 AND k.renewal_paused")
                .bind(c).execute(&mut *tx).await?;
        }
        audit(
            &mut tx,
            Some(row.get("project_id")),
            Some(c),
            uid,
            "renewal-policy",
            json!({"enabled":enabled,"lead":lead,"hours":hours}),
        )
        .await?;
        tx.commit().await?;
        Ok(json!({}))
    }

    pub(super) async fn scan_clusters(&self) -> Result<()> {
        use futures_util::{StreamExt, stream};
        let ids:Vec<i64>=sqlx::query_scalar("INSERT INTO cluster_checks(cluster_id,due)
           SELECT c.id,now()+interval '15 seconds' FROM clusters c JOIN projects p ON p.id=c.project_id
           JOIN environments e ON e.id=c.environment_id JOIN applications a ON a.id=c.application_id
           LEFT JOIN cluster_checks h ON h.cluster_id=c.id
           WHERE p.enabled AND c.enabled AND a.enabled AND e.enabled AND (h.due IS NULL OR h.due<=now())
           AND (EXISTS(SELECT FROM clients WHERE cluster_id=c.id) OR EXISTS(SELECT FROM incidents WHERE cluster_id=c.id AND resolved_at IS NULL))
           ORDER BY h.due NULLS FIRST,c.id LIMIT 100
           ON CONFLICT(cluster_id) DO UPDATE SET due=excluded.due WHERE cluster_checks.due<=now() RETURNING cluster_id")
           .fetch_all(&self.db).await?;
        stream::iter(ids)
            .for_each_concurrent(4, |c| async move {
                if self.scan_cluster(c).await.is_err() {
                    eprintln!("Incident scan failed for cluster {c}");
                }
            })
            .await;
        Ok(())
    }

    async fn scan_cluster(&self, c: i64) -> Result<()> {
        let Some(row) = sqlx::query(concat!(
            include_str!("cluster.sql"),
            " AND p.enabled AND c.enabled AND a.enabled AND e.enabled"
        ))
        .bind(c)
        .fetch_optional(&self.db)
        .await?
        else {
            return Ok(());
        };
        let version: Option<String> =
            sqlx::query_scalar("SELECT version::text FROM config_releases WHERE id=$1")
                .bind(row.get::<Option<i64>, _>("current_release_id"))
                .fetch_optional(&self.db)
                .await?;
        let live = self.monitored_instances(c, version.as_deref()).await?;
        let mut active = BTreeMap::new();
        if let Some(items) = live.as_array() {
            for item in items {
                if let Some(event) = item["alert"].as_str() {
                    let name = string(item, "instance")?;
                    active.insert(
                        format!("instance:{name}"),
                        (name.to_owned(), event.to_owned()),
                    );
                }
            }
        }
        let actor = row.get::<Option<i64>, _>("renewal_actor");
        let keys=sqlx::query("SELECT n.instance_id::text,n.public_id,n.notice,
            n.expires_at>now() AND n.expires_at<=now()+$2::int*interval '1 hour' AND NOT k.renewal_paused AS due,
            r.requested_at>now()-interval '10 minutes' AS pending
            FROM credential_notices n JOIN client_credentials k USING(public_id)
            JOIN clients l ON l.id=n.client_id LEFT JOIN client_rotations r ON r.old_key=n.public_id
            WHERE n.cluster_id=$1 AND l.enabled AND n.revoked_at IS NULL AND (n.notice IS NOT NULL OR n.expires_at<=now()+$2::int*interval '1 hour')")
            .bind(c).bind(row.get::<i32,_>("renewal_lead")).fetch_all(&self.db).await?;
        for key in keys {
            let name: String = key.get("instance_id");
            let public: &str = key.get("public_id");
            if let Some(event) = key.get::<Option<String>, _>("notice") {
                active.insert(format!("credential:{public}"), (name.clone(), event));
            }
            if let Some(uid) = actor
                && key.get::<bool, _>("due")
                && key.get::<Option<bool>, _>("pending") != Some(true)
                && !live.is_null()
            {
                let data = json!({"scope":scope(&row),"deployment":self.deployment,"instance":name,"public_id":public,"hours":row.get::<i32,_>("renewal_hours")});
                let capable = live.as_array().is_some_and(|items| {
                    items
                        .iter()
                        .any(|r| r["key"] == public && rotation::capable(r))
                });
                if !capable
                    || self
                        .schedule_rotation(uid, &data, Some(row.get("renewal_revision")))
                        .await
                        .is_err()
                {
                    active.insert(
                        format!("renewal:{public}"),
                        (name, "renewal_failed".to_owned()),
                    );
                }
            }
        }
        let mut tx = self.db.begin().await?;
        let subjects = active.keys().cloned().collect::<Vec<_>>();
        sqlx::query(
            "UPDATE incidents SET resolved_at=now() WHERE cluster_id=$1 AND resolved_at IS NULL
           AND NOT subject=ANY($2) AND ($3 OR subject LIKE 'credential:%')",
        )
        .bind(c)
        .bind(&subjects)
        .bind(!live.is_null())
        .execute(&mut *tx)
        .await?;
        if !active.is_empty() {
            let (names, events): (Vec<String>, Vec<String>) = active.into_values().unzip();
            sqlx::query("INSERT INTO incidents(cluster_id,instance,subject,event)
              SELECT $1,name,subject,event FROM unnest($2::text[],$3::text[],$4::text[]) x(name,subject,event)
              ON CONFLICT(cluster_id,subject) WHERE resolved_at IS NULL DO UPDATE SET event=excluded.event,
              changed_at=now(),acknowledged_by=NULL,acknowledged_at=NULL WHERE incidents.event<>excluded.event")
              .bind(c).bind(names).bind(subjects).bind(events).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(())
    }
}
