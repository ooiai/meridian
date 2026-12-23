use super::*;
use futures_util::StreamExt;
use redis::AsyncCommands;
use sqlx::Connection;
use tokio::time::timeout;
impl Service {
    pub(super) async fn commands(&self) -> redis::RedisResult<redis::aio::ConnectionManager> {
        self.commands
            .get_or_try_init(|| async {
                let config = redis::aio::ConnectionManagerConfig::new()
                    .set_number_of_retries(1)
                    .set_connection_timeout(Duration::from_millis(400));
                redis::aio::ConnectionManager::new_with_config(self.cache.clone(), config).await
            })
            .await
            .cloned()
    }
    fn channel(&self) -> String {
        format!("meridian:{}:changed", self.deployment)
    }
    pub(super) async fn notify(&self, c: i64) {
        self.wake.notify(c);
        let _ = timeout(Duration::from_millis(500), async {
            self.commands()
                .await?
                .publish::<_, _, i64>(self.channel(), c)
                .await
        })
        .await;
    }
    pub async fn subscribe(self) {
        loop {
            if let Ok(mut stream) = self.cache.get_async_pubsub().await
                && stream.subscribe(self.channel()).await.is_ok()
            {
                self.wake.reconnect();
                while let Some(m) = stream.on_message().next().await {
                    if let Ok(c) = m.get_payload::<i64>() {
                        self.wake.notify(c);
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }
    async fn authenticate(
        &self,
        conn: &mut sqlx::PgConnection,
        req: &Request,
        secret: &str,
    ) -> Result<PgRow> {
        ensure!(req.deployment == self.deployment, "forbidden");
        let c = req.scope.cluster.parse::<i64>()?;
        static AUTH: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
            format!(
                "SELECT c.id,c.project_id,c.environment_id,c.application_id,c.project_enabled,k.public_id,
                        r.id AS release_id,r.version,r.schema_id,
                        EXISTS(SELECT 1 FROM client_rotations
                               WHERE old_key=k.public_id OR new_key=k.public_id) AS rotating,
                        (extract(epoch FROM (clock_timestamp()-coalesce(e.occurred_at,plan.updated_at)))*1000)::bigint AS age_ms
                 FROM ({CLUSTER}) c
                 JOIN clients l ON l.cluster_id=c.id
                 JOIN client_credentials k ON k.client_id=l.id
                 LEFT JOIN release_plans plan ON plan.release_id=c.pending_release_id
                    AND plan.state='canary' AND $2=ANY(plan.targets)
                 LEFT JOIN config_releases r ON r.cluster_id=c.id AND r.id=coalesce(plan.release_id,c.current_release_id)
                 LEFT JOIN release_events e ON e.release_id=r.id AND e.action='activated'
                 WHERE l.enabled AND l.instance_id=$2 AND k.digest=$3 AND k.revoked_at IS NULL
                    AND k.valid_from<=clock_timestamp() AND k.expires_at>clock_timestamp()"
            )
        });
        let r = sqlx::query(&AUTH)
            .bind(c)
            .bind(&req.instance)
            .bind(digest(secret))
            .fetch_optional(conn)
            .await?
            .context("unauthorized")?;
        ensure!(req.scope == scope(&r), "forbidden");
        ensure!(r.get::<bool, _>("project_enabled"), "project_frozen");
        Ok(r)
    }
    pub async fn machine(
        &self,
        req: Request,
        secret: &str,
        op: &str,
        dynamic: bool,
        rotation_header: &str,
        inline: bool,
    ) -> Result<V> {
        ensure!(!secret.starts_with("mrj_"), "unauthorized");
        let c = req.scope.cluster.parse::<i64>()?;
        let deliver = op == "wait" && inline;
        let mut subscription = (op == "wait").then(|| self.wake.subscribe(c));
        loop {
            let mut conn = self.db.acquire().await?;
            let r = self.authenticate(&mut conn, &req, secret).await?;
            let key: &str = r.get("public_id");
            if op == "rotate" {
                let mut tx = conn.begin().await?;
                // Serialize against CLI/manual issuance and cancellation on this cluster.
                sqlx::query("SELECT id FROM clusters WHERE id=$1 FOR UPDATE")
                    .bind(c)
                    .fetch_one(&mut *tx)
                    .await?;
                let result = self
                    .sync_stats
                    .rotation(rotation::stage(&mut tx, key, &req.run_id, rotation_header).await)?;
                tx.commit().await?;
                return Ok(result);
            }
            let current = r
                .get::<Option<i64>, _>("release_id")
                .context("unpublished")?;
            let version = r.get::<i64, _>("version").to_string();
            let age = r.get::<Option<i64>, _>("age_ms");
            if op == "report" {
                ensure!(
                    STATES.contains(&req.status.as_str())
                        && code(&req.instance)
                        && req.run_id.len() == 32
                        && req.run_id.bytes().all(|b| b.is_ascii_hexdigit())
                        && req.build.len() <= 100
                        && req.supported.len() <= 32,
                    "invalid"
                );
                // The joined activation event or targeted canary already proves
                // eligibility for the live version. Still check every older version.
                let mut checked = None;
                for n in [&req.observed, &req.applied].into_iter().flatten() {
                    if (n == &version && age.is_some()) || checked == Some(n) {
                        continue;
                    }
                    checked = Some(n);
                    sqlx::query(
                        "SELECT 1
            FROM config_releases r
            JOIN release_events e ON r.id=e.release_id
            WHERE cluster_id=$1 AND version=$2 AND (e.action='activated' OR
              EXISTS(SELECT FROM release_plans p WHERE p.release_id=r.id AND $3=ANY(p.targets)
                 AND p.state IN ('canary','cancelled')))",
                    )
                    .bind(c)
                    .bind(n.parse::<i64>()?)
                    .bind(&req.instance)
                    .fetch_optional(&mut *conn)
                    .await?
                    .context("invalid")?;
                }
                let automatic = rotation_header == "v1";
                // A rotation requested after this read will be picked up at the
                // next heartbeat. Only a pending handoff needs a row lock.
                let next = if automatic && r.get::<bool, _>("rotating") {
                    let mut tx = conn.begin().await?;
                    let next = self
                        .sync_stats
                        .rotation(rotation::heartbeat(&mut tx, &req, key).await)?;
                    tx.commit().await?;
                    next
                } else {
                    None
                };
                drop(conn);
                let previous =
                    timeout(Duration::from_secs(2), self.report(c, &req, key, automatic)).await??;
                if let Some(ms) = age
                    && req.status == "active"
                    && req.observed.as_ref() == Some(&version)
                    && req.applied.as_ref() == Some(&version)
                    && let Some(prior) = previous
                    && prior != version
                {
                    self.sync_stats.applied(ms);
                }
                return Ok(
                    json!({"version":version,"rotation":next.as_ref().map(|(id,_)|id),
                    "rotation_staged":next.is_some_and(|(_,staged)|staged),"key":key}),
                );
            }
            let changed = req.observed.as_ref() != Some(&version);
            if !changed && let Some(mut sub) = subscription.take() {
                drop(conn);
                let _permit = self.waits.try_acquire().map_err(|_| {
                    self.sync_stats
                        .wait_rejections
                        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    anyhow::anyhow!("busy")
                })?;
                let duration = Duration::from_secs(25 + rand::random::<u64>() % 6);
                let _ = timeout(duration, sub.receiver.changed()).await;
                // Always reauthenticate on wake or timeout, including after rotation.
                continue;
            }
            if deliver && !changed {
                return Ok(json!({"changed":false}));
            }
            let sid = r.get("schema_id");
            if op == "version" || (op == "wait" && !deliver) {
                let (_, contract) = protocol(&mut conn, sid).await?;
                return Ok(
                    json!({"version":version,"release_id":current.to_string(),"contract":contract,"changed":changed}),
                );
            }
            ensure!(op == "get" || deliver, "invalid");

            // Do not pin a pool connection while another request loads this release.
            drop(conn);
            let read = self.reads.join(c, current, dynamic);
            let snapshot = read
                .get_or_try_init(|| async {
                    let mut tx = self.db.begin().await?;
                    let (root, contract) = protocol(&mut tx, sid).await?;
                    ensure!(req.supported.contains(&contract), "incompatible");
                    let mut snap = self.snapshot(&mut tx, &r, current).await?;
                    if !dynamic && root != sid {
                        let (original, _) = schema(&mut tx, root).await?;
                        legacy_projection(&original, &mut snap.sets)?;
                    }
                    snap.contract = contract;
                    Ok::<_, anyhow::Error>(snap)
                })
                .await?;
            ensure!(req.supported.contains(&snapshot.contract), "incompatible");
            // Never share authorization or canary eligibility between concurrent callers.
            let mut conn = self.db.acquire().await?;
            let checked = self.authenticate(&mut conn, &req, secret).await?;
            if checked.get::<Option<i64>, _>("release_id") != Some(current) {
                continue;
            }
            return if deliver {
                Ok(json!({"changed":true, "snapshot":snapshot}))
            } else {
                Ok(serde_json::to_value(snapshot)?)
            };
        }
    }
    async fn report(
        &self,
        c: i64,
        req: &Request,
        public_id: &str,
        automatic: bool,
    ) -> Result<Option<String>> {
        let mut conn = self.commands().await?;
        let key = format!("meridian:{}:{c}:instances", self.deployment);
        let member = format!("{key}:{}:{}", req.instance, req.run_id);
        let mut data = json!({"instance":req.instance,"key":public_id,"automatic":automatic,"run_id":req.run_id,"build":req.build,"supported":req.supported,"observed":req.observed,"applied":req.applied,"status":req.status});
        // Use Redis time for both the payload and the index in one round trip.
        // Append it to the serialized object without converting JSON arrays in Lua.
        static HEARTBEAT: std::sync::LazyLock<redis::Script> = std::sync::LazyLock::new(|| {
            redis::Script::new(
                r#"
                local now = redis.call('TIME')[1]
                local data = string.sub(ARGV[1], 1, -2) .. ',"time":' .. now .. '}'
                local previous = redis.call('GET', KEYS[2])
                redis.call('SETEX', KEYS[2], 90, data)
                redis.call('ZADD', KEYS[1], now, KEYS[2])
                redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - 90)
                redis.call('ZREMRANGEBYRANK', KEYS[1], 0, -10001)
                redis.call('EXPIRE', KEYS[1], 100)
                return previous
            "#,
            )
        });
        let previous: Option<String> = match HEARTBEAT
            .key(&key)
            .key(&member)
            .arg(data.to_string())
            .invoke_async(&mut conn)
            .await
        {
            Ok(previous) => previous,
            // Existing restricted Redis accounts may only allow the original transaction.
            Err(err) if err.code() == Some("NOPERM") => {
                let (now, _): (i64, i64) = redis::cmd("TIME").query_async(&mut conn).await?;
                data["time"] = json!(now);
                let (previous,): (Option<String>,) = redis::pipe()
                    .atomic()
                    .get(&member)
                    .set_ex(&member, data.to_string(), 90)
                    .ignore()
                    .zadd(&key, &member, now)
                    .ignore()
                    .cmd("ZREMRANGEBYSCORE")
                    .arg(&key)
                    .arg("-inf")
                    .arg(now - 90)
                    .ignore()
                    .cmd("ZREMRANGEBYRANK")
                    .arg(&key)
                    .arg(0)
                    .arg(-10001)
                    .ignore()
                    .expire(&key, 100)
                    .ignore()
                    .query_async(&mut conn)
                    .await?;
                previous
            }
            Err(err) => return Err(err.into()),
        };
        #[derive(serde::Deserialize)]
        struct Previous {
            applied: Option<String>,
        }
        Ok(previous.and_then(|v| serde_json::from_str::<Previous>(&v).ok()?.applied))
    }
    pub(super) async fn instances(&self, c: i64) -> Result<V> {
        timeout(Duration::from_secs(2), async {
            let mut conn = self.commands().await?;
            let key = format!("meridian:{}:{c}:instances", self.deployment);
            let keys: Vec<String> = conn.zrevrange(key, 0, 9999).await?;
            if keys.is_empty() {
                return Ok(json!([]));
            }
            let t: (i64, i64) = redis::cmd("TIME").query_async(&mut conn).await?;
            let data: Vec<Option<String>> =
                redis::cmd("MGET").arg(keys).query_async(&mut conn).await?;
            let mut items = vec![];
            let mut counts = std::collections::HashMap::new();
            for d in data.into_iter().flatten() {
                let mut v: V = serde_json::from_str(&d)?;
                if v["time"].as_i64().unwrap_or_default() < t.0 - 30 {
                    v["status"] = json!("offline")
                } else {
                    *counts.entry(v["instance"].clone()).or_insert(0) += 1
                }
                items.push(v)
            }
            // A restarted process has a different run ID. The stale heartbeat
            // of its predecessor is not a second offline instance.
            items.retain(|v| v["status"] != "offline" || !counts.contains_key(&v["instance"]));
            for v in &mut items {
                if v["status"] != "offline" && counts.get(&v["instance"]).is_some_and(|x| *x > 1) {
                    v["status"] = json!("identity_conflict")
                }
            }
            Ok(V::Array(items))
        })
        .await?
    }
}
