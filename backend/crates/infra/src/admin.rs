use super::*;

pub(super) async fn require_admin(tx: &mut Tx<'_>, actor: i64) -> Result<()> {
    sqlx::query("SELECT 1 FROM operators WHERE id=$1 AND enabled AND admin FOR SHARE")
        .bind(actor)
        .fetch_optional(&mut **tx)
        .await?
        .context("forbidden")?;
    Ok(())
}

async fn grant(
    tx: &mut Tx<'_>,
    p: i64,
    c: i64,
    uid: i64,
    caps: &[String],
    hours: Option<i64>,
) -> Result<()> {
    validate_grant(caps)?;
    ensure!(hours.is_none_or(|h| (1..=720).contains(&h)), "invalid");
    let mid: i64 = sqlx::query_scalar(
        "INSERT INTO project_members(project_id,operator_id) VALUES($1,$2) ON
            CONFLICT(project_id,operator_id) DO UPDATE
            SET enabled=true
            RETURNING id",
    )
    .bind(p)
    .bind(uid)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query(
        "UPDATE project_grants
            SET revoked_at=now()
            WHERE member_id=$1 AND cluster_id=$2 AND revoked_at IS NULL",
    )
    .bind(mid)
    .bind(c)
    .execute(&mut **tx)
    .await?;
    for cap in caps {
        sqlx::query(
            "INSERT INTO project_grants(project_id,cluster_id,member_id,capability,expires_at)
            VALUES($1,$2,$3,$4,now()+$5::bigint*interval '1 hour')",
        )
        .bind(p)
        .bind(c)
        .bind(mid)
        .bind(cap)
        .bind(hours)
        .execute(&mut **tx)
        .await?;
    }
    sqlx::query("UPDATE projects SET auth_epoch=auth_epoch+1 WHERE id=$1")
        .bind(p)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
impl Service {
    pub(super) async fn rotate_key(&self, tx: &mut Tx<'_>, p: i64) -> Result<()> {
        sqlx::query("UPDATE project_keys SET active=false WHERE project_id=$1")
            .bind(p)
            .execute(&mut **tx)
            .await?;
        let version: i64 = sqlx::query_scalar(
            "SELECT coalesce(max(version),0)+1 FROM project_keys WHERE project_id=$1",
        )
        .bind(p)
        .fetch_one(&mut **tx)
        .await?;
        let wrapped = seal(
            &self.root,
            &format!("{}:{p}:{version}", self.deployment),
            &random(),
        )?;
        sqlx::query("INSERT INTO project_keys(project_id,version,wrapped_key) VALUES($1,$2,$3)")
            .bind(p)
            .bind(version)
            .bind(wrapped)
            .execute(&mut **tx)
            .await?;
        Ok(())
    }
    pub async fn create_member(&self, actor: i64, login: &str, raw: Password) -> Result<V> {
        ensure!(code(login), "invalid");
        let mut tx = self.db.begin().await?;
        require_admin(&mut tx, actor).await?;
        let hash = accounts::new_password(raw).await?;
        let uid: i64 = sqlx::query_scalar(
            "INSERT INTO operators(login,password_hash,admin) VALUES($1,$2,false)
             ON CONFLICT(login) DO NOTHING RETURNING id",
        )
        .bind(login)
        .bind(hash)
        .fetch_optional(&mut *tx)
        .await?
        .context("conflict")?;
        let result = json!({"id":uid.to_string(),"login":login});
        audit(&mut tx, None, None, actor, "create-member", result.clone()).await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn directory(&self, uid: i64) -> Result<V> {
        sqlx::query_scalar(include_str!("../sql/directory.sql"))
            .bind(uid)
            .fetch_optional(&self.db)
            .await?
            .context("forbidden")
    }
    pub async fn provision(&self, actor: i64, v: &V) -> Result<V> {
        let op = string(v, "op")?;
        let mut tx = self.db.begin().await?;
        let delegated = matches!(op, "grant" | "create")
            && v.get("project_id").is_some()
            && v["new_project"] != true;
        if delegated {
            resources::manager(&mut tx, actor, id(v, "project_id")?).await?;
        } else {
            require_admin(&mut tx, actor).await?;
        }
        let revoking = op == "grant" && v["capabilities"].as_array().is_some_and(Vec::is_empty);
        let uid: i64 = sqlx::query_scalar(
            "SELECT id FROM operators WHERE login=$1 AND (enabled OR $2) FOR SHARE",
        )
        .bind(string(v, "login")?)
        .bind(revoking)
        .fetch_optional(&mut *tx)
        .await?
        .context("invalid")?;
        let pc = string(v, "project")?;
        let mut p: Option<i64> =
            sqlx::query_scalar("SELECT id FROM projects WHERE code=$1 FOR UPDATE")
                .bind(pc)
                .fetch_optional(&mut *tx)
                .await?;
        if v["new_project"] == true {
            ensure!(p.is_none(), "conflict");
        }
        if p.is_none() && op == "create" {
            let pid = sqlx::query_scalar("INSERT INTO projects(code) VALUES($1) RETURNING id")
                .bind(pc)
                .fetch_one(&mut *tx)
                .await?;
            self.rotate_key(&mut tx, pid).await?;
            p = Some(pid)
        }
        let p = p.context("project")?;
        if v.get("project_id").is_some() {
            ensure!(id(v, "project_id")? == p, "conflict");
        }
        if v.get("expected_epoch").is_some() {
            let epoch: i64 = sqlx::query_scalar("SELECT auth_epoch FROM projects WHERE id=$1")
                .bind(p)
                .fetch_one(&mut *tx)
                .await?;
            ensure!(id(v, "expected_epoch")? == epoch, "conflict");
        }
        let archived: bool = sqlx::query_scalar("SELECT archived FROM projects WHERE id=$1")
            .bind(p)
            .fetch_one(&mut *tx)
            .await?;
        ensure!(!archived || revoking, "resource_in_use");
        let mut out = json!({});
        let mut cid = None;
        match op {
            "inventory" => cid = Some(inventory::replace(&mut tx, p, actor, v).await?),
            "rotate-key" => self.rotate_key(&mut tx, p).await?,
            "freeze" | "unfreeze" => {
                sqlx::query("UPDATE projects SET enabled=$2,auth_epoch=auth_epoch+1 WHERE id=$1")
                    .bind(p)
                    .bind(op == "unfreeze")
                    .execute(&mut *tx)
                    .await?;
            }
            "create" | "schema" => {
                let prod = v["production"].as_bool().context("protection")?;
                let e: i64 = sqlx::query_scalar(
                    "INSERT INTO environments(project_id,code,production) VALUES($1,$2,$3) ON
            CONFLICT(project_id,code) DO UPDATE
            SET code=excluded.code
            WHERE environments.production=excluded.production
            RETURNING id",
                )
                .bind(p)
                .bind(string(v, "environment")?)
                .bind(prod)
                .fetch_one(&mut *tx)
                .await?;
                let a: i64 = sqlx::query_scalar("INSERT INTO applications(project_id,code) VALUES($1,$2) ON CONFLICT(project_id,code) DO
            UPDATE
            SET code=excluded.code
            RETURNING id")
            .bind(p)
            .bind(string(v,"application")?)
            .fetch_one(&mut *tx).await?;
                let (sid, version, hash) = if op == "create" && v.get("template_cluster").is_some()
                {
                    // Share the immutable field definitions only. No values or credentials.
                    sqlx::query_as::<_, (i64, i64, String)>(
                        "SELECT s.id,s.version,s.digest FROM clusters c
                         JOIN config_schemas s ON s.id=c.target_schema_id
                         WHERE c.id=$1 AND c.project_id=$2 AND c.application_id=$3 AND c.enabled",
                    )
                    .bind(id(v, "template_cluster")?)
                    .bind(p)
                    .bind(a)
                    .fetch_optional(&mut *tx)
                    .await?
                    .context("invalid")?
                } else {
                    let rules: Schema = serde_json::from_value(v["schema"].clone())?;
                    let version = if op == "create" && v.get("version").is_none() {
                        1
                    } else {
                        id(v, "version")?
                    };
                    let (sid, hash) = register_schema(&mut tx, a, version, None, &rules).await?;
                    (sid, version, hash)
                };
                let c: i64 = if op == "create" {
                    sqlx::query_scalar("INSERT INTO clusters(project_id,environment_id,application_id,code,target_schema_id)
            VALUES($1,$2,$3,$4,$5)
            RETURNING id")
            .bind(p)
            .bind(e)
            .bind(a)
            .bind(string(v,"cluster")?)
            .bind(sid)
            .fetch_one(&mut *tx).await?
                } else {
                    sqlx::query_scalar(
                        "UPDATE clusters
            SET target_schema_id=$5
            WHERE project_id=$1 AND environment_id=$2 AND application_id=$3 AND code=$4 AND
            pending_release_id IS NULL
            RETURNING id",
                    )
                    .bind(p)
                    .bind(e)
                    .bind(a)
                    .bind(string(v, "cluster")?)
                    .bind(sid)
                    .fetch_one(&mut *tx)
                    .await?
                };
                attach_sets(&mut tx, c, sid).await?;
                let rules = schema(&mut tx, sid).await?.0;
                let source = if op == "create" && v.get("template_cluster").is_some() {
                    id(v, "template_cluster")?
                } else {
                    c
                };
                let mut order = field_order::stored(&mut tx, source).await?;
                if let Some(hints) = v["field_order"].as_array() {
                    order.extend(hints.iter().filter_map(V::as_str).map(str::to_owned));
                }
                field_order::save(&mut tx, c, &field_order(&rules, &order), false).await?;
                if op == "create" {
                    let capabilities = if prod {
                        vec!["read", "audit"]
                    } else {
                        vec![
                            "read", "publish", "rollback", "activate", "audit", "issue", "import",
                        ]
                    };
                    let caps: Vec<_> = capabilities.into_iter().map(String::from).collect();
                    grant(&mut tx, p, c, uid, &caps, None).await?;
                }
                cid = Some(c);
                out = json!({"scope":scope(&sqlx::query(concat!(include_str!("cluster.sql"), " AND p.enabled AND c.enabled AND e.enabled AND a.enabled"))
            .bind(c)
            .fetch_one(&mut *tx).await?),"contract":{"version":version.to_string(),"digest":hash}});
            }
            "grant" => {
                ensure!(v.get("hours").is_none_or(V::is_i64), "invalid");
                let c = id(v, "cluster_id")?;
                sqlx::query("SELECT id FROM clusters WHERE project_id=$1 AND id=$2 FOR UPDATE")
                    .bind(p)
                    .bind(c)
                    .fetch_optional(&mut *tx)
                    .await?
                    .context("invalid")?;
                let caps: Vec<String> = serde_json::from_value(v["capabilities"].clone())?;
                grant(&mut tx, p, c, uid, &caps, v["hours"].as_i64()).await?;
                cid = Some(c)
            }
            _ => anyhow::bail!("unknown command"),
        }
        audit(
            &mut tx,
            Some(p),
            cid,
            actor,
            op,
            json!({"target":uid.to_string(),"hours":v.get("hours"),"capabilities":v.get("capabilities")}),
        )
        .await?;
        tx.commit().await?;
        Ok(out)
    }
    // Only the trusted CLI can generate and return a server-side secret.
    pub async fn credential(&self, uid: i64, v: &V) -> Result<V> {
        self.update_credential(uid, v, None).await
    }

    pub async fn register_client(&self, uid: i64, v: &V) -> Result<V> {
        ensure!(
            matches!(v["op"].as_str(), Some("issue" | "rotate")),
            "invalid"
        );
        ensure!(
            v["hours"].as_i64().is_some_and(|h| (1..=720).contains(&h)),
            "invalid"
        );
        let hash = string(v, "digest")?;
        ensure!(valid_digest(hash), "invalid");
        self.update_credential(uid, v, Some(hash)).await
    }

    async fn update_credential(
        &self,
        uid: i64,
        v: &V,
        registered_digest: Option<&str>,
    ) -> Result<V> {
        let registration = registered_digest.is_some();
        let c = if registration {
            id(&v["scope"], "cluster")?
        } else {
            id(v, "cluster_id")?
        };
        let mut tx = self.db.begin().await?;
        let row = authorize(&mut tx, uid, c, "issue").await?;
        if registration {
            ensure!(
                v["deployment"] == self.deployment && v["scope"] == json!(scope(&row)),
                "forbidden"
            );
            authorize(&mut tx, uid, c, "read").await?;
        }
        let p: i64 = row.get("project_id");
        let instance = string(v, "instance")?;
        let mut out = json!({});
        let op = string(v, "op")?;
        ensure!(code(instance), "invalid");
        match op {
            "issue" | "rotate" => {
                let client: i64 = sqlx::query_scalar(
                    "INSERT INTO clients(cluster_id,instance_id) VALUES($1,$2) ON
            CONFLICT(cluster_id,instance_id) DO UPDATE
            SET enabled=true
            RETURNING id",
                )
                .bind(c)
                .bind(instance)
                .fetch_one(&mut *tx)
                .await?;
                let active: Vec<String> = sqlx::query_scalar(
                    "SELECT public_id
            FROM client_credentials
            WHERE client_id=$1 AND revoked_at IS NULL AND expires_at>now()",
                )
                .bind(client)
                .fetch_all(&mut *tx)
                .await?;
                ensure!(
                    (op == "issue" && active.is_empty()) || (op == "rotate" && active.len() == 1),
                    "conflict"
                );
                if op == "rotate" {
                    let pending: bool = sqlx::query_scalar(
                        "SELECT EXISTS(SELECT FROM client_rotations WHERE (old_key=$1 OR new_key=$1)
                         AND requested_at>now()-interval '10 minutes')")
                        .bind(&active[0]).fetch_one(&mut *tx).await?;
                    ensure!(!pending, "conflict");
                }
                if registration && op == "rotate" {
                    ensure!(string(v, "public_id")? == active[0], "conflict");
                }
                let (hash, secret) = match registered_digest {
                    Some(hash) => (hash.to_owned(), None),
                    None => {
                        let secret = token();
                        (digest(&secret), Some(secret))
                    }
                };
                let public = token()[..16].to_owned();
                let inserted = sqlx::query(
                    "INSERT INTO client_credentials(public_id,client_id,digest,expires_at)
            VALUES($1,$2,$3,now()+$4*interval '1 hour') ON CONFLICT DO NOTHING",
                )
                .bind(&public)
                .bind(client)
                .bind(hash)
                .bind(v["hours"].as_f64().unwrap_or(24.).clamp(0.1, 720.))
                .execute(&mut *tx)
                .await?;
                ensure!(inserted.rows_affected() == 1, "conflict");
                out = if let Some(secret) = secret {
                    json!({"production":row.get::<bool,_>("production"),"credential":secret,"public_id":public,"scope":scope(&row),"deployment":self.deployment,"instance":instance,"contract":protocol(&mut tx,row.get("target_schema_id")).await?.1})
                } else {
                    json!({"public_id":public})
                };
            }
            "revoke" => {
                let key = string(v, "public_id")?;
                // Explicit revocation cancels an outstanding handoff. Never leave a
                // staged successor usable if the old identity was revoked in incident response.
                let pending = sqlx::query(
                    "DELETE FROM client_rotations WHERE old_key=$1 OR new_key=$1
                    RETURNING new_key,staged",
                )
                .bind(key)
                .fetch_optional(&mut *tx)
                .await?;
                if let Some(r) = pending
                    && r.get::<bool, _>("staged")
                    && r.get::<&str, _>("new_key") != key
                {
                    sqlx::query("UPDATE client_credentials SET revoked_at=now() WHERE public_id=$1 AND revoked_at IS NULL")
                        .bind(r.get::<&str,_>("new_key")).execute(&mut *tx).await?;
                }
                let res = sqlx::query(
                    "UPDATE client_credentials k
            SET revoked_at=now()
            FROM clients l
            WHERE k.client_id=l.id AND l.cluster_id=$1 AND l.instance_id=$2 AND k.public_id=$3 AND
            k.revoked_at IS NULL",
                )
                .bind(c)
                .bind(instance)
                .bind(string(v, "public_id")?)
                .execute(&mut *tx)
                .await?;
                ensure!(res.rows_affected() == 1, "unknown credential")
            }
            _ => anyhow::bail!("credential"),
        }
        audit(
            &mut tx,
            Some(p),
            Some(c),
            uid,
            op,
            json!({"instance":instance,"key":out.get("public_id").or(v.get("public_id"))}),
        )
        .await?;
        tx.commit().await?;
        Ok(out)
    }
}

pub(super) async fn register_schema(
    tx: &mut Tx<'_>,
    a: i64,
    version: i64,
    protocol_id: Option<i64>,
    rules: &Schema,
) -> Result<(i64, String)> {
    validate_schema(rules)?;
    let hash = digest(serde_json::to_vec(rules)?);

    let sid = sqlx::query_scalar::<_, i64>(
        "INSERT INTO config_schemas(application_id,version,digest,protocol_schema_id) VALUES($1,$2,$3,$4) ON CONFLICT DO
            NOTHING
            RETURNING id",
    )
    .bind(a)
    .bind(version)
    .bind(&hash)
    .bind(protocol_id)
    .fetch_optional(&mut **tx)
    .await?;
    let sid = if let Some(sid) = sid {
        for (k, d) in rules {
            sqlx::query(
                "INSERT INTO config_set_definitions(application_id,code) VALUES($1,$2)
                      ON CONFLICT DO NOTHING",
            )
            .bind(a)
            .bind(k)
            .execute(&mut **tx)
            .await?;
            let did: i64 = sqlx::query_scalar(
                "SELECT id FROM config_set_definitions WHERE application_id=$1 AND code=$2",
            )
            .bind(a)
            .bind(k)
            .fetch_one(&mut **tx)
            .await?;
            for (name, field) in &d.fields {
                if field.editable || field.access == Some(Access::Managed) {
                    let restricted: bool = sqlx::query_scalar(
                        "SELECT EXISTS(SELECT
            FROM config_schema_sets
            WHERE definition_id=$1 AND (rules->'fields'->$2::text->>'editable')='false'
            AND ($3 OR (rules->'fields'->$2::text->>'access') IS DISTINCT FROM 'managed'))",
                    )
                    .bind(did)
                    .bind(name)
                    .bind(field.editable)
                    .fetch_one(&mut **tx)
                    .await?;
                    ensure!(!restricted, "protected field");
                }
            }
            sqlx::query(
                "INSERT INTO config_schema_sets(application_id,schema_id,definition_id,rules)
            VALUES($1,$2,$3,$4)",
            )
            .bind(a)
            .bind(sid)
            .bind(did)
            .bind(serde_json::to_value(d)?)
            .execute(&mut **tx)
            .await?;
        }
        sid
    } else {
        sqlx::query_scalar(
            "SELECT id
            FROM config_schemas
            WHERE application_id=$1 AND version=$2 AND digest=$3 AND protocol_schema_id IS NOT DISTINCT FROM $4",
        )
        .bind(a)
        .bind(version)
        .bind(&hash)
        .bind(protocol_id)
        .fetch_optional(&mut **tx)
        .await?
        .context("conflict")?
    };

    Ok((sid, hash))
}

pub(super) async fn attach_sets(tx: &mut Tx<'_>, c: i64, sid: i64) -> Result<()> {
    sqlx::query(
        "INSERT INTO config_sets SELECT $1,application_id,definition_id
            FROM config_schema_sets
            WHERE schema_id=$2 ON CONFLICT DO NOTHING",
    )
    .bind(c)
    .bind(sid)
    .execute(&mut **tx)
    .await?;

    Ok(())
}
