use super::*;
use redis::AsyncCommands;

impl Service {
    pub async fn draft(&self, uid: i64, session: &str, v: &V) -> Result<V> {
        let c = id(v, "cluster_id")?;
        let mut tx = self.db.begin().await?;
        let row = authorize(&mut tx, uid, c, "read").await?;
        authorize(&mut tx, uid, c, "publish").await?;
        let managed = v["managed"] == true;
        if managed {
            authorize(&mut tx, uid, c, "import").await?;
        }
        ensure!(
            v["deployment"] == self.deployment && v["scope"] == json!(scope(&row)),
            "forbidden"
        );
        let current = row.get::<Option<i64>, _>("current_release_id");
        let epoch = row.get::<i64, _>("auth_epoch");
        let schema = row.get::<i64, _>("target_schema_id");
        ensure!(
            v.get("expected_release_id") == Some(&json!(current.map(|id| id.to_string())))
                && row.get::<Option<i64>, _>("pending_release_id").is_none()
                && id(v, "epoch")? == epoch,
            "conflict"
        );
        // Never return a draft across sessions, permissions or configuration versions.
        let key = format!(
            "meridian:{}:draft:{}:{uid}:{c}:{epoch}:{managed}:{schema}:{}",
            self.deployment,
            digest(session),
            current.unwrap_or_default()
        );
        tx.commit().await?;
        let mut conn = self.commands().await?;
        match string(v, "op")? {
            "save" => {
                let reason = v["reason"].as_str().context("invalid")?;
                let changes = v["changes"].as_object().context("invalid")?;
                // Incomplete edits are valid drafts. Preview and publish still validate the schema.
                ensure!(
                    reason.chars().count() <= 240
                        && !changes.is_empty()
                        && changes.values().all(V::is_object),
                    "invalid"
                );
                let bytes = serde_json::to_vec(&json!({"changes":changes,"reason":reason}))?;
                ensure!(bytes.len() <= 1048576, "config_size");
                let encrypted = seal(&self.root, &key, &bytes)?;
                conn.set_ex::<_, _, ()>(&key, encrypted, 8 * 3600).await?;
            }
            "load" => {
                let data: Option<Vec<u8>> = conn.get(&key).await?;
                if let Some(data) = data {
                    return Ok(serde_json::from_slice(&open(&self.root, &key, &data)?)?);
                }
            }
            "delete" => conn.del::<_, ()>(&key).await?,
            _ => anyhow::bail!("invalid"),
        }
        Ok(V::Null)
    }
}
