use super::*;

pub(super) async fn latest(tx: &mut Tx<'_>, c: i64) -> Result<V> {
    Ok(sqlx::query_scalar::<_, V>(
        "SELECT jsonb_build_object('id',id::text,'used',used,'capacity',capacity,
          'expires',extract(epoch FROM expires_at)::bigint,'hours',credential_hours,
          'status',CASE WHEN revoked_at IS NOT NULL THEN 'revoked'
                        WHEN used=capacity THEN 'full'
                        WHEN expires_at<=clock_timestamp() THEN 'expired' ELSE 'active' END)
         FROM enrollment_tokens WHERE cluster_id=$1 ORDER BY id DESC LIMIT 1",
    )
    .bind(c)
    .fetch_optional(&mut **tx)
    .await?
    .unwrap_or(V::Null))
}

impl Service {
    pub async fn enrollment_token(&self, uid: i64, v: &V) -> Result<V> {
        let c = id(&v["scope"], "cluster")?;
        let mut tx = self.db.begin().await?;
        let row = authorize(&mut tx, uid, c, "issue").await?;
        authorize(&mut tx, uid, c, "read").await?;
        ensure!(
            v["deployment"] == self.deployment && v["scope"] == json!(scope(&row)),
            "forbidden"
        );
        let action = match string(v, "op")? {
            "issue" => {
                let policy: EnrollmentPolicy = serde_json::from_value(v["policy"].clone())?;
                policy.validate()?;
                let hash = string(v, "digest")?;
                ensure!(valid_digest(hash), "invalid");
                ensure!(
                    row.get::<Option<i64>, _>("current_release_id").is_some(),
                    "unpublished"
                );
                ensure!(latest(&mut tx, c).await?["status"] != "active", "conflict");
                let result = sqlx::query(
                    "INSERT INTO enrollment_tokens(cluster_id,issuer,digest,capacity,credential_hours,expires_at)
                     VALUES($1,$2,$3,$4,$5,clock_timestamp()+$6::int*interval '1 minute') ON CONFLICT DO NOTHING"
                ).bind(c).bind(uid).bind(hash).bind(policy.capacity).bind(policy.credential_hours)
                 .bind(policy.minutes).execute(&mut *tx).await?;
                ensure!(result.rows_affected() == 1, "conflict");
                "issue-enrollment"
            }
            "revoke" => {
                let result = sqlx::query(
                    "UPDATE enrollment_tokens SET revoked_at=clock_timestamp()
                     WHERE cluster_id=$1 AND id=$2 AND revoked_at IS NULL AND used<capacity AND expires_at>clock_timestamp()"
                ).bind(c).bind(id(v,"id")?).execute(&mut *tx).await?;
                ensure!(result.rows_affected() == 1, "conflict");
                "revoke-enrollment"
            }
            _ => anyhow::bail!("invalid"),
        };
        let status = latest(&mut tx, c).await?;
        audit(
            &mut tx,
            Some(row.get("project_id")),
            Some(c),
            uid,
            action,
            status.clone(),
        )
        .await?;
        tx.commit().await?;
        Ok(status)
    }

    pub async fn enroll(&self, bearer: &str, v: &V) -> Result<V> {
        ensure!(
            bearer.strip_prefix("mrj_").is_some_and(valid_digest),
            "unauthorized"
        );
        let c = id(&v["scope"], "cluster")?;
        let instance = string(v, "instance")?;
        let hash = string(v, "digest")?;
        ensure!(
            code(instance) && valid_digest(hash) && hash != digest(bearer),
            "invalid"
        );
        let mut tx = self.db.begin().await?;
        // Look up the invitation first. Serialize all mutations in the same
        // cluster -> token order as issuance and revocation, then recheck expiry.
        let (tid, uid): (i64, i64) = sqlx::query_as(
            "SELECT id,issuer FROM enrollment_tokens WHERE cluster_id=$1 AND digest=$2
             AND revoked_at IS NULL AND expires_at>clock_timestamp()",
        )
        .bind(c)
        .bind(digest(bearer))
        .fetch_optional(&mut *tx)
        .await?
        .context("unauthorized")?;
        let row = authorize(&mut tx, uid, c, "issue").await?;
        authorize(&mut tx, uid, c, "read").await?;
        ensure!(
            v["deployment"] == self.deployment && v["scope"] == json!(scope(&row)),
            "forbidden"
        );
        let sid: i64 = sqlx::query_scalar(
            "SELECT schema_id FROM config_releases WHERE cluster_id=$1 AND id=$2",
        )
        .bind(c)
        .bind(row.get::<Option<i64>, _>("current_release_id"))
        .fetch_optional(&mut *tx)
        .await?
        .context("unpublished")?;
        ensure!(
            v["contract"] == json!(protocol(&mut tx, sid).await?.1),
            "incompatible"
        );
        let hours: i32 = sqlx::query_scalar(
            "SELECT credential_hours FROM enrollment_tokens WHERE id=$1 AND revoked_at IS NULL
             AND expires_at>clock_timestamp() FOR UPDATE",
        )
        .bind(tid)
        .fetch_optional(&mut *tx)
        .await?
        .context("unauthorized")?;
        // An exact replay after a lost response never consumes another slot,
        // and cannot revive a revoked/rotated credential or claim an existing name.
        let prior: Option<String> = sqlx::query_scalar(
            "SELECT k.public_id FROM clients l JOIN client_credentials k ON k.client_id=l.id
             WHERE l.cluster_id=$1 AND l.instance_id=$2 AND l.enabled AND k.enrollment_id=$3
               AND k.digest=$4 AND k.revoked_at IS NULL AND k.expires_at>clock_timestamp()",
        )
        .bind(c)
        .bind(instance)
        .bind(tid)
        .bind(hash)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(key) = prior {
            return Ok(json!({"public_id":key}));
        }
        let updated = sqlx::query(
            "UPDATE enrollment_tokens SET used=used+1
             WHERE id=$1 AND used<capacity AND expires_at>clock_timestamp()",
        )
        .bind(tid)
        .execute(&mut *tx)
        .await?;
        ensure!(updated.rows_affected() == 1, "conflict");
        let client: i64 = sqlx::query_scalar(
            "INSERT INTO clients(cluster_id,instance_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id"
        )
        .bind(c)
        .bind(instance)
        .fetch_optional(&mut *tx)
        .await?
        .context("conflict")?;
        let key = token()[..16].to_owned();
        let result = sqlx::query(
            "INSERT INTO client_credentials(public_id,client_id,digest,expires_at,enrollment_id)
             VALUES($1,$2,$3,clock_timestamp()+$4::int*interval '1 hour',$5) ON CONFLICT DO NOTHING"
        )
        .bind(&key)
        .bind(client)
        .bind(hash)
        .bind(hours)
        .bind(tid)
        .execute(&mut *tx)
        .await?;
        ensure!(result.rows_affected() == 1, "conflict");
        audit(
            &mut tx,
            Some(row.get("project_id")),
            Some(c),
            uid,
            "enroll",
            json!({"instance":instance,"key":key,"enrollment":tid.to_string()}),
        )
        .await?;
        tx.commit().await?;
        Ok(json!({"public_id":key}))
    }
}
