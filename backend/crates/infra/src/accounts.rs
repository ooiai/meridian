use super::*;

pub(super) async fn new_password(input: Password) -> Result<String> {
    tokio::task::spawn_blocking(move || input.hash()).await?
}

impl Service {
    // All replicas in this deployment must accept the same sealed input.
    pub(super) fn password_key(&self) -> crypto_box::SecretKey {
        let material = mac(
            &self.root,
            "meridian/password-migration/v1",
            self.deployment.as_bytes(),
        );
        crypto_box::SecretKey::from_bytes(hex::FromHex::from_hex(material).expect("32-byte HMAC"))
    }

    pub(super) fn public_password_key(&self) -> String {
        hex::encode(self.password_key().public_key().as_bytes())
    }

    pub async fn login_password_key(&self) -> Result<Option<String>> {
        // Same response for every visitor, independent of the login entered.
        let needed: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM operators WHERE enabled AND password_hash LIKE '$argon2%')",
        )
        .fetch_one(&self.db)
        .await?;
        Ok(needed.then(|| self.public_password_key()))
    }

    pub async fn account_activity(&self, actor: i64, v: &V) -> Result<V> {
        sqlx::query_scalar(
            "SELECT jsonb_build_object('items', ARRAY(
                SELECT jsonb_build_object('id',e.id::text,'action',e.action,'time',e.occurred_at,
                    'actor',CASE WHEN e.action <> 'bootstrap-account' THEN o.login END)
                FROM audit_events e LEFT JOIN operators o ON o.id::text=e.actor
                WHERE e.project_id IS NULL AND e.cluster_id IS NULL AND (
                    (e.action='bootstrap-account' AND e.actor=$2) OR
                    (e.action IN ('create-member','disable','enable','reset-password','change-password')
                      AND e.metadata->>'id'=$2))
                ORDER BY e.id DESC LIMIT 10
            )) FROM operators WHERE id=$1 AND enabled AND admin",
        )
        .bind(actor)
        .bind(id(v, "member_id")?.to_string())
        .fetch_optional(&self.db)
        .await?
        .context("forbidden")
    }

    // Recheck the session and account revision after the expensive password work.
    // Refresh only this session's sensitive-operation window, never its expiry.
    pub async fn verify_identity(
        &self,
        uid: i64,
        session: &str,
        current: Password,
        replacement: Option<Password>,
    ) -> Result<V> {
        let key = digest(session);
        let (hash, epoch): (String, i64) = sqlx::query_as(
            "SELECT o.password_hash,o.epoch FROM operators o
             JOIN operator_sessions s ON s.operator_id=o.id AND s.epoch=o.epoch
             WHERE o.id=$1 AND o.enabled AND s.digest=$2 AND s.revoked_at IS NULL AND s.expires_at>now()",
        ).bind(uid).bind(&key).fetch_optional(&self.db).await?.context("unauthorized")?;
        let current = current.for_record(&hash, || self.password_key())?;
        ensure!(
            replacement
                .as_ref()
                .is_none_or(|next| !next.same_as(&current)),
            "invalid"
        );
        ensure!(
            tokio::task::spawn_blocking(move || current.verify(&hash)).await?,
            "wrong_password"
        );
        let replacement = match replacement {
            Some(raw) => Some(new_password(raw).await?),
            None => None,
        };
        let mut tx = self.db.begin().await?;
        let next = if let Some(hash) = replacement {
            let next: i64 = sqlx::query_scalar(
                "UPDATE operators SET password_hash=$1,epoch=epoch+1
                 WHERE id=$2 AND enabled AND epoch=$3 RETURNING epoch",
            )
            .bind(hash)
            .bind(uid)
            .bind(epoch)
            .fetch_optional(&mut *tx)
            .await?
            .context("conflict")?;
            audit(
                &mut tx,
                None,
                None,
                uid,
                "change-password",
                json!({"id":uid.to_string()}),
            )
            .await?;
            next
        } else {
            epoch
        };
        let updated = sqlx::query("UPDATE operator_sessions SET authenticated_at=now(),epoch=$1
            WHERE digest=$2 AND operator_id=$3 AND epoch=$4 AND revoked_at IS NULL AND expires_at>now()
            AND EXISTS (SELECT FROM operators WHERE id=$3 AND epoch=$1 AND enabled)")
            .bind(next).bind(key).bind(uid).bind(epoch).execute(&mut *tx).await?;
        ensure!(updated.rows_affected() == 1, "unauthorized");
        tx.commit().await?;
        Ok(json!({}))
    }

    pub async fn manage_member(&self, actor: i64, v: &V) -> Result<V> {
        let uid = id(v, "member_id")?;
        let login = string(v, "login")?;
        let epoch = id(v, "expected_epoch")?;
        let op = string(v, "op")?;
        ensure!(actor != uid, "forbidden");
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, actor).await?;
        let (enabled, hash) = match op {
            "enable" => (Some(true), None),
            "disable" => (Some(false), None),
            "reset-password" => (
                None,
                Some(new_password(Password::read(&v["password"])?).await?),
            ),
            _ => anyhow::bail!("invalid"),
        };
        // Bumping epoch invalidates all sessions, even after a later re-enable.
        let result = sqlx::query(
            "UPDATE operators SET enabled=coalesce($1,enabled),
            password_hash=coalesce($2,password_hash),epoch=epoch+1
            WHERE id=$3 AND login=$4 AND epoch=$5 AND NOT admin AND enabled IS DISTINCT FROM $1",
        )
        .bind(enabled)
        .bind(hash)
        .bind(uid)
        .bind(login)
        .bind(epoch)
        .execute(&mut *tx)
        .await?;
        ensure!(result.rows_affected() == 1, "conflict");
        audit(
            &mut tx,
            None,
            None,
            actor,
            op,
            json!({"id":uid.to_string(),"login":login}),
        )
        .await?;
        tx.commit().await?;
        Ok(json!({}))
    }
}
