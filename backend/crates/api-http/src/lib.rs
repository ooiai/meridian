mod browser;
mod terminal;
mod tls;

use anyhow::{Context, Result, ensure};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use browser::Operation;
use meridian_infra::{
    Service,
    crypto::{Password as PasswordInput, token},
    now,
};
use meridian_protocol::Request;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tokio::sync::watch;

#[derive(Clone)]
struct Admin {
    terminals: Arc<terminal::Hub>,
    stop: watch::Receiver<()>,
    service: Service,
    origin: String,
    slider_enabled: bool,
    logins: Arc<Mutex<(u64, u32)>>,
    password_slots: Arc<tokio::sync::Semaphore>,
}
fn response(result: Result<Value>) -> Response {
    let mut res = match result {
        Ok(v) => Json(v).into_response(),
        Err(err) => {
            let key = err.to_string();
            let (status, code) = match key.as_str() {
                "terminal_key_changed" => (409, "terminal_key_changed"),
                "project_frozen" => (423, "project_frozen"),
                "slider_invalid"
                | "plan_invalid"
                | "canary_targets"
                | "canary_wait"
                | "schedule_time"
                | "review_comment"
                | "renewal_interval"
                | "resource_in_use"
                | "self_review"
                | "inventory_missing"
                | "inventory_expired"
                | "config_size"
                | "grant_read_required"
                | "grant_publish_required"
                | "no_active_channel"
                | "channel_in_use"
                | "channel_limit"
                | "rule_limit"
                | "duplicate_name"
                | "required_set"
                | "required_field"
                | "field_invalid"
                | "field_dependency"
                | "set_size" => (422, key.as_str()),
                "import required" => (422, "import_required"),
                "protected" => (422, "protected"),
                "unauthorized" => (401, "unauthorized"),
                "forbidden" => (403, "forbidden"),
                "conflict" => (409, "conflict"),
                "wrong_password" => (422, "wrong_password"),
                "recent_login" => (428, "recent_login"),
                "unpublished" => (409, "unpublished"),
                "incompatible" => (422, "incompatible"),
                "busy" => (429, "busy"),
                "docker_profile" => (422, "docker_profile"),
                "ssh_unreachable" | "ssh_changed" | "ssh_auth" | "ssh_key" | "ssh_endpoint"
                | "ssh_pty" | "ssh_shell" | "ssh_timeout" => (422, key.as_str()),
                "docker_duplicate" => (409, "docker_duplicate"),
                "docker_unavailable" => (502, "docker_unavailable"),
                "unchanged" => (422, "unchanged"),
                _ if meridian_infra::unavailable(&err) => (503, "unavailable"),
                _ => (422, "invalid"),
            };
            let trace = token();
            let mut body =
                json!({"error_key":format!("errors.biz.meridian.{code}"),"trace_id":trace});
            if let Some(problem) = err.downcast_ref::<meridian_domain::ConfigProblem>() {
                body["field"] = json!(problem.1);
            }
            eprintln!("request failed {trace} {code}");
            (StatusCode::from_u16(status).unwrap(), Json(body)).into_response()
        }
    };
    if res.status() == StatusCode::TOO_MANY_REQUESTS {
        res.headers_mut()
            .insert(header::RETRY_AFTER, "3".parse().unwrap());
    }
    res.headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    res
}
fn value<'a>(h: &'a HeaderMap, k: &str) -> &'a str {
    h.get(k).and_then(|v| v.to_str().ok()).unwrap_or_default()
}
fn session_cookie(h: &HeaderMap) -> Result<&str> {
    value(h, "cookie")
        .split(';')
        .find_map(|p| p.trim().strip_prefix("meridian_session="))
        .context("unauthorized")
}
async fn admin(
    State(a): State<Admin>,
    Extension(op): Extension<Operation>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Response {
    use Operation::*;
    let mut set = None;
    let s = &a.service;
    let ans = async {
        ensure!(value(&h, "origin") == a.origin, "forbidden");
        if op == Slider {
            ensure!(a.slider_enabled, "forbidden");
        }
        if matches!(op, SignIn | Start | Verify | Password | Slider) {
            let mut meter = a.logins.lock().unwrap();
            if meter.0 != now() / 60 {
                *meter = (now() / 60, 0)
            }
            meter.1 += 1;
            ensure!(meter.1 <= 60, "busy")
        }
        if op == Providers {
            return Ok(json!({
                "sso": s.sso_enabled(),
                "slider": a.slider_enabled,
                "password_key": s.login_password_key().await?,
            }));
        }
        if op == Slider {
            return s.slider(&v).await;
        }
        if a.slider_enabled && matches!(op, Start | SignIn) {
            let login = if op == Start && v.get("login").is_none() {
                ""
            } else {
                v["login"].as_str().context("invalid")?
            };
            s.consume_slider(login, &v["proof"]).await?;
        }
        if op == Start {
            let (browser, url) = s.begin_sso(&a.origin).await?;
            set = Some((browser, 300));
            return Ok(json!({"url":url}));
        }
        if op == SignIn {
            let _permit = a.password_slots.try_acquire().context("busy")?;
            let (cookie, csrf) = s
                .login(
                    v["login"].as_str().context("invalid")?,
                    PasswordInput::read(&v["password"])?,
                )
                .await?;
            set = Some((cookie, 28800));
            return Ok(json!({"csrf":csrf}));
        }
        let session = session_cookie(&h)?;
        let uid = s.session(session).await?;
        let csrf = s.csrf(session);
        if op == Session {
            let mut data = s.catalog(uid).await?;
            data["csrf"] = json!(csrf);
            return Ok(data);
        }
        ensure!(csrf == value(&h, "x-csrf-token"), "forbidden");
        if matches!(
            op,
            Backup
                | Terminal
                | Ssh
                | DockerHost
                | DockerAction
                | ComposeAction
                | Reorder
                | Cancel
                | Provision
                | Revoke
                | Member
                | Manage
                | Register
                | Enrollment
                | Rotate
                | CancelRotation
                | Resource
                | Template
                | Renewal
                | Incident
                | Notify
        ) {
            ensure!(s.recent_login(session).await?, "recent_login");
        }
        let action = op.path().rsplit('/').next().unwrap();
        match op {
            Verify | Password => {
                let _permit = a.password_slots.try_acquire().context("busy")?;
                let next = if op == Password {
                    Some(PasswordInput::read(&v["password"])?)
                } else {
                    None
                };
                s.verify_identity(uid, session, PasswordInput::read(&v["current"])?, next)
                    .await
            }
            Manage => {
                let _permit = a.password_slots.try_acquire().context("busy")?;
                s.manage_member(uid, &v).await
            }
            Operations | Backup => s.operations(uid, &v, op == Backup).await,
            Compose | ComposeAction => s.compose(uid, &v, op == ComposeAction).await,
            Servers => {
                let mut data = s.servers(uid, &v).await?;
                if data.get("hosts").is_some() {
                    data["terminal_key"] = json!(hex::encode(&a.terminals.identity.public));
                }
                Ok(data)
            }
            Terminal => a.terminals.issue(s, uid, session, &v).await,
            Ssh => s.ssh_action(uid, &v).await,
            DockerHost => s.docker_host(uid, &v).await,
            Docker | DockerAction => s.docker(uid, &v, op == DockerAction).await,
            Notifications => s.notifications(uid, &v, false).await,
            Resource => s.resource(uid, &v).await,
            Template => s.access_template(uid, &v).await,
            Renewal => s.renewal(uid, &v).await,
            Incident | Alerts => s.alerts(uid, &v, op == Incident).await,
            Sync => s.compare_environments(uid, &v).await,
            Notify => s.notifications(uid, &v, true).await,
            CancelRotation => s.cancel_rotation(uid, &v).await,
            Member => {
                ensure!(
                    v.as_object().is_some_and(|fields| fields.len() == 2),
                    "invalid"
                );
                let _permit = a.password_slots.try_acquire().context("busy")?;
                s.create_member(
                    uid,
                    v["login"].as_str().context("invalid")?,
                    PasswordInput::read(&v["password"])?,
                )
                .await
            }
            Rotate => s.request_rotation(uid, &v).await,
            Enrollment => s.enrollment_token(uid, &v).await,
            Register => s.register_client(uid, &v).await,
            Directory => s.directory(uid).await,
            AccountActivity => s.account_activity(uid, &v).await,
            Provision if v["op"] == "batch-grant" => s.batch_grant(uid, &v).await,
            Provision => {
                if matches!(v["op"].as_str(), Some("freeze" | "unfreeze")) {
                    ensure!(
                        v["project_id"].is_string() && v["expected_epoch"].is_string(),
                        "invalid"
                    );
                }
                if v["op"] == "grant" {
                    ensure!(v["hours"].is_i64(), "invalid");
                }
                ensure!(
                    matches!(
                        v["op"].as_str(),
                        Some("create" | "grant" | "freeze" | "unfreeze")
                    ),
                    "forbidden"
                );
                s.provision(uid, &v).await
            }
            Revoke => {
                ensure!(v["op"] == "revoke", "forbidden");
                s.credential(uid, &v).await
            }
            Logout => {
                s.logout(session).await?;
                set = Some((String::new(), 0));
                Ok(json!({}))
            }
            Schema | Current | History | Compare | Audit | Instances | Clients => {
                s.read(uid, &v, action).await
            }
            Reorder => s.reorder(uid, &v).await,
            Draft => s.draft(uid, session, &v).await,
            Preview | Publish | Activate | Cancel => s.change(uid, &v, action, false).await,
            Session | Providers | Slider | Start | SignIn => {
                unreachable!("handled before CSRF check")
            }
        }
    }
    .await;
    if ans.is_ok() && matches!(op, Logout | Password | Manage | Member | Ssh | DockerHost) {
        a.terminals.changed.send_replace(());
    }
    let mut res = response(ans);
    if let Some((cookie, age)) = set {
        let secure = if a.origin.starts_with("https://") {
            "; Secure"
        } else {
            ""
        };
        let jar = if op == Start {
            "meridian_sso"
        } else {
            "meridian_session"
        };
        let same = if op == Start { "Lax" } else { "Strict" };
        res.headers_mut().insert(
            header::SET_COOKIE,
            format!("{jar}={cookie}; HttpOnly; SameSite={same}; Path=/; Max-Age={age}{secure}")
                .parse()
                .unwrap(),
        );
    }
    res
}
async fn callback(
    State(a): State<Admin>,
    h: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Response {
    let session = async {
        let browser = value(&h, "cookie")
            .split(';')
            .find_map(|p| p.trim().strip_prefix("meridian_sso="))
            .context("forbidden")?;
        a.service
            .finish_sso(
                &a.origin,
                q.get("state").context("state")?,
                browser,
                q.get("code").context("code")?,
            )
            .await
    }
    .await;
    let mut res = StatusCode::SEE_OTHER.into_response();
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert(
        header::LOCATION,
        if session.is_ok() { "/" } else { "/?sso=failed" }
            .parse()
            .unwrap(),
    );
    let secure = if a.origin.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    headers.append(
        header::SET_COOKIE,
        format!("meridian_sso=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0{secure}")
            .parse()
            .unwrap(),
    );
    if let Ok(cookie) = session {
        headers.append(header::SET_COOKIE,format!("meridian_session={cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800{secure}").parse().unwrap());
    }
    res
}

async fn metrics(State(a): State<Admin>, h: HeaderMap) -> Response {
    if !a.service.metrics_allowed(value(&h, "authorization")) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    (
        [
            (
                header::CONTENT_TYPE,
                "text/plain; version=0.0.4; charset=utf-8",
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        a.service.metrics().await,
    )
        .into_response()
}

async fn agent_binary(State(s): State<Service>, h: HeaderMap) -> Response {
    let ticket = value(&h, "authorization")
        .strip_prefix("Bearer ")
        .unwrap_or_default();
    if !matches!(s.valid_invitation(ticket).await, Ok(true)) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    // Serve the running release, even if the on-disk executable was replaced.
    match tokio::fs::read("/proc/self/exe").await {
        Ok(bytes) => ([(header::CACHE_CONTROL, "no-store")], bytes).into_response(),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

async fn compose_agent(
    State(s): State<Service>,
    Path(op): Path<String>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Response {
    let token = value(&h, "authorization")
        .strip_prefix("Bearer ")
        .unwrap_or_default();
    response(s.compose_agent(token, &op, &v).await)
}

async fn enroll(State(s): State<Service>, h: HeaderMap, Json(v): Json<Value>) -> Response {
    let Some(token) = value(&h, "authorization").strip_prefix("Bearer ") else {
        return response(Err(anyhow::anyhow!("unauthorized")));
    };
    response(s.enroll(token, &v).await)
}

async fn machine(
    Extension(mut shutdown): Extension<watch::Receiver<()>>,
    State(s): State<Service>,
    Path(op): Path<String>,
    h: HeaderMap,
    Json(req): Json<Request>,
) -> Response {
    let Some(secret) = value(&h, "authorization").strip_prefix("Bearer ") else {
        return response(Err(anyhow::anyhow!("unauthorized")));
    };
    let request = s.machine(
        req,
        secret,
        &op,
        value(&h, "x-meridian-fields") == "dynamic",
        value(&h, "x-meridian-rotation"),
        value(&h, "x-meridian-wait") == "snapshot-v1",
    );
    tokio::select! {
        result = request => response(result),
        _ = shutdown.changed(), if op == "wait" => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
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
    slider_enabled: bool,
    shutdown: watch::Receiver<()>,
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
    let mut management = Router::new();
    for &op in Operation::ALL {
        management = management.route(op.path(), post(admin).layer(Extension(op)));
    }
    let management = management
        .route(Operation::Terminal.path(), get(terminal::upgrade))
        .route(browser::CALLBACK, get(callback))
        .route("/metrics", get(metrics))
        .layer(DefaultBodyLimit::max(1200000))
        .with_state(Admin {
            terminals: Default::default(),
            stop: shutdown.clone(),
            service: s.clone(),
            origin,
            slider_enabled,
            logins: Default::default(),
            password_slots: Arc::new(tokio::sync::Semaphore::new(4)),
        })
        .merge(health.clone());
    let internal = Router::new()
        .route("/internal/v1/config/enroll", post(enroll))
        .route(
            "/internal/v1/config/{op}",
            post(machine).layer(Extension(shutdown.clone())),
        )
        .layer(DefaultBodyLimit::max(16384))
        .route(
            "/internal/v1/compose/install",
            get(|| async { include_str!("install.sh") }),
        )
        .route("/internal/v1/compose/binary", post(agent_binary))
        .route(
            "/internal/v1/compose/{op}",
            post(compose_agent).layer(DefaultBodyLimit::max(1200000)),
        )
        .with_state(s.clone())
        .merge(health);
    let b = tokio::net::TcpListener::bind(machine_bind).await?;
    tokio::spawn(s.subscribe());
    let drain = |mut stop: watch::Receiver<()>| async move {
        let _ = stop.changed().await;
    };
    let machine = axum::serve(b, internal.clone()).with_graceful_shutdown(drain(shutdown.clone()));
    if let Some(dir) = std::env::var_os("MERIDIAN_TLS_DIR") {
        let dir = std::path::Path::new(&dir);
        let tls = tls::Mutual::bind(dir, "admin", "0.0.0.0:7621").await?;
        let edge = tls::Mutual::bind(dir, "agent", "0.0.0.0:7622").await?;
        // The gateway certificate does not grant access to SDK routes.
        let agent = internal.layer(axum::middleware::from_fn(
            |req: axum::extract::Request, next: axum::middleware::Next| async move {
                match req.uri().path() {
                    "/internal/v1/compose/install"
                    | "/internal/v1/compose/binary"
                    | "/internal/v1/compose/register"
                    | "/internal/v1/compose/next"
                    | "/internal/v1/compose/finish" => next.run(req).await,
                    _ => StatusCode::NOT_FOUND.into_response(),
                }
            },
        ));
        let secure =
            axum::serve(tls, management.clone()).with_graceful_shutdown(drain(shutdown.clone()));
        let gateway = axum::serve(edge, agent).with_graceful_shutdown(drain(shutdown.clone()));
        // Only the disposable test harness needs direct HTTP in Docker.
        let legacy = async move {
            if std::env::var("MERIDIAN_TEST_HTTP").as_deref() == Ok("1") {
                let listener = tokio::net::TcpListener::bind(admin_bind).await?;
                axum::serve(listener, management)
                    .with_graceful_shutdown(drain(shutdown))
                    .await?;
            }
            Ok::<_, std::io::Error>(())
        };
        tokio::try_join!(
            secure.into_future(),
            gateway.into_future(),
            machine.into_future(),
            legacy
        )?;
    } else {
        let listener = tokio::net::TcpListener::bind(admin_bind).await?;
        let admin = axum::serve(listener, management).with_graceful_shutdown(drain(shutdown));
        tokio::try_join!(admin.into_future(), machine.into_future())?;
    }
    Ok(())
}

#[test]
fn rate_limit_includes_retry_delay_only_when_busy() {
    let busy = response(Err(anyhow::anyhow!("busy")));
    assert_eq!(busy.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(busy.headers()[header::RETRY_AFTER], "3");
    assert!(
        !response(Err(anyhow::anyhow!("unauthorized")))
            .headers()
            .contains_key(header::RETRY_AFTER)
    );
}
