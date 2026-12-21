use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use meridian_infra::{Service, crypto::token, now};
use meridian_protocol::Request;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

#[derive(Clone)]
struct Admin {
    service: Service,
    origin: String,
    logins: Arc<Mutex<(u64, u32)>>,
    password_slots: Arc<tokio::sync::Semaphore>,
}
fn response(result: Result<Value>) -> Response {
    let mut res = match result {
        Ok(v) => Json(v).into_response(),
        Err(err) => {
            let key = err.to_string();
            let (status, code) = match key.as_str() {
                "unauthorized" => (401, "unauthorized"),
                "forbidden" => (403, "forbidden"),
                "conflict" => (409, "conflict"),
                "unpublished" => (409, "unpublished"),
                "incompatible" => (422, "incompatible"),
                "busy" => (429, "busy"),
                "unchanged" => (422, "unchanged"),
                _ if meridian_infra::unavailable(&err) => (503, "unavailable"),
                _ => (422, "invalid"),
            };
            let trace = token();
            eprintln!("request failed {trace} {code}");
            (
                StatusCode::from_u16(status).unwrap(),
                Json(json!({"error_key":format!("errors.biz.meridian.{code}"),"trace_id":trace})),
            )
                .into_response()
        }
    };
    res.headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    res
}
fn value<'a>(h: &'a HeaderMap, k: &str) -> &'a str {
    h.get(k).and_then(|v| v.to_str().ok()).unwrap_or_default()
}
async fn admin(
    State(a): State<Admin>,
    Path((group, op)): Path<(String, String)>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Response {
    let mut set = None;
    let s = &a.service;
    let ans = async {
        ensure!(value(&h, "origin") == a.origin, "forbidden");
        let path = format!("{group}/{op}");
        if path == "auth/signin" {
            {
                let mut meter = a.logins.lock().unwrap();
                if meter.0 != now() / 60 {
                    *meter = (now() / 60, 0)
                }
                meter.1 += 1;
                ensure!(meter.1 <= 60, "busy")
            }
            let _permit = a.password_slots.try_acquire().context("busy")?;
            let (cookie, csrf) = s
                .login(
                    v["login"].as_str().context("invalid")?,
                    v["password"].as_str().context("invalid")?.to_owned(),
                )
                .await?;
            set = Some((cookie, 28800));
            return Ok(json!({"csrf":csrf}));
        }
        let session = value(&h, "cookie")
            .split(';')
            .find_map(|p| p.trim().strip_prefix("meridian_session="))
            .context("unauthorized")?;
        let uid = s.session(session).await?;
        let csrf = s.csrf(session);
        if path == "auth/session" {
            let mut data = s.catalog(uid).await?;
            data["csrf"] = json!(csrf);
            return Ok(data);
        }
        ensure!(csrf == value(&h, "x-csrf-token"), "forbidden");
        if matches!(
            op.as_str(),
            "publish" | "activate" | "cancel" | "provision" | "revoke"
        ) {
            s.require_recent(session).await?;
        }
        match path.as_str() {
            "config/provision" => {
                if v["op"] == "grant" {
                    ensure!(v["hours"].is_i64(), "invalid");
                }
                ensure!(
                    matches!(v["op"].as_str(), Some("create" | "grant")),
                    "forbidden"
                );
                s.provision(uid, &v).await
            }
            "config/revoke" => {
                ensure!(v["op"] == "revoke", "forbidden");
                s.credential(uid, &v).await
            }
            "auth/logout" => {
                s.logout(session).await?;
                set = Some((String::new(), 0));
                Ok(json!({}))
            }
            "config/schema" | "config/current" | "config/history" | "config/audit"
            | "config/instances" | "config/clients" => s.read(uid, &v, &op).await,
            "config/preview" | "config/publish" | "config/activate" | "config/cancel" => {
                s.change(uid, &v, &op, false).await
            }
            _ => anyhow::bail!("forbidden"),
        }
    }
    .await;
    let mut res = response(ans);
    if let Some((cookie, age)) = set {
        let secure = if a.origin.starts_with("https://") {
            "; Secure"
        } else {
            ""
        };
        res.headers_mut().insert(header::SET_COOKIE,format!("meridian_session={cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age={age}{secure}").parse().unwrap());
    }
    res
}
async fn machine(
    State(s): State<Service>,
    Path(op): Path<String>,
    h: HeaderMap,
    Json(req): Json<Request>,
) -> Response {
    let Some(secret) = value(&h, "authorization").strip_prefix("Bearer ") else {
        return response(Err(anyhow::anyhow!("unauthorized")));
    };
    response(
        s.machine(
            req,
            secret,
            &op,
            value(&h, "x-meridian-fields") == "dynamic",
        )
        .await,
    )
}
async fn health(State(s): State<Service>) -> StatusCode {
    if s.ready().await {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}
pub async fn serve(
    s: Service,
    origin: String,
    admin_bind: String,
    machine_bind: String,
) -> Result<()> {
    ensure!(
        origin.starts_with("https://")
            || origin.starts_with("http://meridian.localhost:")
            || origin.starts_with("http://127.0.0.1:"),
        "origin"
    );
    let health = Router::new()
        .route("/ready", get(health))
        .with_state(s.clone());
    let management = Router::new()
        .route("/{group}/{op}", post(admin))
        .layer(DefaultBodyLimit::max(1200000))
        .with_state(Admin {
            service: s.clone(),
            origin,
            logins: Default::default(),
            password_slots: Arc::new(tokio::sync::Semaphore::new(4)),
        })
        .merge(health.clone());
    let internal = Router::new()
        .route("/internal/v1/config/{op}", post(machine))
        .layer(DefaultBodyLimit::max(16384))
        .with_state(s.clone())
        .merge(health);
    let a = tokio::net::TcpListener::bind(admin_bind).await?;
    let b = tokio::net::TcpListener::bind(machine_bind).await?;
    tokio::spawn(s.subscribe());
    tokio::try_join!(async { axum::serve(a, management).await }, async {
        axum::serve(b, internal).await
    })?;
    Ok(())
}
