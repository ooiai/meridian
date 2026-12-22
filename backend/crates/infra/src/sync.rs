use super::*;

impl Service {
    // Lock both ends in ID order. Rebuild the selection from the published source
    // during preview and publication, never trust values supplied by the browser.
    pub(super) async fn sync_endpoints(
        &self,
        tx: &mut Tx<'_>,
        uid: i64,
        c: i64,
        v: &V,
    ) -> Result<(PgRow, PgRow)> {
        let sync = &v["sync"];
        let src = id(&sync["source"], "cluster")?;
        ensure!(
            src != c && sync["deployment"] == self.deployment,
            "forbidden"
        );
        let (left, right) = (src.min(c), src.max(c));
        let a = authorize(tx, uid, left, "read").await?;
        let b = authorize(tx, uid, right, "read").await?;
        let (source, target) = if src < c { (a, b) } else { (b, a) };
        let from = scope(&source);
        let to = scope(&target);
        ensure!(
            sync["source"] == json!(from)
                && sync["target"] == json!(to)
                && from.project == to.project
                && from.application == to.application
                && from.environment != to.environment,
            "forbidden"
        );
        Ok((source, target))
    }

    pub(super) async fn sync_data(
        &self,
        tx: &mut Tx<'_>,
        (source, target): (PgRow, PgRow),
        v: &V,
        apply: bool,
    ) -> Result<V> {
        let sync = &v["sync"];
        let rid = source
            .get::<Option<i64>, _>("current_release_id")
            .context("unpublished")?;
        let current = target.get::<Option<i64>, _>("current_release_id");
        let snapshot = self.snapshot(tx, &source, rid).await?;

        let source_id: i64 = source.get("target_schema_id");
        let target_id: i64 = target.get("target_schema_id");
        let (rules, revision) = schema(tx, source_id).await?;
        ensure!(snapshot.contract == revision, "import required");
        let (mut dest, target_revision) = schema(tx, target_id).await?;
        let old = if let Some(id) = current {
            let active = self.snapshot(tx, &target, id).await?;
            ensure!(active.contract == target_revision, "import required");
            active.sets
        } else {
            json!({})
        };
        let selected: Vec<String> = if apply {
            ensure!(id(sync, "release")? == rid, "conflict");
            serde_json::from_value(sync["paths"].clone())?
        } else {
            vec![]
        };
        let mut changes = json!({});
        let mut items = vec![];
        let mut added = false;
        let mut count = 0;
        for (group, def) in &rules {
            for (key, field) in &def.fields {
                let path = format!("{group}.{key}");
                let other = dest.get(group).and_then(|d| d.fields.get(key));
                if !syncable(field) || other.is_some_and(|f| !syncable(f)) {
                    continue;
                }
                let Some(value) = snapshot.sets[group].get(key) else {
                    continue;
                };
                let before = old[group].get(key);
                let mismatch =
                    other.is_some_and(|f| f.kind != field.kind || f.format != field.format);
                if before == Some(value) && !mismatch {
                    continue;
                }
                if !apply {
                    items.push(json!({"path":path,"new":other.is_none(),"mismatch":mismatch,"before":before,"missing":before.is_none(),"after":value}));
                } else if selected.contains(&path) {
                    ensure!(!mismatch, "field_invalid");
                    if other.is_none() {
                        dest.entry(group.clone())
                            .or_insert_with(|| Definition {
                                required: false,
                                fields: Default::default(),
                            })
                            .fields
                            .insert(key.clone(), field.clone());
                        added = true;
                    }
                    changes[group][key] = value.clone();
                    count += 1;
                }
            }
        }
        if !apply {
            return Ok(
                json!({"items":items,"release":rid.to_string(),"version":snapshot.version,"current":current.map(|n|n.to_string())}),
            );
        }
        ensure!(count > 0 && count == selected.len(), "conflict");
        let mut data = v.clone();
        if added {
            data["document"] = changes;
            data["strategy"] = json!("merge");
            data["base_contract"] = json!(protocol(tx, target_id).await?.1);
            data["structure"] = json!({"rules":dest});
        } else {
            data["changes"] = changes;
        }
        Ok(data)
    }
    pub async fn compare_environments(&self, uid: i64, v: &V) -> Result<V> {
        let mut tx = self.db.begin().await?;
        let endpoints = self
            .sync_endpoints(&mut tx, uid, id(v, "cluster_id")?, v)
            .await?;
        self.sync_data(&mut tx, endpoints, v, false).await
    }
}
