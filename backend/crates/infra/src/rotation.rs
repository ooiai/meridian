use super::*;

pub(super) fn capable(item: &V) -> bool {
    item["automatic"] == true && item["status"] == "active"
}

impl Service {
    pub async fn cancel_rotation(&self, uid: i64, v: &V) -> Result<V> {
        let c = id(&v["scope"], "cluster")?;
        let old = string(v, "public_id")?;
        let new = string(v, "next")?;
        let instance = string(v, "instance")?;
        let mut tx = self.db.begin().await?;
        let row = authorize(&mut tx, uid, c, "issue").await?;
        authorize(&mut tx, uid, c, "read").await?;
        ensure!(
            v["deployment"] == self.deployment && v["scope"] == json!(scope(&row)),
            "forbidden"
        );
        // The SDK takes the same cluster lock before registering a successor.
        // Once registered, the new file could already be in use.
        let deleted=sqlx::query(
            "DELETE FROM client_rotations r USING client_credentials k,clients l
             WHERE r.old_key=k.public_id AND k.client_id=l.id AND l.cluster_id=$1 AND l.instance_id=$2
             AND r.old_key=$3 AND r.new_key=$4 AND NOT r.staged")
            .bind(c).bind(instance).bind(old).bind(new).execute(&mut *tx).await?;
        ensure!(deleted.rows_affected() == 1, "conflict");
        if row.get::<Option<i64>, _>("renewal_actor").is_some() {
            sqlx::query("UPDATE client_credentials SET renewal_paused=true WHERE public_id=$1")
                .bind(old)
                .execute(&mut *tx)
                .await?;
        }
        audit(
            &mut tx,
            Some(row.get("project_id")),
            Some(c),
            uid,
            "cancel-rotation",
            json!({"instance":instance,"key":old,"next":new}),
        )
        .await?;
        tx.commit().await?;
        Ok(json!({}))
    }

    pub async fn request_rotation(&self, uid: i64, v: &V) -> Result<V> {
        self.schedule_rotation(uid, v, None).await
    }
    pub(super) async fn schedule_rotation(
        &self,
        uid: i64,
        v: &V,
        revision: Option<i64>,
    ) -> Result<V> {
        let c = id(&v["scope"], "cluster")?;
        let old = string(v, "public_id")?;
        let instance = string(v, "instance")?;
        let hours = v["hours"]
            .as_i64()
            .filter(|n| (1..=720).contains(n))
            .context("invalid")?;
        ensure!(
            code(instance) && v["deployment"] == self.deployment,
            "invalid"
        );
        // Fetch live capability before taking any database locks.
        let live = self.instances(c).await?;
        let mut tx = self.db.begin().await?;
        let row = authorize(&mut tx, uid, c, "issue").await?;
        authorize(&mut tx, uid, c, "read").await?;
        ensure!(v["scope"] == json!(scope(&row)), "forbidden");
        if let Some(rev) = revision {
            ensure!(
                row.get::<Option<i64>, _>("renewal_actor") == Some(uid)
                    && row.get::<i64, _>("renewal_revision") == rev,
                "conflict"
            );
            sqlx::query("SELECT 1 FROM client_credentials WHERE public_id=$1 AND NOT renewal_paused AND expires_at<=now()+$2::int*interval '1 hour'")
                .bind(old).bind(row.get::<i32,_>("renewal_lead")).fetch_optional(&mut *tx).await?.context("conflict")?;
        }
        let run = live
            .as_array()
            .context("conflict")?
            .iter()
            .find(|i| i["instance"] == instance && i["key"] == old && capable(i))
            .context("conflict")?;
        let new = token()[..16].to_owned();
        let result = sqlx::query(
            "INSERT INTO client_rotations(old_key,new_key,actor,hours,run_id)
             SELECT k.public_id,$4,$5,$6,$7 FROM clients l
             JOIN client_credentials k ON k.client_id=l.id
             WHERE l.enabled AND l.cluster_id=$1 AND l.instance_id=$2 AND k.public_id=$3
             AND k.revoked_at IS NULL AND k.expires_at>now()
             AND NOT EXISTS(SELECT FROM client_rotations pending WHERE pending.new_key=$3)
             AND NOT EXISTS(SELECT FROM client_credentials x WHERE x.client_id=l.id
                AND x.public_id<>$3 AND x.revoked_at IS NULL AND x.expires_at>now())
             ON CONFLICT(old_key) DO UPDATE SET new_key=$4,actor=$5,hours=$6,run_id=$7,
                 requested_at=now(),staged=false
             WHERE client_rotations.requested_at<=now()-interval '10 minutes'",
        )
        .bind(c)
        .bind(instance)
        .bind(old)
        .bind(&new)
        .bind(uid)
        .bind(hours as i32)
        .bind(string(run, "run_id")?)
        .execute(&mut *tx)
        .await?;
        ensure!(result.rows_affected() == 1, "conflict");
        audit(
            &mut tx,
            Some(row.get("project_id")),
            Some(c),
            uid,
            if revision.is_some() {
                "auto-renew"
            } else {
                "request-rotation"
            },
            json!({"instance":instance,"key":old,"next":new}),
        )
        .await?;
        tx.commit().await?;
        Ok(json!({"public_id":new}))
    }
}

// The current bearer authorizes staging only the exact admin-approved successor.
// Replays after a lost response must refer to the same locally persisted secret.
pub(super) async fn stage(tx: &mut Tx<'_>, old: &str, run: &str, proposal: &str) -> Result<V> {
    let (new, hash) = proposal.split_once(':').context("invalid")?;
    ensure!(valid_digest(hash), "invalid");
    let row = sqlx::query(
        "SELECT k.client_id,r.hours,r.staged FROM client_rotations r
         JOIN client_credentials k ON k.public_id=r.old_key
         WHERE r.old_key=$1 AND r.new_key=$2 AND k.revoked_at IS NULL AND k.expires_at>now()
         AND (r.staged OR (r.run_id=$3 AND r.requested_at>now()-interval '10 minutes'))
         FOR UPDATE OF r",
    )
    .bind(old)
    .bind(new)
    .bind(run)
    .fetch_optional(&mut **tx)
    .await?
    .context("conflict")?;
    if row.get::<bool, _>("staged") {
        sqlx::query(
            "SELECT 1 FROM client_credentials WHERE public_id=$1 AND digest=$2
                 AND revoked_at IS NULL AND expires_at>now()",
        )
        .bind(new)
        .bind(hash)
        .fetch_optional(&mut **tx)
        .await?
        .context("conflict")?;
    } else {
        let inserted = sqlx::query(
            "INSERT INTO client_credentials(public_id,client_id,digest,expires_at)
             VALUES($1,$2,$3,now()+$4::int*interval '1 hour') ON CONFLICT DO NOTHING",
        )
        .bind(new)
        .bind(row.get::<i64, _>("client_id"))
        .bind(hash)
        .bind(row.get::<i32, _>("hours"))
        .execute(&mut **tx)
        .await?;
        ensure!(inserted.rows_affected() == 1, "conflict");
        sqlx::query("UPDATE client_rotations SET staged=true WHERE old_key=$1")
            .bind(old)
            .execute(&mut **tx)
            .await?;
    }
    Ok(json!({"public_id":new}))
}

pub(super) async fn heartbeat(
    tx: &mut Tx<'_>,
    req: &Request,
    key: &str,
) -> Result<Option<(String, bool)>> {
    let row =
        sqlx::query("SELECT * FROM client_rotations WHERE old_key=$1 OR new_key=$1 FOR UPDATE")
            .bind(key)
            .fetch_optional(&mut **tx)
            .await?;
    let Some(row) = row else { return Ok(None) };
    let old: &str = row.get("old_key");
    if key == old {
        return Ok(sqlx::query_as(
            "SELECT new_key,staged FROM client_rotations WHERE old_key=$1 AND
             ((NOT staged AND run_id=$2 AND requested_at>now()-interval '10 minutes')
             OR (staged AND EXISTS(SELECT FROM client_credentials k WHERE k.public_id=new_key
                AND k.revoked_at IS NULL AND k.expires_at>now())))",
        )
        .bind(key)
        .bind(&req.run_id)
        .fetch_optional(&mut **tx)
        .await?);
    }
    ensure!(row.get::<bool, _>("staged"), "conflict");
    let revoked = sqlx::query("UPDATE client_credentials o SET revoked_at=now()
        FROM client_credentials n WHERE o.public_id=$1 AND n.public_id=$2 AND n.client_id=o.client_id
        AND n.revoked_at IS NULL AND n.expires_at>now() AND o.revoked_at IS NULL")
        .bind(old).bind(key).execute(&mut **tx).await?;
    ensure!(revoked.rows_affected() == 1, "conflict");
    sqlx::query("DELETE FROM client_rotations WHERE old_key=$1")
        .bind(old)
        .execute(&mut **tx)
        .await?;
    for (action, public_id) in [("rotate", key), ("revoke", old)] {
        audit(
            tx,
            Some(req.scope.project.parse()?),
            Some(req.scope.cluster.parse()?),
            row.get("actor"),
            action,
            json!({"instance":req.instance,"key":public_id}),
        )
        .await?;
    }
    Ok(None)
}
