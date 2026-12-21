use super::*;

impl Service {
    pub async fn batch_grant(&self, actor: i64, v: &V) -> Result<V> {
        let project = id(v, "project_id")?;
        let epoch = id(v, "expected_epoch")?;
        let logins: Vec<String> = serde_json::from_value(v["logins"].clone())?;
        let scopes = v["scopes"].as_array().context("invalid")?;
        let clusters = scopes
            .iter()
            .map(|s| id(s, "cluster"))
            .collect::<Result<Vec<_>>>()?;
        let caps: Vec<String> = serde_json::from_value(v["capabilities"].clone())?;
        let revoke = v["mode"] == "revoke";
        let hours = v["hours"].as_i64();
        ensure!(v["deployment"] == self.deployment, "forbidden");
        ensure!(
            !clusters.is_empty() && !logins.is_empty() && clusters.len() * logins.len() <= 100,
            "invalid"
        );
        ensure!(
            (revoke && caps.is_empty() && hours.is_none())
                || (v["mode"] == "replace"
                    && !caps.is_empty()
                    && hours.is_some_and(|n| (1..=720).contains(&n))),
            "invalid"
        );
        ensure!(
            caps.iter().all(|c| matches!(
                c.as_str(),
                "read" | "publish" | "rollback" | "activate" | "audit" | "issue" | "import"
            )) && caps.iter().collect::<std::collections::HashSet<_>>().len() == caps.len(),
            "invalid"
        );

        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, actor).await?;
        let users: Vec<i64> = sqlx::query_scalar(
            "SELECT id FROM operators WHERE login=ANY($1) AND (enabled OR $2) ORDER BY id FOR SHARE"
        )
        .bind(&logins)
        .bind(revoke)
        .fetch_all(&mut *tx)
        .await?;
        ensure!(users.len() == logins.len(), "invalid");
        let updated = sqlx::query(
            "UPDATE projects SET auth_epoch=auth_epoch+1
            WHERE id=$1 AND enabled AND auth_epoch=$2 AND code=$3",
        )
        .bind(project)
        .bind(epoch)
        .bind(string(v, "project")?)
        .execute(&mut *tx)
        .await?;
        ensure!(updated.rows_affected() == 1, "conflict");
        let rows = sqlx::query(
            "SELECT c.* FROM clusters c JOIN environments e ON e.id=c.environment_id
            JOIN applications a ON a.id=c.application_id WHERE c.project_id=$1 AND c.id=ANY($2)
            AND c.enabled AND a.enabled AND e.enabled ORDER BY c.id FOR UPDATE OF c",
        )
        .bind(project)
        .bind(&clusters)
        .fetch_all(&mut *tx)
        .await?;
        ensure!(
            rows.len() == clusters.len()
                && rows.iter().all(|row| scopes.contains(&json!(scope(row)))),
            "invalid"
        );

        if !revoke {
            sqlx::query("INSERT INTO project_members(project_id,operator_id)
                SELECT $1,unnest($2::bigint[]) ON CONFLICT(project_id,operator_id) DO UPDATE SET enabled=true")
                .bind(project).bind(&users).execute(&mut *tx).await?;
        }
        sqlx::query(
            "UPDATE project_grants g SET revoked_at=now() FROM project_members m
            WHERE m.project_id=$1 AND m.operator_id=ANY($2) AND g.member_id=m.id
              AND g.cluster_id=ANY($3) AND g.revoked_at IS NULL",
        )
        .bind(project)
        .bind(&users)
        .bind(&clusters)
        .execute(&mut *tx)
        .await?;
        if !revoke {
            sqlx::query("INSERT INTO project_grants(project_id,member_id,cluster_id,capability,expires_at)
                SELECT $1,m.id,c,cap,now()+$5::bigint*interval '1 hour'
                FROM project_members m CROSS JOIN unnest($3::bigint[]) c CROSS JOIN unnest($4::text[]) cap
                WHERE m.project_id=$1 AND m.operator_id=ANY($2)")
                .bind(project).bind(&users).bind(&clusters).bind(&caps).bind(hours).execute(&mut *tx).await?;
        }
        sqlx::query("INSERT INTO audit_events(project_id,cluster_id,actor,action,metadata)
            SELECT $1,c,$2,'batch-grant',jsonb_build_object('members',$4::text[],'capabilities',$5::text[],'hours',$6::bigint)
            FROM unnest($3::bigint[]) c")
            .bind(project).bind(actor.to_string()).bind(&clusters).bind(&logins).bind(&caps).bind(hours).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(json!({"members":users.len(),"clusters":clusters.len()}))
    }
}
