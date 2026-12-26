mod accounts;
mod admin;
#[cfg(unix)]
pub mod agent;
mod agent_hosts;
mod batch;
mod compose;
pub mod crypto;
mod delivery;
mod docker;
mod draft;
mod enrollment;
mod field_order;
mod incidents;
mod inventory;
mod machine;
mod notifications;
mod operations;
mod plans;
mod releases;
mod resources;
mod rotation;
mod slider;
mod ssh;
pub use ssh::terminal::{Terminal, TerminalTarget};
mod sync;
mod waiters;
use anyhow::{Context, Result, ensure};
use crypto::*;
use meridian_domain::*;
use meridian_protocol::*;
use serde_json::{Value as V, json};
use sqlx::{PgPool, Postgres, Row, Transaction, postgres::PgRow};
use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

type Tx<'a> = Transaction<'a, Postgres>;
#[derive(Clone)]
pub struct Service {
    docker: Option<std::path::PathBuf>,
    ops: Arc<operations::Operations>,
    db: PgPool,
    root: [u8; 32],
    pub deployment: String,
    cache: redis::Client,
    commands: Arc<tokio::sync::OnceCell<redis::aio::ConnectionManager>>,
    compose_wake: Arc<tokio::sync::Notify>,
    wake: Arc<waiters::Waiters>,
    reads: Arc<waiters::SnapshotReads>,
    sync_stats: Arc<operations::SyncStats>,
    scheduler: Arc<std::sync::atomic::AtomicU64>,
    notifier: Arc<std::sync::atomic::AtomicU64>,
    pub waits: Arc<tokio::sync::Semaphore>,
}
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn string<'a>(v: &'a V, k: &str) -> Result<&'a str> {
    v[k].as_str().filter(|s| !s.is_empty()).context("invalid")
}
fn id(v: &V, k: &str) -> Result<i64> {
    Ok(string(v, k)?.parse()?)
}
fn scope(row: &PgRow) -> Scope {
    Scope {
        project: row.get::<i64, _>("project_id").to_string(),
        cluster: row.get::<i64, _>("id").to_string(),
        environment: row.get::<i64, _>("environment_id").to_string(),
        application: row.get::<i64, _>("application_id").to_string(),
    }
}
const CLUSTER: &str = "SELECT c.*,e.production,p.auth_epoch,(p.enabled AND e.enabled AND a.enabled AND c.enabled) AS project_enabled
            FROM clusters c
            JOIN projects p ON p.id=c.project_id
            JOIN environments e ON e.id=c.environment_id
            JOIN applications a ON a.id=c.application_id
            WHERE c.id=$1";
async fn audit(
    tx: &mut Tx<'_>,
    p: Option<i64>,
    c: Option<i64>,
    actor: i64,
    action: &str,
    data: V,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO audit_events(project_id,cluster_id,actor,action,metadata)
            VALUES($1,$2,$3,$4,$5)",
    )
    .bind(p)
    .bind(c)
    .bind(actor.to_string())
    .bind(action)
    .bind(data)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
// Machine clients pin the application protocol. Internal manifests still
// authenticate the exact immutable field revision used by each release.
async fn protocol(conn: &mut sqlx::PgConnection, sid: i64) -> Result<(i64, Contract)> {
    let r = sqlx::query(
        "SELECT p.id,p.version,p.digest FROM config_schemas s
        JOIN config_schemas p ON p.id=coalesce(s.protocol_schema_id,s.id)
        AND p.application_id=s.application_id AND p.version=s.version
        WHERE s.id=$1 AND p.protocol_schema_id IS NULL",
    )
    .bind(sid)
    .fetch_one(conn)
    .await?;
    Ok((
        r.get("id"),
        Contract {
            version: r.get::<i64, _>("version").to_string(),
            digest: r.get("digest"),
        },
    ))
}
async fn schema(tx: &mut Tx<'_>, sid: i64) -> Result<(Schema, Contract)> {
    let mut s = Schema::new();
    let row = sqlx::query("SELECT version,digest FROM config_schemas WHERE id=$1")
        .bind(sid)
        .fetch_one(&mut **tx)
        .await?;
    for r in sqlx::query(
        "SELECT d.code::text AS code,m.rules
            FROM config_schema_sets m
            JOIN config_set_definitions d ON d.id=m.definition_id
            WHERE schema_id=$1",
    )
    .bind(sid)
    .fetch_all(&mut **tx)
    .await?
    {
        s.insert(r.get("code"), serde_json::from_value(r.get("rules"))?);
    }
    let contract = Contract {
        version: row.get::<i64, _>("version").to_string(),
        digest: row.get("digest"),
    };
    ensure!(
        digest(serde_json::to_vec(&s)?) == contract.digest,
        "schema integrity"
    );
    Ok((s, contract))
}
impl Service {
    pub async fn connect(
        db: &str,
        cache: &str,
        root: [u8; 32],
        deployment: String,
        min_connections: u32,
        max_connections: u32,
    ) -> Result<Self> {
        ensure!(code(&deployment), "deployment");
        Ok(Self {
            docker: Default::default(),
            ops: Default::default(),
            db: sqlx::postgres::PgPoolOptions::new()
                .min_connections(min_connections)
                .max_connections(max_connections)
                .connect(db)
                .await
                .context("PostgreSQL connection failed")?,
            root,
            deployment,
            cache: redis::Client::open(cache).context("invalid Redis URL")?,
            commands: Default::default(),
            compose_wake: Default::default(),
            wake: Default::default(),
            reads: Default::default(),
            sync_stats: Default::default(),
            scheduler: Default::default(),
            notifier: Default::default(),
            waits: Arc::new(tokio::sync::Semaphore::new(waiters::LIMIT)),
        })
    }
    pub async fn check_binding(&self) -> Result<()> {
        // Before the first migration there are no project keys to verify.
        if !sqlx::query_scalar::<_, bool>("SELECT to_regclass('project_keys') IS NOT NULL")
            .fetch_one(&self.db)
            .await?
        {
            return Ok(());
        }
        let sample = sqlx::query_as::<_, (i64, i64, Vec<u8>)>(
            "SELECT project_id, version, wrapped_key FROM project_keys WHERE active ORDER BY id LIMIT 1",
        )
        .fetch_optional(&self.db)
        .await?;
        if let Some((project, version, wrapped)) = sample {
            open(
                &self.root,
                &format!("{}:{project}:{version}", self.deployment),
                &wrapped,
            )?;
        }
        Ok(())
    }
    pub async fn check_redis(&self) -> Result<()> {
        tokio::time::timeout(Duration::from_secs(5), async {
            let mut connection = self.cache.get_multiplexed_async_connection().await?;
            redis::cmd("PING")
                .query_async::<String>(&mut connection)
                .await
        })
        .await??;
        Ok(())
    }
    pub async fn migrate(&self) -> Result<()> {
        sqlx::migrate!("../../migrations/meridian")
            .run(&self.db)
            .await?;
        Ok(())
    }
    pub async fn ready(&self) -> bool {
        sqlx::query("SELECT 1 FROM projects LIMIT 1")
            .execute(&self.db)
            .await
            .is_ok()
    }
    pub async fn has_operators(&self) -> Result<bool> {
        Ok(sqlx::query_scalar("SELECT EXISTS(SELECT FROM operators)")
            .fetch_one(&self.db)
            .await?)
    }
    pub async fn create_user(&self, name: &str, raw: &str, admin: bool) -> Result<i64> {
        ensure!(code(name), "login");
        let hash = Password::Raw(raw.into()).hash()?;
        let mut tx = self.db.begin().await?;
        sqlx::query("LOCK TABLE operators IN EXCLUSIVE MODE")
            .execute(&mut *tx)
            .await?;
        if admin {
            ensure!(
                !sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT FROM operators)")
                    .fetch_one(&mut *tx)
                    .await?,
                "already initialized"
            )
        }
        let uid = sqlx::query_scalar(
            "INSERT INTO operators(login,password_hash,admin) VALUES($1,$2,$3) RETURNING id",
        )
        .bind(name)
        .bind(hash)
        .bind(admin)
        .fetch_one(&mut *tx)
        .await?;
        audit(&mut tx, None, None, uid, "bootstrap-account", json!({})).await?;
        tx.commit().await?;
        Ok(uid)
    }
    pub async fn login(&self, name: &str, input: Password) -> Result<(String, String)> {
        let row = self.authenticate_operator(name, input).await?;
        self.start_session(&row).await
    }

    pub async fn migrate_password(&self, name: &str, raw: String) -> Result<()> {
        self.authenticate_operator(name, Password::Raw(raw)).await?;
        Ok(())
    }

    async fn authenticate_operator(&self, name: &str, input: Password) -> Result<PgRow> {
        let r =
            sqlx::query("SELECT id,password_hash,epoch FROM operators WHERE enabled AND login=$1")
                .bind(name)
                .fetch_optional(&self.db)
                .await?
                .context("unauthorized")?;
        let hash: String = r.get("password_hash");
        let input = input.for_record(&hash, || self.password_key())?;
        let legacy = hash.starts_with("$argon2");
        let upgrade = tokio::task::spawn_blocking(move || {
            ensure!(input.verify(&hash), "unauthorized");
            legacy.then(|| input.hash_for_storage()).transpose()
        })
        .await??;
        if let Some(next) = upgrade {
            let updated = sqlx::query(
                "UPDATE operators SET password_hash=$1
                 WHERE id=$2 AND epoch=$3 AND enabled AND password_hash=$4",
            )
            .bind(next)
            .bind(r.get::<i64, _>("id"))
            .bind(r.get::<i64, _>("epoch"))
            .bind(r.get::<String, _>("password_hash"))
            .execute(&self.db)
            .await?;
            ensure!(updated.rows_affected() == 1, "conflict");
        }
        Ok(r)
    }
    async fn start_session(&self, r: &PgRow) -> Result<(String, String)> {
        let s = token();
        sqlx::query(
            "INSERT INTO operator_sessions(digest,operator_id,epoch,expires_at)
            VALUES($1,$2,$3,now()+interval '8 hours')",
        )
        .bind(digest(&s))
        .bind(r.get::<i64, _>("id"))
        .bind(r.get::<i64, _>("epoch"))
        .execute(&self.db)
        .await?;
        Ok((s.clone(), self.csrf(&s)))
    }
    pub fn csrf(&self, s: &str) -> String {
        mac(&self.root, "csrf", s.as_bytes())
    }
    pub async fn logout(&self, s: &str) -> Result<()> {
        sqlx::query("DELETE FROM operator_sessions WHERE digest=$1")
            .bind(digest(s))
            .execute(&self.db)
            .await?;
        Ok(())
    }
    pub async fn recent_login(&self, session: &str) -> Result<bool> {
        Ok(sqlx::query("SELECT 1
            FROM operator_sessions
            WHERE digest=$1 AND authenticated_at>now()-interval '15 minutes' AND revoked_at IS NULL")
            .bind(digest(session))
            .fetch_optional(&self.db).await?.is_some())
    }
    pub async fn session(&self, s: &str) -> Result<i64> {
        sqlx::query_scalar("SELECT o.id
            FROM operator_sessions s
            JOIN operators o ON o.id=s.operator_id
            WHERE s.digest=$1 AND o.enabled AND s.epoch=o.epoch AND s.expires_at>now() AND s.revoked_at
            IS NULL")
            .bind(digest(s))
            .fetch_optional(&self.db).await?.context("unauthorized")
    }
    pub async fn catalog(&self, uid: i64) -> Result<V> {
        let mut tx = self.db.begin().await?;
        let (name, needs_key): (String, bool) = sqlx::query_as(
            "SELECT login, password_hash LIKE '$argon2%' FROM operators WHERE id=$1 AND enabled",
        )
        .bind(uid)
        .fetch_one(&mut *tx)
        .await?;
        let rows = sqlx::query("SELECT c.*,p.code::text project,e.code::text environment,a.code::text
            application,c.code::text cluster,e.production,c.require_review,p.auth_epoch,array_agg(g.capability
            ORDER BY g.capability) caps
            FROM clusters c
            JOIN projects p ON p.id=c.project_id
            JOIN environments e ON e.id=c.environment_id
            JOIN applications a ON a.id=c.application_id
            JOIN project_grants g ON g.cluster_id=c.id
            JOIN project_members m ON g.member_id=m.id
            WHERE m.operator_id=$1 AND m.enabled AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR
            g.expires_at>now()) AND c.enabled AND p.enabled AND a.enabled AND e.enabled
            GROUP BY c.id,p.id,e.id,a.id
            ORDER BY p.code,e.code,a.code,c.code")
            .bind(uid)
            .fetch_all(&mut *tx).await?;
        let mut items = vec![];
        for r in rows {
            items.push(json!({"scope":scope(&r),"review":r.get::<bool,_>("require_review"),"project":r.get::<String,_>("project"),"environment":r.get::<String,_>("environment"),"application":r.get::<String,_>("application"),"cluster":r.get::<String,_>("cluster"),"production":r.get::<bool,_>("production"),"epoch":r.get::<i64,_>("auth_epoch").to_string(),"capabilities":r.get::<Vec<String>,_>("caps")}))
        }
        let admin: bool = sqlx::query_scalar("SELECT admin FROM operators WHERE id=$1 AND enabled")
            .bind(uid)
            .fetch_one(&mut *tx)
            .await?;
        let owner: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT FROM projects WHERE enabled AND owner_id=$1)")
                .bind(uid)
                .fetch_one(&mut *tx)
                .await?;
        let mut catalog = json!({"admin":admin,"owner":owner,"login":name,"items":items,"deployment":self.deployment});
        if needs_key {
            catalog["password_key"] = json!(self.public_password_key());
        }
        Ok(catalog)
    }
}
async fn authorize(tx: &mut Tx<'_>, uid: i64, cid: i64, cap: &str) -> Result<PgRow> {
    let r = sqlx::query(&format!(
        "{CLUSTER} AND p.enabled AND e.enabled AND a.enabled AND c.enabled FOR SHARE OF p,e,a FOR UPDATE OF c"
    ))
    .bind(cid)
    .fetch_optional(&mut **tx)
    .await?
    .context("forbidden")?;
    sqlx::query("SELECT 1
            FROM project_grants g
            JOIN project_members m ON m.id=g.member_id
            JOIN operators o ON o.id=m.operator_id
            WHERE m.operator_id=$1 AND m.enabled AND o.enabled AND g.cluster_id=$2 AND g.capability=$3
            AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at>clock_timestamp())
            FOR SHARE")
            .bind(uid)
            .bind(cid)
            .bind(cap)
            .fetch_optional(&mut **tx).await?
        .context("forbidden")?;
    Ok(r)
}

pub fn unavailable(e: &anyhow::Error) -> bool {
    e.is::<sqlx::Error>() || e.is::<redis::RedisError>()
}
pub fn db_code(e: &anyhow::Error) -> Option<String> {
    e.downcast_ref::<sqlx::Error>()?
        .as_database_error()?
        .code()
        .map(|x| x.into_owned())
}
