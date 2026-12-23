use super::*;

pub(super) async fn stored(tx: &mut Tx<'_>, c: i64) -> Result<Vec<String>> {
    let saved: Vec<String> =
        sqlx::query_scalar("SELECT paths FROM cluster_field_orders WHERE cluster_id=$1")
            .bind(c)
            .fetch_optional(&mut **tx)
            .await?
            .unwrap_or_default();
    Ok(saved)
}

pub(super) async fn load(tx: &mut Tx<'_>, c: i64, rules: &Schema) -> Result<Vec<String>> {
    Ok(field_order(rules, &stored(tx, c).await?))
}

pub(super) async fn save(tx: &mut Tx<'_>, c: i64, paths: &[String], pending: bool) -> Result<()> {
    sqlx::query(
        "INSERT INTO cluster_field_orders(cluster_id, paths, pending_paths)
        VALUES($1, CASE WHEN $3 THEN '{}'::text[] ELSE $2 END, CASE WHEN $3 THEN $2 END)
        ON CONFLICT(cluster_id) DO UPDATE SET
        paths=CASE WHEN $3 THEN cluster_field_orders.paths ELSE $2 END,
        pending_paths=excluded.pending_paths",
    )
    .bind(c)
    .bind(paths)
    .bind(pending)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

impl Service {
    pub async fn reorder(&self, uid: i64, v: &V) -> Result<V> {
        let c = id(v, "cluster_id")?;
        let mut tx = self.db.begin().await?;
        let row = authorize(&mut tx, uid, c, "read").await?;
        authorize(&mut tx, uid, c, "publish").await?;
        authorize(&mut tx, uid, c, "import").await?;
        admin::require_admin(&mut tx, uid).await?;
        ensure!(
            v["deployment"] == self.deployment && v["scope"] == json!(scope(&row)),
            "forbidden"
        );
        ensure!(
            row.get::<Option<i64>, _>("pending_release_id").is_none(),
            "conflict"
        );
        let rules = schema(&mut tx, row.get("target_schema_id")).await?.0;
        let old = load(&mut tx, c, &rules).await?;
        ensure!(v["expected_order"] == json!(old), "conflict");
        let paths: Vec<String> = serde_json::from_value(v["field_order"].clone())?;
        ensure!(field_order(&rules, &paths) == paths, "invalid");
        save(&mut tx, c, &paths, false).await?;
        audit(
            &mut tx,
            Some(row.get("project_id")),
            Some(c),
            uid,
            "reorder",
            json!({}),
        )
        .await?;
        tx.commit().await?;
        Ok(json!({}))
    }
}
