use super::*;
use std::collections::BTreeMap;

type Builds = BTreeMap<String, Vec<Contract>>;

pub(super) async fn replace(tx: &mut Tx<'_>, project: i64, actor: i64, v: &V) -> Result<i64> {
    let cluster = id(v, "cluster_id")?;
    sqlx::query("SELECT id FROM clusters WHERE id=$1 AND project_id=$2 FOR UPDATE")
        .bind(cluster)
        .bind(project)
        .fetch_one(&mut **tx)
        .await?;
    let builds: Builds = serde_json::from_value(v["builds"].clone())?;
    let hours = v["hours"].as_i64().context("hours")?;
    ensure!(
        (1..=720).contains(&hours) && !builds.is_empty() && builds.len() <= 1000,
        "invalid"
    );
    for (build, contracts) in &builds {
        ensure!(
            !build.is_empty()
                && build.len() <= 100
                && !contracts.is_empty()
                && contracts.len() <= 32,
            "invalid"
        );
        for contract in contracts {
            ensure!(
                contract.version.parse::<u64>()? > 0 && hex::decode(&contract.digest)?.len() == 32,
                "invalid"
            );
        }
    }
    sqlx::query("INSERT INTO deployment_inventory VALUES($1,$2,now()+$3::bigint*interval '1 hour',$4)
        ON CONFLICT(cluster_id) DO UPDATE SET builds=excluded.builds,expires_at=excluded.expires_at,updated_by=excluded.updated_by")
            .bind(cluster)
            .bind(&v["builds"])
            .bind(hours)
            .bind(actor)
            .execute(&mut **tx).await?;
    Ok(cluster)
}

impl Service {
    pub(super) async fn compatible(
        &self,
        tx: &mut Tx<'_>,
        row: &PgRow,
        target: &Contract,
    ) -> Result<()> {
        let cluster: i64 = row.get("id");
        let current: Option<i64> = row.get("current_release_id");
        let changing = if let Some(id) = current {
            sqlx::query_scalar::<_, bool>(
                "SELECT s.version<>$3 OR s.digest<>$4 FROM config_releases r
                 JOIN config_schemas d ON d.id=r.schema_id
                 JOIN config_schemas s ON s.id=coalesce(d.protocol_schema_id,d.id) WHERE r.cluster_id=$1 AND r.id=$2",
            )
            .bind(cluster)
            .bind(id)
            .bind(target.version.parse::<i64>()?)
            .bind(&target.digest)
            .fetch_one(&mut **tx)
            .await?
        } else {
            false
        };
        let record = sqlx::query(
            "SELECT builds, expires_at>clock_timestamp() AS valid
            FROM deployment_inventory
            WHERE cluster_id=$1",
        )
        .bind(cluster)
        .fetch_optional(&mut **tx)
        .await?;
        let Some(info) = record else {
            ensure!(
                !changing && !row.get::<bool, _>("production"),
                "inventory_missing"
            );
            return Ok(());
        };
        let inventory: Builds = serde_json::from_value(info.get("builds"))?;
        ensure!(info.get::<bool, _>("valid"), "inventory_expired");
        ensure!(
            inventory
                .values()
                .all(|supported| supported.contains(target)),
            "incompatible"
        );
        if changing {
            let instances = self.instances(cluster).await?;
            for instance in instances.as_array().context("incompatible")? {
                if instance["status"] == "offline" {
                    continue;
                }
                ensure!(
                    instance["status"] != "identity_conflict"
                        && inventory.contains_key(string(instance, "build")?)
                        && instance["supported"]
                            .as_array()
                            .is_some_and(|a| a.contains(&json!(target))),
                    "incompatible"
                );
            }
        }
        Ok(())
    }
}
