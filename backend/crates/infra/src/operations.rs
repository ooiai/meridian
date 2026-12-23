use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::Url;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Default)]
pub(super) struct SyncStats {
    delay_sum: AtomicU64,
    samples: AtomicU64,
    rotation_failures: AtomicU64,
    pub wait_rejections: AtomicU64,
}

impl SyncStats {
    pub fn applied(&self, ms: i64) {
        self.delay_sum
            .fetch_add(ms.max(0) as u64, Ordering::Relaxed);
        self.samples.fetch_add(1, Ordering::Relaxed);
    }

    pub fn rotation<T>(&self, result: Result<T>) -> Result<T> {
        result.inspect_err(|_| {
            self.rotation_failures.fetch_add(1, Ordering::Relaxed);
        })
    }
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Operations {
    metrics_token: Option<String>,
    sso: Option<Provider>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Provider {
    authorize: String,
    token: String,
    userinfo: String,
    client_id: String,
    client_secret: String,
    scope: String,
    subjects: std::collections::HashMap<String, String>,
}

impl Service {
    pub fn configure(mut self, bytes: &[u8]) -> Result<Self> {
        let config: Operations = serde_json::from_slice(bytes)?;
        ensure!(
            config.metrics_token.as_ref().is_none_or(|s| s.len() >= 32),
            "invalid"
        );
        if let Some(p) = &config.sso {
            ensure!(
                !p.client_id.is_empty() && !p.client_secret.is_empty() && !p.subjects.is_empty(),
                "invalid"
            );
            for value in [&p.authorize, &p.token, &p.userinfo] {
                let url = Url::parse(value)?;
                ensure!(
                    url.username().is_empty()
                        && url.password().is_none()
                        && url.fragment().is_none()
                        && (url.scheme() == "https"
                            || self.deployment == "local-test"
                                && url.scheme() == "http"
                                && url.host_str() == Some("127.0.0.1")),
                    "invalid"
                );
            }
        }
        self.ops = Arc::new(config);
        Ok(self)
    }

    pub fn sso_enabled(&self) -> bool {
        self.ops.sso.is_some()
    }

    pub async fn begin_sso(&self, origin: &str) -> Result<(String, String)> {
        let p = self.ops.sso.as_ref().context("forbidden")?;
        let state = token();
        let browser = token();
        let verifier = mac(&self.root, "pkce", browser.as_bytes());
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        sqlx::query("INSERT INTO sso_attempts VALUES($1,$2,now()+interval '5 minutes')")
            .bind(digest(&state))
            .bind(digest(&browser))
            .execute(&self.db)
            .await?;
        let mut url = Url::parse(&p.authorize)?;
        url.query_pairs_mut().extend_pairs([
            ("response_type", "code"),
            ("client_id", &p.client_id),
            ("scope", &p.scope),
            ("state", &state),
            ("redirect_uri", &format!("{origin}/apiv1/auth/callback")),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
        ]);
        Ok((browser, url.into()))
    }

    pub async fn finish_sso(
        &self,
        origin: &str,
        state: &str,
        browser: &str,
        code: &str,
    ) -> Result<String> {
        let p = self.ops.sso.as_ref().context("forbidden")?;
        ensure!(!code.is_empty() && code.len() <= 4096, "forbidden");
        let consumed = sqlx::query(
            "DELETE FROM sso_attempts WHERE state_hash=$1 AND browser_hash=$2 AND expires_at>now()",
        )
        .bind(digest(state))
        .bind(digest(browser))
        .execute(&self.db)
        .await?;
        ensure!(consumed.rows_affected() == 1, "forbidden");
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()?;
        let response = client
            .post(&p.token)
            .basic_auth(&p.client_id, Some(&p.client_secret))
            .form(&[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", &format!("{origin}/apiv1/auth/callback")),
                (
                    "code_verifier",
                    &mac(&self.root, "pkce", browser.as_bytes()),
                ),
            ])
            .send()
            .await?;
        ensure!(response.status().is_success(), "unauthorized");
        let grant: V = response.json().await?;
        ensure!(
            string(&grant, "token_type")?.eq_ignore_ascii_case("bearer"),
            "unauthorized"
        );
        let response = client
            .get(&p.userinfo)
            .bearer_auth(string(&grant, "access_token")?)
            .send()
            .await?;
        ensure!(response.status().is_success(), "unauthorized");
        let user: V = response.json().await?;
        let login = p.subjects.get(string(&user, "sub")?).context("forbidden")?;
        let r = sqlx::query("SELECT id,epoch FROM operators WHERE login=$1 AND enabled")
            .bind(login)
            .fetch_optional(&self.db)
            .await?
            .context("forbidden")?;
        let (cookie, _) = self.start_session(&r).await?;
        Ok(cookie)
    }

    pub fn metrics_allowed(&self, auth: &str) -> bool {
        self.ops
            .metrics_token
            .as_ref()
            .is_some_and(|s| digest(auth) == digest(format!("Bearer {s}")))
    }

    async fn gauges(&self) -> Result<V> {
        let (cache,row)=tokio::join!(self.check_redis(),sqlx::query_scalar::<_,V>(
            "SELECT jsonb_build_object('open_alerts',(SELECT count(*) FROM incidents WHERE resolved_at IS NULL),
                'canaries',(SELECT count(*) FROM release_plans WHERE state='canary'),
                'rotation_overdue',(SELECT count(*) FROM client_rotations
                   WHERE requested_at<=now()-interval '10 minutes'),
                'scheduled',(SELECT count(*) FROM release_plans WHERE state='scheduled'),
                'failed_plans',(SELECT count(*) FROM release_plans WHERE state='failed'),
                'worker_up',EXISTS(SELECT FROM backup_worker WHERE heartbeat>now()-interval '45 seconds')::int,
                'last_backup',coalesce((SELECT extract(epoch FROM finished_at)::bigint FROM backup_jobs
                    WHERE state='verified' ORDER BY id DESC LIMIT 1),0))").fetch_one(&self.db));
        let mut result = row?;
        result["postgres_up"] = json!(1);
        result["redis_up"] = json!(u8::from(cache.is_ok()));
        result["scheduler_up"] = json!(u8::from(
            now().saturating_sub(self.scheduler.load(Ordering::Relaxed)) < 30
        ));
        result["notifications_up"] = json!(u8::from(
            now().saturating_sub(self.notifier.load(Ordering::Relaxed)) < 90
        ));
        result["db_connections"] = json!(self.db.size());
        result["db_idle"] = json!(self.db.num_idle());
        result["long_poll_rejections_total"] =
            json!(self.sync_stats.wait_rejections.load(Ordering::Relaxed));
        result["long_poll_limit"] = json!(waiters::LIMIT);
        result["long_polls"] = json!(waiters::LIMIT - self.waits.available_permits());
        result["sync_delay_ms_sum"] = json!(self.sync_stats.delay_sum.load(Ordering::Relaxed));
        result["sync_delay_ms_count"] = json!(self.sync_stats.samples.load(Ordering::Relaxed));
        result["rotation_failures_total"] =
            json!(self.sync_stats.rotation_failures.load(Ordering::Relaxed));
        Ok(result)
    }

    pub async fn metrics(&self) -> String {
        let gauges = self
            .gauges()
            .await
            .unwrap_or_else(|_| json!({"postgres_up":0}));
        gauges
            .as_object()
            .unwrap()
            .iter()
            .map(|(name, value)| {
                let kind = match name.as_str() {
                    "sync_delay_ms_count"
                    | "sync_delay_ms_sum"
                    | "rotation_failures_total"
                    | "long_poll_rejections_total" => "counter",
                    _ => "gauge",
                };
                format!("# TYPE meridian_{name} {kind}\nmeridian_{name} {value}\n")
            })
            .collect()
    }

    pub async fn operations(&self, uid: i64, v: &V, queue: bool) -> Result<V> {
        ensure!(v["deployment"] == self.deployment, "forbidden");
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, uid).await?;
        if queue {
            let job: i64 = sqlx::query_scalar(
                "INSERT INTO backup_jobs(actor)
                SELECT $1 FROM backup_worker WHERE heartbeat>now()-interval '45 seconds'
                ON CONFLICT DO NOTHING RETURNING id",
            )
            .bind(uid)
            .fetch_optional(&mut *tx)
            .await?
            .context("conflict")?;
            audit(
                &mut tx,
                None,
                None,
                uid,
                "backup",
                json!({"id":job.to_string()}),
            )
            .await?;
            tx.commit().await?;
            return Ok(json!({"id":job.to_string()}));
        }
        let jobs=sqlx::query_scalar::<_,V>("SELECT jsonb_build_object('id',b.id::text,'created',b.created_at,'actor',o.login,'state',b.state,
                'finished',b.finished_at,'archive',b.archive,'bytes',b.bytes,'releases',b.restored_releases)
                FROM backup_jobs b LEFT JOIN operators o ON o.id=b.actor ORDER BY b.id DESC LIMIT 20")
            .fetch_all(&mut *tx).await?;
        tx.commit().await?;
        Ok(
            json!({"jobs":jobs,"metrics":self.gauges().await?,"sso":self.sso_enabled(),"scrape":self.ops.metrics_token.is_some()}),
        )
    }
}
