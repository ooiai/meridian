use super::*;
use delivery::Channel;
use meridian_domain::notifications::{DeliveryState, Rule, event_title};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Default, Serialize, Deserialize)]
struct Settings {
    channels: Vec<Channel>,
    rules: Vec<Rule>,
}

type States = BTreeMap<String, DeliveryState>;

impl Settings {
    fn change(&mut self, op: &str, v: &V, states: &mut States) -> Result<String> {
        let input = &v["item"];
        let mut key = input["id"].as_str().context("invalid")?.to_owned();
        let new = key.is_empty();
        if new {
            key = token();
        }
        let channel = self.channels.iter().position(|x| x.id == key);
        let rule = self.rules.iter().position(|x| x.id == key);
        match op {
            "save-channel" => {
                let mut item: Channel = serde_json::from_value(input.clone())?;
                item.id = key.clone();
                ensure!(
                    self.channels
                        .iter()
                        .all(|x| x.id == key || x.name != item.name),
                    "duplicate_name"
                );
                item.validate(channel.map(|i| &self.channels[i]))?;
                if !item.enabled
                    && channel.is_some_and(|i| self.channels[i].enabled)
                    && self
                        .rules
                        .iter()
                        .any(|r| r.enabled && r.channels.contains(&key))
                {
                    ensure!(v["confirm_impact"] == true, "channel_in_use");
                }
                if new {
                    ensure!(self.channels.len() < 16, "channel_limit");
                    self.channels.push(item);
                } else {
                    self.channels[channel.context("conflict")?] = item;
                }
            }
            "delete-channel" => {
                ensure!(
                    !self.rules.iter().any(|r| r.channels.contains(&key)),
                    "conflict"
                );
                self.channels.remove(channel.context("conflict")?);
            }
            "save-rule" => {
                let mut item: Rule = serde_json::from_value(input.clone())?;
                item.id = key.clone();
                item.validate(
                    &self
                        .channels
                        .iter()
                        .map(|x| x.id.as_str())
                        .collect::<Vec<_>>(),
                )?;
                ensure!(
                    !item.enabled
                        || self
                            .channels
                            .iter()
                            .any(|c| c.enabled && item.channels.contains(&c.id)),
                    "no_active_channel"
                );
                ensure!(
                    self.rules
                        .iter()
                        .all(|x| x.id == key || x.name != item.name),
                    "duplicate_name"
                );
                if new {
                    ensure!(self.rules.len() < 32, "rule_limit");
                    self.rules.push(item);
                } else {
                    self.rules[rule.context("conflict")?] = item;
                }
            }
            "delete-rule" => {
                self.rules.remove(rule.context("conflict")?);
            }
            _ => anyhow::bail!("invalid"),
        }
        states.retain(|pair, _| !pair.split('/').any(|id| id == key));
        Ok(key)
    }
}

fn entry(channel: &Channel, rule: &str, event: &str, result: &str) -> V {
    json!({"time":now(),"channel":channel.name,"kind":channel.kind,"rule":rule,"event":event,"result":result})
}

impl Service {
    fn notification_settings(&self, c: i64, row: &PgRow) -> Result<Settings> {
        let data = open(
            &self.root,
            &format!("notifications:{}:{c}", self.deployment),
            row.get("settings"),
        )?;
        let mut settings: Settings = serde_json::from_slice(&data)?;
        if !row.get::<bool, _>("enabled") {
            for r in &mut settings.rules {
                r.enabled = false;
            }
        }
        Ok(settings)
    }

    pub async fn notifications(&self, uid: i64, v: &V, write: bool) -> Result<V> {
        let c = id(&v["scope"], "cluster")?;
        let mut tx = self.db.begin().await?;
        let target = authorize(&mut tx, uid, c, "read").await?;
        admin::require_admin(&mut tx, uid).await?;
        ensure!(
            v["deployment"] == self.deployment && v["scope"] == json!(scope(&target)),
            "forbidden"
        );
        let row = sqlx::query("SELECT * FROM cluster_notifications WHERE cluster_id=$1 FOR UPDATE")
            .bind(c)
            .fetch_optional(&mut *tx)
            .await?;
        let mut config = Settings::default();
        let mut revision = 0i64;
        let mut states = States::new();
        let mut history = json!([]);
        if let Some(r) = row {
            config = self.notification_settings(c, &r)?;
            revision = r.get("revision");
            states = serde_json::from_value(r.get("delivery_state"))?;
            history = r.get("history");
        }
        if !write {
            return Ok(
                json!({"revision":revision.to_string(),"channels":config.channels.iter().map(Channel::public).collect::<Vec<_>>(),
                "rules":config.rules,"history":history}),
            );
        }
        ensure!(id(v, "revision")? == revision, "conflict");
        let op = string(v, "op")?;
        let project = Some(target.get("project_id"));
        if op == "test-channel" {
            let channel = config
                .channels
                .iter()
                .find(|x| x.id == v["item"]["id"])
                .context("invalid")?;
            audit(
                &mut tx,
                project,
                Some(c),
                uid,
                op,
                json!({"id":channel.id,"kind":channel.kind}),
            )
            .await?;
            tx.commit().await?;
            let result=channel.send(&json!({"event":"test","deployment":self.deployment,"scope":v["scope"],
                "message":format!("Meridian · 测试通知\n{} · 集群 {c} · {}",self.deployment,channel.name)})).await;
            self.save_history(c, vec![entry(channel, "", "test", result)])
                .await?;
            return Ok(json!({"result":result}));
        }
        let key = config.change(op, v, &mut states)?;
        let data = seal(
            &self.root,
            &format!("notifications:{}:{c}", self.deployment),
            &serde_json::to_vec(&config)?,
        )?;
        sqlx::query(
            "INSERT INTO cluster_notifications(cluster_id,revision,settings,enabled,delivery_state)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT(cluster_id) DO UPDATE SET
            revision=$2,settings=$3,enabled=$4,delivery_state=$5,next_check=now()",
        )
        .bind(c)
        .bind(revision + 1)
        .bind(data)
        .bind(config.rules.iter().any(|r| r.enabled))
        .bind(json!(states))
        .execute(&mut *tx)
        .await?;
        audit(
            &mut tx,
            project,
            Some(c),
            uid,
            op,
            json!({"id":key,"revision":revision+1}),
        )
        .await?;
        tx.commit().await?;
        Ok(json!({"id":key}))
    }

    async fn save_history(&self, c: i64, entries: Vec<V>) -> Result<()> {
        sqlx::query(
            "UPDATE cluster_notifications SET history=(
            SELECT jsonb_agg(item ORDER BY n) FROM jsonb_array_elements($2::jsonb || history)
            WITH ORDINALITY AS t(item,n) WHERE n<=50) WHERE cluster_id=$1",
        )
        .bind(c)
        .bind(json!(entries))
        .execute(&self.db)
        .await?;
        Ok(())
    }

    pub async fn run_notifications(self, mut shutdown: tokio::sync::watch::Receiver<()>) {
        loop {
            if self.scan_clusters().await.is_err() {
                eprintln!("Incident scan failed");
            }
            if self.check_notifications().await.is_err() {
                eprintln!("Notification check failed");
            } else {
                self.notifier
                    .store(now(), std::sync::atomic::Ordering::Relaxed);
            }
            tokio::select! {
                _ = shutdown.changed() => return,
                _ = tokio::time::sleep(Duration::from_secs(5)) => {}
            }
        }
    }

    async fn check_notifications(&self) -> Result<()> {
        use futures_util::{StreamExt, stream};
        let clusters: Vec<i64> = sqlx::query_scalar(
            "SELECT n.cluster_id FROM cluster_notifications n
            JOIN clusters c ON c.id=n.cluster_id JOIN projects p ON p.id=c.project_id
            JOIN environments e ON e.id=c.environment_id JOIN applications a ON a.id=c.application_id
            WHERE n.enabled AND p.enabled AND c.enabled AND e.enabled AND a.enabled AND n.next_check<=now()
            ORDER BY n.next_check LIMIT 100",
        ).fetch_all(&self.db).await?;
        stream::iter(clusters)
            .for_each_concurrent(4, |c| async move {
                if self.dispatch(c).await.is_err() {
                    eprintln!("Notification check failed for cluster {c}");
                }
            })
            .await;
        Ok(())
    }

    async fn dispatch(&self, c: i64) -> Result<()> {
        // Claim one cluster across replicas without holding database locks during network I/O.
        let Some(row) = sqlx::query(
            "UPDATE cluster_notifications n SET next_check=now()+interval '1 minute'
            FROM clusters c JOIN projects p ON p.id=c.project_id JOIN applications a ON a.id=c.application_id
            JOIN environments e ON e.id=c.environment_id LEFT JOIN config_releases r ON r.id=c.current_release_id
            WHERE n.cluster_id=$1 AND c.id=n.cluster_id AND n.enabled AND n.next_check<=now()
            AND c.enabled AND p.enabled AND e.enabled AND a.enabled
            RETURNING n.*,c.id,c.project_id,c.environment_id,c.application_id,r.version::text,
            concat_ws(' / ',p.code,e.code,a.code,c.code) AS label",
        ).bind(c).fetch_optional(&self.db).await? else {return Ok(())};
        let config = self.notification_settings(c, &row)?;
        let revision: i64 = row.get("revision");
        let mut states: States = serde_json::from_value(row.get("delivery_state"))?;
        let mut signals: Vec<(String, String)> = sqlx::query_as(
            "SELECT notice,instance_id::text FROM credential_notices
            WHERE cluster_id=$1 AND notice IS NOT NULL",
        )
        .bind(c)
        .fetch_all(&self.db)
        .await?;
        let needs_heartbeat = |r: &Rule| {
            r.events
                .iter()
                .any(|e| !matches!(e.as_str(), "soon" | "urgent" | "expired"))
        };
        let live = if config.rules.iter().any(|r| r.enabled && needs_heartbeat(r)) {
            self.monitored_instances(c, row.get("version")).await?
        } else {
            V::Null
        };
        if let Some(items) = live.as_array() {
            for item in items {
                if let Some(alert) = item["alert"].as_str() {
                    signals.push((alert.to_owned(), string(item, "instance")?.to_owned()));
                }
            }
        }
        let incidents = sqlx::query(
            "SELECT event,instance,coalesce(muted_until>now(),false) muted,
            acknowledged_by IS NULL AND started_at<=now()-interval '1 hour' escalated
            FROM incidents WHERE cluster_id=$1 AND resolved_at IS NULL",
        )
        .bind(c)
        .fetch_all(&self.db)
        .await?;
        for i in &incidents {
            if i.get::<&str, _>("event") == "renewal_failed" {
                signals.push(("renewal_failed".into(), i.get("instance")));
            }
        }
        signals.sort();
        let mut sends = Vec::new();
        for rule in config.rules.iter().filter(|r| r.enabled) {
            // A failed heartbeat lookup is unknown, never a recovery.
            if live.is_null() && needs_heartbeat(rule) {
                continue;
            }
            let affected = |signal: &(String, String), column: &str| {
                incidents.iter().any(|i| {
                    i.get::<&str, _>("event") == signal.0
                        && i.get::<&str, _>("instance") == signal.1
                        && i.get::<bool, _>(column)
                })
            };
            let mut matching: Vec<_> = signals.iter().filter(|(e, _)| rule.matches(e)).collect();
            if !matching.is_empty() {
                matching.retain(|s| !affected(s, "muted"));
                if matching.is_empty() {
                    continue;
                }
            }
            let escalated = matching.iter().any(|s| affected(s, "escalated"));
            let fingerprint = if matching.is_empty() {
                String::new()
            } else if escalated {
                format!("escalated:{}", digest(serde_json::to_vec(&matching)?))
            } else {
                digest(serde_json::to_vec(&matching)?)
            };
            for channel in config
                .channels
                .iter()
                .filter(|ch| ch.enabled && rule.channels.contains(&ch.id))
            {
                let pair = format!("{}/{}", rule.id, channel.id);
                let Some(event) =
                    states
                        .entry(pair.clone())
                        .or_default()
                        .due(rule, &fingerprint, now())
                else {
                    continue;
                };
                let title = match event {
                    "recovery" => "已恢复",
                    "reminder" => "持续告警",
                    _ if escalated => "超过一小时未确认",
                    _ => "告警",
                };
                let details: Vec<_> = matching
                    .iter()
                    .take(20)
                    .map(|(event, instance)| json!({"event":event,"instance":instance}))
                    .collect();
                let lines = matching
                    .iter()
                    .take(20)
                    .map(|(event, instance)| {
                        format!("{instance} · {}", event_title(event).unwrap_or(event))
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                let label: &str = row.get("label");
                let body = json!({"deployment":self.deployment,"scope":scope(&row),"target":label,"rule":rule.name,
                    "event":event,"count":matching.len(),"alerts":details,
                    "message":format!("Meridian · {title} · {}\n{} · {label}\n异常数 {}\n{lines}",rule.name,self.deployment,matching.len())});
                sends.push((pair, channel, rule, event, body, fingerprint.clone()));
            }
        }
        let mut history = Vec::new();
        // At most four concurrent 8-second batches per lease. Defer excess to the next scan.
        for batch in sends.chunks(4).take(4) {
            let current: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT FROM cluster_notifications n
                JOIN clusters c ON c.id=n.cluster_id JOIN projects p ON p.id=c.project_id
                JOIN environments e ON e.id=c.environment_id JOIN applications a ON a.id=c.application_id
                WHERE n.cluster_id=$1 AND revision=$2 AND n.enabled AND p.enabled AND c.enabled
                    AND e.enabled AND a.enabled AND n.next_check>now()+interval '9 seconds')",
            )
            .bind(c)
            .bind(revision)
            .fetch_one(&self.db)
            .await?;
            if !current {
                break;
            }
            let results = futures_util::future::join_all(
                batch.iter().map(|(_, ch, _, _, body, _)| ch.send(body)),
            )
            .await;
            for ((pair, ch, rule, event, _, incident), result) in batch.iter().zip(results) {
                states
                    .get_mut(pair)
                    .unwrap()
                    .record(incident.clone(), now(), result == "sent");
                history.push(entry(ch, &rule.name, event, result));
            }
        }
        if !history.is_empty() {
            self.save_history(c, history).await?;
        }
        sqlx::query("UPDATE cluster_notifications SET delivery_state=$3,next_check=now()+interval '10 seconds'
            WHERE cluster_id=$1 AND revision=$2")
            .bind(c).bind(revision).bind(json!(states)).execute(&self.db).await?;
        Ok(())
    }
}
