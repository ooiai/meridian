use super::*;

fn include_definitions(paths: &mut Vec<String>, changes: &[V]) {
    if !changes.is_empty() {
        paths.extend(
            changes
                .iter()
                .filter_map(|item| item["path"].as_str().map(str::to_owned)),
        );
        paths.sort();
        paths.dedup();
    }
}

async fn require_admin(tx: &mut Tx<'_>, uid: i64) -> Result<()> {
    sqlx::query("SELECT 1 FROM operators WHERE id=$1 AND enabled AND admin FOR SHARE")
        .bind(uid)
        .fetch_optional(&mut **tx)
        .await?
        .context("forbidden")?;
    Ok(())
}

async fn audit_form_diff(tx: &mut Tx<'_>, row: &PgRow, uid: i64, diff: &V) -> Result<()> {
    let paths: Vec<_> = diff["paths"]
        .as_array()
        .context("paths")?
        .iter()
        .filter_map(V::as_str)
        .filter(|path| {
            path.split_once('.')
                .is_some_and(|(group, key)| diff["secrets"][group].get(key).is_some())
        })
        .collect();
    if !paths.is_empty() {
        audit(tx, Some(row.get("project_id")), Some(row.get("id")), uid, "reveal",
            json!({"release_id":row.get::<Option<i64>,_>("current_release_id").map(|id| id.to_string()),"paths":paths})).await?;
    }
    Ok(())
}

impl Service {
    pub(super) async fn snapshot(
        &self,
        tx: &mut Tx<'_>,
        row: &PgRow,
        rid: i64,
    ) -> Result<Snapshot> {
        let c: i64 = row.get("id");
        let p: i64 = row.get("project_id");
        let r = sqlx::query("SELECT * FROM config_releases WHERE cluster_id=$1 AND id=$2")
            .bind(c)
            .bind(rid)
            .fetch_one(&mut **tx)
            .await?;
        let sid = r.get("schema_id");
        let (s, contract) = schema(tx, sid).await?;
        let mut sets = json!({});
        let mut refs = vec![];
        let rows = sqlx::query("SELECT d.code::text AS code,v.id,v.ciphertext,v.content_mac,k.wrapped_key,k.version FROM config_release_items i JOIN config_revisions v ON v.id=i.revision_id JOIN project_keys k ON k.id=v.key_id JOIN config_set_definitions d ON d.id=i.definition_id WHERE i.release_id=$1 AND i.cluster_id=$2 ORDER BY d.code COLLATE \"C\"")
            .bind(rid)
            .bind(c)
            .fetch_all(&mut **tx).await?;
        for item in rows {
            let name: String = item.get("code");
            let rev: i64 = item.get("id");
            let kv: i64 = item.get("version");
            let dek = open(
                &self.root,
                &format!("{}:{p}:{kv}", self.deployment),
                item.get("wrapped_key"),
            )?;
            let bytes = open(
                &dek,
                &format!("{p}:{c}:{name}:{rev}"),
                item.get("ciphertext"),
            )?;
            let hash = mac(&self.root, &format!("set:{c}:{name}"), &bytes);
            ensure!(
                hash == item.get::<String, _>("content_mac"),
                "content integrity"
            );
            refs.push((name.clone(), rev, hash));
            sets[name] = serde_json::from_slice(&bytes)?;
        }
        let ver: i64 = r.get("version");
        let mode: String = r.get("mode");
        ensure!(
            mac(
                &self.root,
                "manifest",
                &serde_json::to_vec(&(c, ver, sid, &contract, &mode, refs))?
            ) == r.get::<String, _>("manifest_mac"),
            "manifest integrity"
        );
        validate(&s, &sets)?;
        Ok(Snapshot {
            scope: scope(row),
            deployment: self.deployment.clone(),
            contract,
            release_id: rid.to_string(),
            version: ver.to_string(),
            mode,
            sets,
        })
    }
    async fn store(
        &self,
        tx: &mut Tx<'_>,
        row: &PgRow,
        uid: i64,
        (sid, sets): (i64, &V),
        mode: Mode,
        v: &V,
    ) -> Result<i64> {
        let c: i64 = row.get("id");
        let p: i64 = row.get("project_id");

        let base: Option<i64> = row.get("current_release_id");
        let ver: i64 = row.get("next_version");
        let k = sqlx::query("SELECT * FROM project_keys WHERE project_id=$1 AND active")
            .bind(p)
            .fetch_one(&mut **tx)
            .await?;
        let dek = open(
            &self.root,
            &format!("{}:{p}:{}", self.deployment, k.get::<i64, _>("version")),
            k.get("wrapped_key"),
        )?;
        let mut refs = vec![];
        let mut items = vec![];
        for (name, data) in sets
            .as_object()
            .context("sets")?
            .iter()
            .collect::<std::collections::BTreeMap<_, _>>()
        {
            let did: i64 = sqlx::query_scalar(
                "SELECT definition_id
            FROM config_schema_sets m
            JOIN config_set_definitions d ON d.id=m.definition_id
            WHERE schema_id=$1 AND d.code=$2",
            )
            .bind(sid)
            .bind(name)
            .fetch_one(&mut **tx)
            .await?;
            let bytes = serde_json::to_vec(data)?;
            let hash = mac(&self.root, &format!("set:{c}:{name}"), &bytes);
            let existing: Option<i64> = sqlx::query_scalar(
                "SELECT v.id
            FROM config_release_items i
            JOIN config_revisions v ON v.id=i.revision_id
            WHERE i.release_id=$1 AND i.definition_id=$2 AND v.content_mac=$3 AND v.schema_id=$4",
            )
            .bind(base)
            .bind(did)
            .bind(&hash)
            .bind(sid)
            .fetch_optional(&mut **tx)
            .await?;
            let rev = if let Some(id) = existing {
                id
            } else {
                let id: i64 = sqlx::query_scalar(
                    "SELECT nextval(pg_get_serial_sequence('config_revisions','id'))",
                )
                .fetch_one(&mut **tx)
                .await?;
                let cipher = seal(&dek, &format!("{p}:{c}:{name}:{id}"), &bytes)?;
                sqlx::query("INSERT INTO
            config_revisions(id,project_id,cluster_id,definition_id,schema_id,revision_no,ciphertext,content_mac,key_id,created_by)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)")
            .bind(id)
            .bind(p)
            .bind(c)
            .bind(did)
            .bind(sid)
            .bind(ver)
            .bind(cipher)
            .bind(&hash)
            .bind(k.get::<i64,_>("id"))
            .bind(uid)
            .execute(&mut **tx).await?;
                id
            };
            refs.push((name, rev, hash));
            items.push((did, rev))
        }
        let mode = serde_json::to_value(mode)?;
        let mode = mode.as_str().unwrap();
        let hash = mac(
            &self.root,
            "manifest",
            &serde_json::to_vec(&(c, ver, sid, schema(tx, sid).await?.1, mode, refs))?,
        );
        let rid: i64 = sqlx::query_scalar("INSERT INTO
            config_releases(cluster_id,application_id,schema_id,version,base_release_id,rollback_of,manifest_mac,mode,reason,created_by)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
            RETURNING id")
            .bind(c)
            .bind(row.get::<i64,_>("application_id"))
            .bind(sid)
            .bind(ver)
            .bind(base)
            .bind(id(v,"rollback_of").ok())
            .bind(hash)
            .bind(mode)
            .bind(string(v,"reason")?)
            .bind(uid)
            .fetch_one(&mut **tx).await?;
        for (did, rev) in items {
            sqlx::query("INSERT INTO config_release_items VALUES($1,$2,$3,$4,$5)")
                .bind(c)
                .bind(rid)
                .bind(did)
                .bind(rev)
                .bind(sid)
                .execute(&mut **tx)
                .await?;
        }
        Ok(rid)
    }
    async fn version_data(
        &self,
        tx: &mut Tx<'_>,
        row: &PgRow,
        version: i64,
    ) -> Result<(Schema, V)> {
        let (rid, sid): (i64, i64) = sqlx::query_as(
            "SELECT id,schema_id FROM config_releases WHERE cluster_id=$1 AND version=$2",
        )
        .bind(row.get::<i64, _>("id"))
        .bind(version)
        .fetch_optional(&mut **tx)
        .await?
        .context("invalid")?;
        let snapshot = self.snapshot(tx, row, rid).await?;
        Ok((schema(tx, sid).await?.0, snapshot.sets))
    }

    pub(super) async fn monitored_instances(&self, c: i64, version: Option<&str>) -> Result<V> {
        // Heartbeats expire after 90 s. Keep missing instances visible even
        // after Redis drops their last report, until their keys are retired.
        let expected: Vec<String> = sqlx::query_scalar(
            "SELECT l.instance_id::text FROM clients l WHERE l.cluster_id=$1 AND l.enabled
                       AND EXISTS (SELECT FROM client_credentials k WHERE k.client_id=l.id
                         AND k.revoked_at IS NULL AND k.expires_at>now()
                         AND k.valid_from < now()-interval '90 seconds')",
        )
        .bind(c)
        .fetch_all(&self.db)
        .await?;

        let mut live = self.instances(c).await.unwrap_or(V::Null);
        if let Some(items) = live.as_array_mut() {
            let pilot=sqlx::query_as::<_,(Vec<String>,String)>("SELECT p.targets,r.version::text FROM release_plans p
                JOIN config_releases r ON r.id=p.release_id WHERE p.cluster_id=$1 AND state='canary'")
                .bind(c).fetch_optional(&self.db).await?;
            if let Some((targets, ver)) = pilot {
                let selected = targets
                    .into_iter()
                    .collect::<std::collections::HashSet<_>>();
                for item in items.iter_mut() {
                    if item["instance"]
                        .as_str()
                        .is_some_and(|n| selected.contains(n))
                    {
                        item["pilot"] = json!(ver);
                    }
                }
            }
            annotate_instances(items, &expected, version);
        }
        Ok(live)
    }

    pub async fn read(&self, uid: i64, v: &V, action: &str) -> Result<V> {
        let c = id(v, "cluster_id")?;
        let mut tx = self.db.begin().await?;
        let row = authorize(
            &mut tx,
            uid,
            c,
            if action == "audit" { "audit" } else { "read" },
        )
        .await?;
        let managed = v.get("managed") == Some(&V::Bool(true));
        if managed {
            authorize(&mut tx, uid, c, "import").await?;
        }
        let before = id(v, "before").unwrap_or(i64::MAX);
        let sid: i64 = row.get("target_schema_id");
        let (_, contract) = protocol(&mut tx, sid).await?;
        let current: Option<i64> = row.get("current_release_id");
        let pending: Option<i64> = row.get("pending_release_id");
        let mut out = json!({"cluster_id":c.to_string(),"current":current.map(|n|n.to_string()),"pending":pending.map(|n|n.to_string()),"contract":contract});
        if row.get::<bool, _>("require_review") {
            out["review"] = json!(true);
        }
        if let Some(rid) = current
            && action != "current"
        {
            let (version, active): (String, i64) = sqlx::query_as(
                "SELECT version::text, schema_id FROM config_releases WHERE cluster_id=$1 AND id=$2",
            )
            .bind(c)
            .bind(rid)
            .fetch_one(&mut *tx)
            .await?;
            out["version"] = version.into();
            // A pending protocol upgrade must not change the bootstrap of a new replica.
            if action == "clients" && v["summary"] != true && active != sid {
                out["enrollment_contract"] = json!(protocol(&mut tx, active).await?.1);
            }
        }
        let s = if matches!(action, "current" | "schema" | "compare") {
            schema(&mut tx, sid).await?.0
        } else {
            Schema::new()
        };
        match action {
            "schema" => {
                let mut rules = serde_json::to_value(&s)?;
                for def in rules.as_object_mut().context("rules")?.values_mut() {
                    for field in def["fields"]
                        .as_object_mut()
                        .context("fields")?
                        .values_mut()
                    {
                        if field["editable"] != true && (!managed || field["access"] != "managed") {
                            field.as_object_mut().context("rule")?.remove("choices");
                        }
                    }
                }
                out["rules"] = rules;
            }
            "compare" => {
                let from = id(v, "from_version")?;
                let to = id(v, "to_version")?;
                ensure!(from > 0 && to > 0 && from != to, "invalid");
                let (a, old) = self.version_data(&mut tx, &row, from).await?;
                let (b, new) = self.version_data(&mut tx, &row, to).await?;
                return Ok(compare_versions(&s, (&a, &old), (&b, &new), managed));
            }
            "audit" => {
                let filters = &v["filters"];
                let text = |k: &str| -> Result<Option<&str>> {
                    let value = filters.get(k).map(|_| string(filters, k)).transpose()?;
                    ensure!(value.is_none_or(|x| x.len() <= 512), "invalid");
                    Ok(value)
                };
                let time = |k: &str| -> Result<Option<i64>> {
                    filters
                        .get(k)
                        .map(|t| {
                            t.as_i64()
                                .filter(|n| (0..=253402300800000).contains(n))
                                .context("invalid")
                        })
                        .transpose()
                };
                let start = time("start")?;
                let end = time("end")?;
                ensure!(filters.is_null() || filters.is_object(), "invalid");
                ensure!(start.zip(end).is_none_or(|(a, b)| a < b), "invalid");
                out["items"] = V::Array(
                    sqlx::query_scalar(include_str!("../sql/audit.sql"))
                        .bind(c)
                        .bind(before)
                        .bind(text("action")?)
                        .bind(text("actor")?)
                        .bind(start)
                        .bind(end)
                        .bind(text("keyword")?)
                        .fetch_all(&mut *tx)
                        .await?,
                )
            }
            "history" => {
                out["items"] = V::Array(
                    sqlx::query_scalar(include_str!("../sql/history.sql"))
                        .bind(c)
                        .bind(before)
                        .bind(if v["summary"] == true { 5i64 } else { 51 })
                        .fetch_all(&mut *tx)
                        .await?,
                )
            }
            "clients" => {
                if v["summary"] != true {
                    out["enrollment"] = enrollment::latest(&mut tx, c).await?;
                }
                out["renewal"] = json!({"enabled":row.get::<Option<i64>,_>("renewal_actor").is_some(),"revision":row.get::<i64,_>("renewal_revision").to_string(),"hours":row.get::<i32,_>("renewal_hours"),"lead":row.get::<i32,_>("renewal_lead")});
                let (mut keys, total, urgent): (Vec<V>, i64, i64) =
                    sqlx::query_as(include_str!("../sql/clients.sql"))
                        .bind(c)
                        .bind(v["before"].as_str())
                        .bind(v["attention"] == true)
                        .bind(v["summary"] == true)
                        .fetch_one(&mut *tx)
                        .await?;
                tx.commit().await?;
                out["notices"] = json!({"total":total,"urgent":urgent});
                if v["summary"] == true {
                    return Ok(out);
                }
                if let Ok(V::Array(live)) = self.instances(c).await {
                    let capable: std::collections::HashSet<_> = live
                        .iter()
                        .filter(|item| rotation::capable(item))
                        .filter_map(|item| item["key"].as_str())
                        .collect();
                    for key in &mut keys {
                        if key["key"].as_str().is_some_and(|id| capable.contains(id)) {
                            key["automatic"] = json!(true);
                        }
                    }
                }
                out["items"] = V::Array(keys);
            }
            "instances" => {
                tx.commit().await?;
                let mut live = self.monitored_instances(c, out["version"].as_str()).await?;
                if let Some(items) = live.as_array_mut()
                    && (v["paged"] == true || v["summary"] == true)
                {
                    let total = items.len();
                    let active = items
                        .iter()
                        .filter(|r| r["status"] == "active" && r["applied"] == out["version"])
                        .count();
                    let alerts = items.iter().filter(|r| r.get("alert").is_some()).count();
                    let urgent = items
                        .iter()
                        .filter(|r| {
                            r.get("alert").is_some()
                                && r["alert"] != "pending_restart"
                                && r["alert"] != "out_of_sync"
                        })
                        .count();
                    out["stats"] =
                        json!({"total":total,"active":active,"alerts":alerts,"urgent":urgent});
                    if v["summary"] == true {
                        items.sort_by_key(|r| r.get("alert").is_none());
                        items.truncate(5);
                    } else {
                        items.retain(|r| v["attention"] != true || r.get("alert").is_some());
                        items.sort_unstable_by(|a, b| {
                            (a["instance"].as_str(), a["run_id"].as_str())
                                .cmp(&(b["instance"].as_str(), b["run_id"].as_str()))
                        });
                        let offset = usize::try_from(before).unwrap_or(0);
                        let start = if v.get("before").is_none() {
                            0
                        } else {
                            offset.min(items.len())
                        };
                        out["has_more"] = json!(items.len() > start + 50);
                        out["next"] = json!((start + 50).to_string());
                        items.drain(..start);
                        items.truncate(50);
                    }
                }
                out["items"] = live;
                return Ok(out);
            }
            "current" => {
                let reveal = v.get("reveal");
                if reveal.is_some() {
                    ensure!(
                        managed && v["form"] == true && v.get("release_id").is_none(),
                        "forbidden"
                    );
                    ensure!(Some(id(v, "expected_release_id")?) == current, "conflict");
                }
                out["values"] = json!({});
                let mut active = json!({});
                let mut baseline_schema = None;
                if managed && current.is_none() {
                    out["rules"] = serde_json::to_value(&s)?;
                }
                if let Some(rid) = v
                    .get("release_id")
                    .map(|_| id(v, "release_id"))
                    .transpose()?
                    .or(current)
                {
                    let snap = self.snapshot(&mut tx, &row, rid).await?;
                    let old_sid = sqlx::query_scalar(
                        "SELECT schema_id FROM config_releases WHERE cluster_id=$1 AND id=$2",
                    )
                    .bind(c)
                    .bind(rid)
                    .fetch_one(&mut *tx)
                    .await?;
                    ensure!(reveal.is_none() || sid == old_sid, "conflict");
                    out["version"] = json!(snap.version);
                    let original = schema(&mut tx, old_sid).await?.0;
                    out["values"] = project(&s, &project(&original, &snap.sets, managed), managed);
                    if managed && sid == old_sid {
                        out["rules"] = serde_json::to_value(&s)?;
                        out["secrets"] = secrets(&s, &snap.sets);
                        if v["form"] == true && v.get("release_id").is_none() {
                            ensure!(
                                v["scope"] == json!(scope(&row))
                                    && v["deployment"] == self.deployment,
                                "forbidden"
                            );
                            require_admin(&mut tx, uid).await?;
                            authorize(&mut tx, uid, c, "publish").await?;
                            if let Some(request) = reveal {
                                let selected: SecretSelection =
                                    serde_json::from_value(request.clone()).context("invalid")?;
                                let value = selected.read(&s, &snap.sets)?;
                                let path = format!("{}.{}", selected.group, selected.key);
                                audit(
                                    &mut tx,
                                    Some(row.get("project_id")),
                                    Some(c),
                                    uid,
                                    "reveal",
                                    json!({"release_id":rid.to_string(), "path":path}),
                                )
                                .await?;
                                tx.commit().await?;
                                return Ok(json!({"value":value}));
                            }
                            out["form_values"] = form_values(&s, &snap.sets);
                        }
                    }
                    baseline_schema = Some(original);
                    active = snap.sets;
                }
                let mut order = field_order::load(&mut tx, c, &s).await?;
                if out.get("rules").is_none() {
                    order.retain(|path| match path.split_once('.') {
                        Some((group, name)) => out["values"][group].get(name).is_some(),
                        None => out["values"].get(path).is_some(),
                    });
                }
                out["field_order"] = json!(order);
                if let Some(next) = pending
                    && v.get("release_id").is_none()
                {
                    let proposed = self.snapshot(&mut tx, &row, next).await?;
                    let meta = sqlx::query(
                        "SELECT r.schema_id,r.reason,r.created_by,o.login,r.created_at::text AS created
                         FROM config_releases r JOIN operators o ON o.id=r.created_by
                         WHERE r.cluster_id=$1 AND r.id=$2",
                    )
                    .bind(c)
                    .bind(next)
                    .fetch_one(&mut *tx)
                    .await?;
                    let candidate_id = meta.get("schema_id");
                    let (rules, _) = schema(&mut tx, candidate_id).await?;
                    let target = protocol(&mut tx, candidate_id).await?.1;
                    let compatibility = match self.compatible(&mut tx, &row, &target).await {
                        Ok(()) => "compatible",
                        Err(err) => match err.to_string().as_str() {
                            "inventory_missing" => "inventory_missing",
                            "inventory_expired" => "inventory_expired",
                            "incompatible" => "incompatible",
                            _ => "unavailable",
                        },
                    };
                    let form = out.get("form_values").is_some() && candidate_id == sid;
                    let mut review = if form {
                        compare_form(&rules, &active, &proposed.sets)
                    } else {
                        compare_versions(
                            &rules,
                            (baseline_schema.as_ref().unwrap_or(&s), &active),
                            (&rules, &proposed.sets),
                            managed,
                        )
                    };
                    review["mine"] = json!(meta.get::<i64, _>("created_by") == uid);
                    review["version"] = json!(proposed.version);
                    review["author"] = json!(meta.get::<&str, _>("login"));
                    review["time"] = json!(meta.get::<&str, _>("created"));
                    review["reason"] = json!(meta.get::<&str, _>("reason"));
                    review["mode"] = json!(proposed.mode);
                    review["contract"] = json!(target);
                    review["compatibility"] = json!(compatibility);
                    // Keep the existing managed response for older consoles.
                    if managed && out.get("rules").is_some() {
                        let (_, mut paths) = difference(&rules, &active, &proposed.sets);
                        include_definitions(
                            &mut paths,
                            review["structure"].as_array().context("structure")?,
                        );
                        review["paths"] = json!(paths);
                        review["values"] = project(&rules, &proposed.sets, true);
                        review["secrets"] = secrets(&rules, &proposed.sets);
                    }
                    let plan = plans::summary(&mut tx, next).await?;
                    if !plan.is_null() {
                        out["plan"] = plan;
                    }
                    if form {
                        audit_form_diff(&mut tx, &row, uid, &review).await?;
                        tx.commit().await?;
                    }
                    out["proposed"] = review;
                }
            }
            _ => anyhow::bail!("invalid"),
        }
        if let Some(rows) = out.get_mut("items").and_then(V::as_array_mut) {
            let size = if action == "clients" { 100 } else { 50 };
            let more = rows.len() > size;
            rows.truncate(size);
            out["has_more"] = json!(more);
        }
        Ok(out)
    }
    pub async fn change(&self, uid: i64, v: &V, op: &str, ops: bool) -> Result<V> {
        let c = id(v, "cluster_id")?;
        let mut tx = self.db.begin().await?;
        let endpoints = if v.get("sync").is_some() {
            ensure!(
                !ops && matches!(op, "preview" | "publish")
                    && ["changes", "document", "structure", "rollback_of", "sets"]
                        .iter()
                        .all(|k| v.get(k).is_none()),
                "invalid"
            );
            Some(self.sync_endpoints(&mut tx, uid, c, v).await?)
        } else {
            None
        };
        let managed = !ops && v.get("managed") == Some(&V::Bool(true));
        let cap = match op {
            "cancel" if v["withdraw"] == true => "publish",
            "activate" if v["promote"] == true => "publish",
            "activate" | "cancel" => "activate",
            "preview" | "publish" if v.get("rollback_of").is_some() => "rollback",
            "preview" | "publish" if ops => "import",
            "preview" | "publish" => "publish",
            _ => anyhow::bail!("invalid"),
        };
        let row = authorize(&mut tx, uid, c, cap).await?;
        authorize(&mut tx, uid, c, "read").await?;
        if managed {
            authorize(&mut tx, uid, c, "import").await?;
        }
        let form = v["form"] == true;
        if form {
            ensure!(
                managed
                    && cap == "publish"
                    && v["changes"].is_object()
                    && v["scope"] == json!(scope(&row))
                    && v["deployment"] == self.deployment,
                "forbidden"
            );
            require_admin(&mut tx, uid).await?;
        }
        if cap == "rollback" {
            authorize(&mut tx, uid, c, "publish").await?;
        }
        let p: i64 = row.get("project_id");
        let sid: i64 = row.get("target_schema_id");
        let epoch: i64 = row.get("auth_epoch");
        let current: Option<i64> = row.get("current_release_id");
        let pending: Option<i64> = row.get("pending_release_id");
        let req = string(v, "request_id")?;
        ensure!((8..=128).contains(&req.len()), "request_id");
        let mut semantic = v.clone();
        semantic.as_object_mut().unwrap().remove("preview_token");
        let fingerprint = mac(&self.root, cap, &serde_json::to_vec(&semantic)?);
        if let Some(old) = sqlx::query(
            "SELECT mac,result
            FROM idempotency_records
            WHERE operator_id=$1 AND cluster_id=$2 AND operation=$3 AND request_id=$4",
        )
        .bind(uid)
        .bind(c)
        .bind(op)
        .bind(req)
        .fetch_optional(&mut *tx)
        .await?
        {
            ensure!(old.get::<String, _>("mac") == fingerprint, "conflict");
            return Ok(old.get("result"));
        }
        ensure!(
            v.get("expected_release_id") == Some(&json!(current.map(|n| n.to_string()))),
            "conflict"
        );
        // Replay the original request before comparing against the now-updated destination.
        let expanded;
        let v = if let Some(pair) = endpoints {
            expanded = self.sync_data(&mut tx, pair, v, true).await?;
            &expanded
        } else {
            v
        };
        let file = v.get("document");
        let structure = v.get("structure");
        let secret_revision = ops && structure.is_some();
        if secret_revision {
            ensure!(
                cap == "import"
                    && file.is_none()
                    && current.is_some()
                    && v["sets"].is_object()
                    && v.get("changes").is_none()
                    && v["scope"] == json!(scope(&row))
                    && v["deployment"] == self.deployment,
                "forbidden"
            );
            require_admin(&mut tx, uid).await?;
            authorize(&mut tx, uid, c, "publish").await?;
        } else if file.is_some() || structure.is_some() {
            ensure!(
                managed && cap == "publish" && file.is_some() && v.get("changes").is_none(),
                "forbidden"
            );
            if structure.is_some() {
                require_admin(&mut tx, uid).await?;
            }
        }
        let review = row.get::<bool, _>("require_review");
        let mut staged = false;
        let mut reverted = None;
        let (rid, event, paths) = if op == "activate" || op == "cancel" {
            let rid = id(v, "pending_id")?;
            ensure!(Some(rid) == pending, "conflict");
            let candidate = sqlx::query(
                "SELECT created_by,mode FROM config_releases WHERE id=$1 AND cluster_id=$2",
            )
            .bind(rid)
            .bind(c)
            .fetch_one(&mut *tx)
            .await?;
            let mine = candidate.get::<i64, _>("created_by") == uid;
            let plan = plans::summary(&mut tx, rid).await?;
            let state = plan["state"].as_str();
            if state.is_some() {
                ensure!(v["plan_state"] == plan["state"], "conflict");
                ensure!(
                    v["scope"] == json!(scope(&row)) && v["deployment"] == self.deployment,
                    "forbidden"
                );
                ensure!(
                    op == "cancel" || matches!(state, Some("review" | "canary")),
                    "conflict"
                );
            }
            if cap == "publish" {
                ensure!(
                    mine && ((op == "cancel" && (review || state.is_some()))
                        || (op == "activate" && !review && state == Some("canary"))),
                    "forbidden"
                );
            }
            if review && (state.is_none() || state == Some("review")) {
                ensure!(op != "activate" || !mine, "self_review");
                let comment = string(v, "comment").unwrap_or("").trim();
                ensure!(
                    (1..=240).contains(&comment.chars().count()),
                    "review_comment"
                );
                let decision = if op == "activate" {
                    "approved"
                } else if mine {
                    "withdrawn"
                } else {
                    "rejected"
                };
                sqlx::query("INSERT INTO release_reviews(release_id,reviewer,decision,comment) VALUES($1,$2,$3,$4)").bind(rid).bind(uid).bind(decision).bind(comment).execute(&mut *tx).await?;
            }
            if op == "activate" && state.is_some() {
                self.verify_plan(&mut tx, &row, rid).await?;
                if state == Some("review") {
                    let delivery = if let Some(at) = plan["at"].as_i64() {
                        Delivery::Schedule { at }
                    } else {
                        Delivery::Canary {
                            instances: serde_json::from_value(plan["instances"].clone())?,
                        }
                    };
                    self.validate_plan(&mut tx, &row, &delivery, Mode::Hot)
                        .await?;
                    plans::transition(
                        &mut tx,
                        rid,
                        if plan["at"].is_null() {
                            "canary"
                        } else {
                            "scheduled"
                        },
                    )
                    .await?;
                    staged = true;
                } else {
                    let live = self.instances(c).await?;
                    let version: String =
                        sqlx::query_scalar("SELECT version::text FROM config_releases WHERE id=$1")
                            .bind(rid)
                            .fetch_one(&mut *tx)
                            .await?;
                    ensure!(
                        plan["instances"]
                            .as_array()
                            .context("invalid")?
                            .iter()
                            .all(
                                |n| live.as_array().is_some_and(|items| items.iter().any(
                                    |i| i["instance"] == *n
                                        && i["status"] == "active"
                                        && i["applied"] == version
                                ))
                            ),
                        "canary_wait"
                    );
                }
            } else if op == "activate" {
                ensure!(
                    candidate.get::<&str, _>("mode") != "coordinated" || v["drained"] == true,
                    "drain required"
                );
                self.snapshot(&mut tx, &row, rid).await?;
                let candidate_id = sqlx::query_scalar(
                    "SELECT schema_id FROM config_releases WHERE cluster_id=$1 AND id=$2",
                )
                .bind(c)
                .bind(rid)
                .fetch_one(&mut *tx)
                .await?;
                let (_, target) = protocol(&mut tx, candidate_id).await?;
                self.compatible(&mut tx, &row, &target).await?;
            }
            if op == "cancel"
                && (state == Some("canary") || (state == Some("failed") && plan["at"].is_null()))
            {
                // An SDK that observed the pilot must never see a lower version.
                let base = current.context("conflict")?;
                let prior = self.snapshot(&mut tx, &row, base).await?;
                reverted = Some(
                    self.store(
                        &mut tx,
                        &row,
                        uid,
                        (sid, &prior.sets),
                        Mode::Hot,
                        &json!({"reason":"Canary cancelled","rollback_of":base.to_string()}),
                    )
                    .await?,
                );
            }
            if !staged && state.is_some() {
                plans::transition(
                    &mut tx,
                    rid,
                    if op == "cancel" {
                        "cancelled"
                    } else {
                        "activated"
                    },
                )
                .await?;
            }
            (
                rid,
                if staged {
                    "approved"
                } else if op == "activate" {
                    "activated"
                } else {
                    "cancelled"
                },
                vec![],
            )
        } else {
            ensure!(pending.is_none(), "conflict");
            let (previous, revision) = schema(&mut tx, sid).await?;
            let (root, contract) = protocol(&mut tx, sid).await?;
            if file.is_some() || secret_revision {
                ensure!(v["base_contract"] == json!(contract), "conflict");
                ensure!(
                    (1..=240).contains(&string(v, "reason")?.trim().chars().count()),
                    "invalid"
                );
            }
            let mut old = json!({});
            let mut migration = false;
            if let Some(id) = current {
                let snap = self.snapshot(&mut tx, &row, id).await?;
                migration = snap.contract != revision;
                old = snap.sets;
            }
            ensure!(!migration || cap == "import", "import required");
            let mut restore_id = None;
            let mut rollback = None;
            let rules = if let Some(change) = structure {
                Some(serde_json::from_value::<Schema>(change["rules"].clone())?)
            } else if cap == "rollback" {
                let target = id(v, "rollback_of")?;
                let target_schema: i64 = sqlx::query_scalar(
                    "SELECT schema_id FROM config_releases r JOIN release_events e ON e.release_id=r.id
                     WHERE r.cluster_id=$1 AND r.id=$2 AND e.action='activated'",
                ).bind(c).bind(target).fetch_one(&mut *tx).await?;
                let past = self.snapshot(&mut tx, &row, target).await?.sets;
                rollback = Some(if managed {
                    past
                } else {
                    visible(&schema(&mut tx, target_schema).await?.0, &past)
                });
                if managed && sid != target_schema {
                    require_admin(&mut tx, uid).await?;
                    ensure!(
                        root == protocol(&mut tx, target_schema).await?.0,
                        "incompatible"
                    );
                    restore_id = Some(target_schema);
                    Some(schema(&mut tx, target_schema).await?.0)
                } else {
                    None
                }
            } else {
                None
            };
            let s = rules.as_ref().unwrap_or(&previous);
            let mut definitions = vec![];
            let retained;
            let baseline = if let Some(new) = &rules {
                definitions = structure_changes(&previous, new);
                if secret_revision {
                    ensure!(!migration && contract.version == "2", "incompatible");
                    validate_secret_revision(&previous, new, &old, &v["sets"])?;
                    &old
                } else {
                    retained = restructure(&previous, new, &old)?;
                    &retained
                }
            } else {
                &old
            };
            let new = if let Some(values) = file {
                document(s, baseline, values, string(v, "strategy")?)?
            } else if cap == "import" {
                v["sets"].clone()
            } else if let Some(past) = rollback {
                if managed {
                    restore(s, baseline, &past)?
                } else {
                    candidate(s, &old, &visible(s, &past))?
                }
            } else {
                ensure!(!managed || current.is_some(), "import required");
                patch(s, &old, &v["changes"], managed)?
            };
            validate(s, &new)?;
            ensure!(new != old || migration || rules.is_some(), "unchanged");
            let (mut mode, mut paths) = difference(s, &old, &new);
            if rules.is_some() {
                // Removed fields still carry their original activation policy.
                mode = mode.max(difference(&previous, &old, &new).0);
                include_definitions(&mut paths, &definitions);
            }
            if migration || secret_revision || (current.is_none() && ops) {
                mode = Mode::Coordinated;
            }
            let delivery = if let Some(spec) = v.get("delivery") {
                ensure!(
                    cap == "publish"
                        && structure.is_none()
                        && current.is_some()
                        && v.get("changes").is_some(),
                    "plan_invalid"
                );
                ensure!(
                    spec["scope"] == json!(scope(&row)) && spec["deployment"] == self.deployment,
                    "forbidden"
                );
                let d: Delivery =
                    serde_json::from_value(spec["strategy"].clone()).context("plan_invalid")?;
                self.validate_plan(&mut tx, &row, &d, mode).await?;
                Some(d)
            } else {
                None
            };
            if current.is_none() || mode == Mode::Coordinated || review || delivery.is_some() {
                self.compatible(&mut tx, &row, &contract).await?;
            }
            let material =
                serde_json::to_vec(&(uid, c, epoch, sid, current, &contract, &new, &semantic))?;
            if op == "preview" {
                let exp = now() + 300;
                let tag = mac(&self.root, &format!("preview:{cap}:{exp}"), &material);
                let mut preview = json!({
                    "structure":definitions,"contract":contract,
                    "review":review,"preview_token":format!("{exp}.{tag}"),
                    "mode":mode,"paths":paths,
                    "before":if migration {json!({})} else {project(&previous,&old,managed)},
                    "after":project(s,&new,managed),
                    "secrets":if managed {secrets(s,&new)} else {json!({})}
                });
                if form {
                    preview["changes"] = compare_form(s, &old, &new)["changes"].take();
                    audit_form_diff(&mut tx, &row, uid, &preview).await?;
                    tx.commit().await?;
                }
                return Ok(preview);
            }
            let (exp, tag) = string(v, "preview_token")?
                .split_once('.')
                .context("preview")?;
            ensure!(
                exp.parse::<u64>()? >= now()
                    && mac(&self.root, &format!("preview:{cap}:{exp}"), &material) == tag,
                "conflict"
            );
            let sid = if let Some(target) = restore_id {
                target
            } else if structure.is_some() {
                let app = row.get("application_id");
                let new_id = if digest(serde_json::to_vec(s)?) == contract.digest {
                    root
                } else {
                    admin::register_schema(&mut tx, app, contract.version.parse()?, Some(root), s)
                        .await?
                        .0
                };
                admin::attach_sets(&mut tx, c, new_id).await?;
                new_id
            } else {
                sid
            };
            let rid = self.store(&mut tx, &row, uid, (sid, &new), mode, v).await?;
            if rules.is_some() {
                let mut order = field_order::load(&mut tx, c, &previous).await?;
                if let Some(hints) = v.pointer("/structure/added_paths").and_then(V::as_array) {
                    order.extend(hints.iter().filter_map(V::as_str).map(str::to_owned));
                }
                field_order::save(
                    &mut tx,
                    c,
                    &field_order(s, &order),
                    mode == Mode::Coordinated || review,
                )
                .await?;
            }
            if let Some(plan) = &delivery {
                let (at, targets, state) = match plan {
                    Delivery::Schedule { at } => (Some(*at), vec![], "scheduled"),
                    Delivery::Canary { instances } => (None, instances.clone(), "canary"),
                };
                sqlx::query(
                    "INSERT INTO release_plans(release_id,cluster_id,targets,run_at,state,managed)
                   VALUES ($1,$2,$3,to_timestamp($4::bigint),$5,$6)",
                )
                .bind(rid)
                .bind(c)
                .bind(targets)
                .bind(at)
                .bind(if review { "review" } else { state })
                .bind(managed)
                .execute(&mut *tx)
                .await?;
            }
            (
                rid,
                if mode == Mode::Coordinated || review || delivery.is_some() {
                    "prepared"
                } else {
                    "activated"
                },
                paths,
            )
        };
        let mut result = json!({"release_id":rid.to_string(),"event":event,"paths":paths});
        if let Some(sync) = v.get("sync") {
            result["source"] = sync["source"].clone();
            result["source_release"] = sync["release"].clone();
        }
        if v.get("delivery").is_some() || v.get("plan_state").is_some() {
            result["plan"] = plans::summary(&mut tx, rid).await?;
        }
        if !staged {
            sqlx::query(
                "INSERT INTO release_events(release_id,action,operator_id) VALUES($1,$2,$3)",
            )
            .bind(rid)
            .bind(event)
            .bind(uid)
            .execute(&mut *tx)
            .await?;
            if pending.is_some() {
                sqlx::query(
                    "UPDATE cluster_field_orders
                    SET paths=CASE WHEN $2 THEN pending_paths ELSE paths END, pending_paths=NULL
                    WHERE cluster_id=$1 AND pending_paths IS NOT NULL",
                )
                .bind(c)
                .bind(event == "activated")
                .execute(&mut *tx)
                .await?;
            }
            sqlx::query("UPDATE clusters
            SET target_schema_id=CASE WHEN $3='activated' THEN
                (SELECT schema_id FROM config_releases WHERE cluster_id=$1 AND id=$4) ELSE target_schema_id END,
            next_version=next_version+$2,current_release_id=CASE WHEN $3='activated' THEN $4 ELSE
            current_release_id END,pending_release_id=CASE WHEN $3='prepared' THEN $4 ELSE NULL END
            WHERE id=$1")
            .bind(c)
            .bind(if op=="publish"{1i64}else{0})
            .bind(event)
            .bind(rid)
            .execute(&mut *tx).await?;
        }
        if let Some(new_id) = reverted {
            sqlx::query("INSERT INTO release_events(release_id,action,operator_id) VALUES($1,'activated',$2)")
                .bind(new_id).bind(uid).execute(&mut *tx).await?;
            sqlx::query(
                "UPDATE clusters SET current_release_id=$2,next_version=next_version+1 WHERE id=$1",
            )
            .bind(c)
            .bind(new_id)
            .execute(&mut *tx)
            .await?;
            result["restored"] = json!(new_id.to_string());
        }
        audit(&mut tx, Some(p), Some(c), uid, op, result.clone()).await?;
        sqlx::query("INSERT INTO idempotency_records VALUES($1,$2,$3,$4,$5,$6)")
            .bind(uid)
            .bind(c)
            .bind(op)
            .bind(req)
            .bind(fingerprint)
            .bind(&result)
            .execute(&mut *tx)
            .await?;
        // Permissions may have expired during encryption or compatibility checks.
        authorize(&mut tx, uid, c, cap).await?;
        authorize(&mut tx, uid, c, "read").await?;
        if managed {
            authorize(&mut tx, uid, c, "import").await?;
        }
        if cap == "rollback" {
            authorize(&mut tx, uid, c, "publish").await?;
        }
        if let Some(sync) = v.get("sync") {
            authorize(&mut tx, uid, id(&sync["source"], "cluster")?, "read").await?;
        }
        tx.commit().await?;
        if event == "activated" || reverted.is_some() || result["plan"]["state"] == "canary" {
            self.notify(c).await;
        }
        Ok(result)
    }
}
