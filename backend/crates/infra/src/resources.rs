use super::*;

pub(super) async fn manager(tx: &mut Tx<'_>, actor: i64, project: i64) -> Result<bool> {
    sqlx::query_scalar("SELECT o.admin FROM projects p JOIN operators o ON o.id=$1
        WHERE p.id=$2 AND o.enabled AND (o.admin OR (p.owner_id=o.id AND p.enabled)) FOR UPDATE OF p")
        .bind(actor).bind(project).fetch_optional(&mut **tx).await?.context("forbidden")
}

impl Service {
    pub async fn resource(&self, actor: i64, v: &V) -> Result<V> {
        ensure!(v["deployment"] == self.deployment, "forbidden");
        let p = id(v, "project_id")?;
        let op = string(v, "op")?;
        let mut tx = self.db.begin().await?;
        let platform = manager(&mut tx, actor, p).await?;
        let epoch = id(v, "expected_epoch")?;
        let updated = sqlx::query(
            "UPDATE projects SET auth_epoch=auth_epoch+1 WHERE id=$1 AND auth_epoch=$2",
        )
        .bind(p)
        .bind(epoch)
        .execute(&mut *tx)
        .await?;
        ensure!(updated.rows_affected() == 1, "conflict");
        let kind = string(v, "kind")?;
        let (table, fk) = match kind {
            "project" => ("projects", "project_id"),
            "environment" => ("environments", "environment_id"),
            "application" => ("applications", "application_id"),
            "cluster" => ("clusters", "id"),
            _ => anyhow::bail!("invalid"),
        };
        let creating = op == "create";
        let key = if creating {
            let code = string(v, "code")?;
            ensure!(meridian_domain::code(code), "invalid");
            match kind {
                "environment" => sqlx::query_scalar(
                    "INSERT INTO environments(project_id,code,production) VALUES($1,$2,$3) RETURNING id",
                )
                .bind(p)
                .bind(code)
                .bind(v["production"].as_bool().context("invalid")?)
                .fetch_one(&mut *tx)
                .await?,
                "application" => sqlx::query_scalar(
                    "INSERT INTO applications(project_id,code) VALUES($1,$2) RETURNING id",
                )
                .bind(p)
                .bind(code)
                .fetch_one(&mut *tx)
                .await?,
                _ => anyhow::bail!("invalid"),
            }
        } else {
            id(v, "id")?
        };
        let predicate = if kind == "project" {
            "id=$1 AND id=$2"
        } else {
            "id=$1 AND project_id=$2"
        };
        let target = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT * FROM {table} WHERE {predicate} FOR UPDATE"
        )))
        .bind(key)
        .bind(p)
        .fetch_optional(&mut *tx)
        .await?
        .context("forbidden")?;
        let cluster = (kind == "cluster").then_some(key);
        if cluster.is_some() {
            ensure!(v["scope"] == json!(scope(&target)), "forbidden");
        }
        let mut details = json!({"kind":kind,"id":key.to_string(),"operation":op});
        match op {
            "create" | "edit" => {
                let name = v["display_name"].as_str().context("invalid")?.trim();
                let description = v["description"].as_str().context("invalid")?.trim();
                ensure!(
                    name.chars().count() <= 80 && description.chars().count() <= 500,
                    "invalid"
                );
                sqlx::query(sqlx::AssertSqlSafe(format!(
                    "UPDATE {table} SET display_name=$2,description=$3 WHERE id=$1"
                )))
                .bind(key)
                .bind(name)
                .bind(description)
                .execute(&mut *tx)
                .await?;
            }
            "owner" => {
                ensure!(platform && kind == "project", "forbidden");
                let owner = match v.get("owner") {
                    Some(V::Null) => None,
                    _ => Some(id(v, "owner")?),
                };
                let r = sqlx::query(
                    "UPDATE projects SET owner_id=$2::bigint WHERE id=$1 AND
                     ($2 IS NULL OR EXISTS(SELECT FROM operators WHERE enabled AND id=$2))",
                )
                .bind(p)
                .bind(owner)
                .execute(&mut *tx)
                .await?;
                ensure!(r.rows_affected() == 1, "invalid");
                details["owner"] = v["owner"].clone();
            }
            "review" => {
                ensure!(
                    kind == "cluster"
                        && target.get::<Option<i64>, _>("pending_release_id").is_none(),
                    "conflict"
                );
                let review = v["required"].as_bool().context("invalid")?;
                sqlx::query("UPDATE clusters SET require_review=$2 WHERE id=$1")
                    .bind(key)
                    .bind(review)
                    .execute(&mut *tx)
                    .await?;
                details["required"] = json!(review);
            }
            "archive" | "restore" | "enable" | "disable" => {
                let archive = matches!(op, "archive" | "restore");
                let enable = matches!(op, "enable" | "restore");
                ensure!(kind != "project" || (archive && platform), "forbidden");
                ensure!(!archive || matches!(kind, "cluster" | "project"), "invalid");
                let archived = target.try_get::<bool, _>("archived").unwrap_or(false);
                ensure!(
                    archived == (op == "restore")
                        && (target.get::<bool, _>("enabled") != enable || op == "archive"),
                    "conflict"
                );
                if !enable {
                    let deps=sqlx::query(sqlx::AssertSqlSafe(format!("SELECT count(*) FILTER (WHERE c.pending_release_id IS NOT NULL) pending,
              (SELECT count(*) FROM clients l JOIN client_credentials k ON k.client_id=l.id JOIN clusters x ON l.cluster_id=x.id
               WHERE x.project_id=$1 AND x.{fk}=$2 AND l.enabled AND k.revoked_at IS NULL AND k.expires_at>now()) credentials
              FROM clusters c WHERE c.project_id=$1 AND c.{fk}=$2")))
              .bind(p).bind(key).fetch_one(&mut *tx).await?;
                    ensure!(
                        deps.get::<i64, _>("pending") == 0
                            && (!archive || deps.get::<i64, _>("credentials") == 0),
                        "resource_in_use"
                    );
                    ensure!(v["confirm_impact"] == true, "invalid");
                }
                let extra = if archive { ",archived=NOT $2" } else { "" };
                sqlx::query(sqlx::AssertSqlSafe(format!(
                    "UPDATE {table} SET enabled=$2{extra} WHERE id=$1"
                )))
                .bind(key)
                .bind(enable)
                .execute(&mut *tx)
                .await?;
            }
            _ => anyhow::bail!("invalid"),
        }
        audit(&mut tx, Some(p), cluster, actor, "resource", details).await?;
        tx.commit().await?;
        Ok(json!({"id":key.to_string()}))
    }

    pub async fn access_template(&self, actor: i64, v: &V) -> Result<V> {
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, actor).await?;
        ensure!(v["deployment"] == self.deployment, "forbidden");
        let op = string(v, "op")?;
        let key = if op == "delete" {
            sqlx::query_scalar::<_, i64>(
                "DELETE FROM access_templates WHERE id=$1 AND revision=$2 RETURNING id",
            )
            .bind(id(v, "id")?)
            .bind(id(v, "revision")?)
            .fetch_optional(&mut *tx)
            .await?
            .context("conflict")?
        } else {
            let caps: Vec<String> = serde_json::from_value(v["capabilities"].clone())?;
            validate_grant(&caps)?;
            let name = string(v, "name")?.trim();
            ensure!(
                !caps.is_empty() && (1..=48).contains(&name.chars().count()),
                "invalid"
            );
            match op {
                "create" => sqlx::query_scalar(
                    "INSERT INTO access_templates(name,capabilities) VALUES($1,$2) RETURNING id",
                )
                .bind(name)
                .bind(caps)
                .fetch_one(&mut *tx)
                .await?,
                "edit" => sqlx::query_scalar(
                    "UPDATE access_templates SET name=$1,capabilities=$2,revision=revision+1
                     WHERE id=$3 AND revision=$4 RETURNING id",
                )
                .bind(name)
                .bind(caps)
                .bind(id(v, "id")?)
                .bind(id(v, "revision")?)
                .fetch_optional(&mut *tx)
                .await?
                .context("conflict")?,
                _ => anyhow::bail!("invalid"),
            }
        };
        audit(
            &mut tx,
            None,
            None,
            actor,
            "role-template",
            json!({"operation":op,"id":key.to_string()}),
        )
        .await?;
        tx.commit().await?;
        Ok(json!({"id":key.to_string()}))
    }
}
