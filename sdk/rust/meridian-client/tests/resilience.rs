use axum::{
    Json, Router,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use meridian_config_client::{Apply, Bootstrap, MeridianClient, SyncHealth};
use meridian_protocol::Request;
use serde_json::{Value, json};
use std::{
    fs,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::task::JoinHandle;

struct Fixture {
    config: Bootstrap,
    server: JoinHandle<()>,
}

impl Fixture {
    async fn serve(api: Router) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let dir = std::env::temp_dir().join(hex::encode(rand::random::<[u8; 16]>()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(&dir).unwrap();
        let file = dir.join("worker.secret");
        let mut options = fs::OpenOptions::new();
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.write(true).create_new(true).open(&file).unwrap();
        fs::write(&file, hex::encode(rand::random::<[u8; 32]>())).unwrap();
        let config = serde_json::from_value(json!({
            "endpoint":endpoint, "deployment":"local-test", "instance":"worker",
            "credential_file":file, "supported":[{"version":"1","digest":"test"}],
            "scope":{"project":"1","application":"1","environment":"1","cluster":"1"}
        }))
        .unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
        Self { config, server }
    }

    async fn start(&self) -> (SyncHealth, JoinHandle<()>) {
        let mut client = MeridianClient::new(self.config.clone(), "test".into())
            .unwrap()
            .with_automatic_rotation();
        client.start().await.unwrap();
        (
            client.health(),
            tokio::spawn(client.watch(|_| Apply::Active)),
        )
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.abort();
        fs::remove_dir_all(self.config.credential_file.parent().unwrap()).unwrap();
    }
}

fn snapshot(req: Request, version: &str) -> Json<Value> {
    Json(json!({
        "scope":req.scope, "deployment":req.deployment, "contract":req.supported[0],
        "version":version, "release_id":version, "mode":"hot", "sets":{}
    }))
}

async fn until(check: impl Fn() -> bool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while !check() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("watch did not converge");
}

#[tokio::test]
async fn busy_wait_does_not_fetch_or_toggle_status_and_recovers() {
    let events = Arc::new(Mutex::new(Vec::<String>::new()));
    let reports = events.clone();
    let gets = events.clone();
    let waits = events.clone();
    let report = move |Json(body): Json<Request>| {
        reports.lock().unwrap().push(body.status);
        async { Json(json!({})) }
    };
    let wait = move || {
        let mut events = waits.lock().unwrap();
        events.push("wait".into());
        let count = events.iter().filter(|s| *s == "wait").count();
        async move {
            match count {
                1 => Err((StatusCode::TOO_MANY_REQUESTS, [("retry-after", "2")])),
                2 => Ok(Json(json!({"changed":true}))),
                _ => std::future::pending().await,
            }
        }
    };
    let get = move |Json(req): Json<Request>| {
        let mut events = gets.lock().unwrap();
        let version = if events.is_empty() { "1" } else { "2" };
        events.push("get".into());
        async move { snapshot(req, version) }
    };
    let fixture = Fixture::serve(
        Router::new()
            .route("/internal/v1/config/report", post(report))
            .route("/internal/v1/config/wait", post(wait))
            .route("/internal/v1/config/get", post(get)),
    )
    .await;
    let (health, watch) = fixture.start().await;
    tokio::time::sleep(Duration::from_millis(1650)).await;
    let early = events.lock().unwrap().clone();
    assert_eq!(early.len(), 3, "{early:?}");
    let status = health.snapshot();
    assert_eq!(status.sync_error, Some("rate_limited"));
    assert_eq!(status.sync_failures, 1);
    assert!(status.healthy);
    until(|| {
        events
            .lock()
            .unwrap()
            .iter()
            .filter(|s| *s == "active")
            .count()
            >= 2
    })
    .await;
    let recovered = health.snapshot();
    assert!(recovered.healthy);
    assert_eq!(recovered.applied.as_deref(), Some("2"));
    assert_eq!(recovered.sync_failures, 0);
    watch.abort();
    let _ = watch.await;
    assert!(!health.snapshot().healthy);
    let all = events.lock().unwrap();
    assert_eq!(all.iter().filter(|s| *s == "get").count(), 2);
    assert!(!all.iter().any(|s| s == "stale"));
}

#[cfg(unix)]
#[tokio::test]
async fn restart_replays_registration_and_confirms_only_the_installed_key() {
    use sha2::{Digest, Sha256};
    const OLD: &str = "1111111111111111";
    const NEW: &str = "2222222222222222";
    let staged = Arc::new(Mutex::new(None::<String>));
    let proposal = staged.clone();
    let first_confirmation = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let report = move |headers: HeaderMap| {
        let key = headers["authorization"]
            .to_str()
            .unwrap()
            .strip_prefix("Bearer ")
            .unwrap();
        let digest = hex::encode(Sha256::digest(key.as_bytes()));
        let registered = staged.lock().unwrap().clone();
        let installed = registered.as_ref() == Some(&format!("{NEW}:{digest}"));
        let fail =
            installed && first_confirmation.swap(false, std::sync::atomic::Ordering::Relaxed);
        async move {
            if fail {
                Err(StatusCode::SERVICE_UNAVAILABLE)
            } else if installed {
                Ok(Json(json!({"key":NEW})))
            } else {
                Ok(Json(
                    json!({"key":OLD, "rotation":NEW, "rotation_staged":registered.is_some()}),
                ))
            }
        }
    };
    let rotate = move |headers: HeaderMap| {
        let value = headers["x-meridian-rotation"].to_str().unwrap().to_owned();
        let previous = proposal.lock().unwrap().replace(value.clone());
        async move {
            match previous {
                None => Err(StatusCode::SERVICE_UNAVAILABLE),
                Some(saved) if saved == value => Ok(Json(json!({"public_id":NEW}))),
                _ => Err(StatusCode::CONFLICT),
            }
        }
    };
    let fixture = Fixture::serve(
        Router::new()
            .route("/internal/v1/config/report", post(report))
            .route("/internal/v1/config/rotate", post(rotate))
            .route(
                "/internal/v1/config/wait",
                post(std::future::pending::<StatusCode>),
            )
            .route(
                "/internal/v1/config/get",
                post(|Json(req)| async move { snapshot(req, "1") }),
            ),
    )
    .await;
    let file = &fixture.config.credential_file;
    let sidecar = file.with_extension("id");
    fs::write(&sidecar, OLD).unwrap();
    let pending = file.with_added_extension(format!("{NEW}.secret"));
    let old = fs::read(file).unwrap();

    let (health, task) = fixture.start().await;
    until(|| health.snapshot().heartbeat_error == Some("unavailable")).await;
    assert_eq!(health.snapshot().rotation_phase, Some("register"));
    task.abort();
    let next = fs::read(&pending).unwrap();
    assert!(old == fs::read(file).unwrap());
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&pending, fs::Permissions::from_mode(0o644)).unwrap();
    let (health, task) = fixture.start().await;
    until(|| health.snapshot().heartbeat_error == Some("credential")).await;
    assert!(old == fs::read(file).unwrap());
    task.abort();

    fs::remove_file(&pending).unwrap();
    let (health, task) = fixture.start().await;
    until(|| health.snapshot().heartbeat_error == Some("missing_pending_credential")).await;
    assert!(!pending.exists() && old == fs::read(file).unwrap());
    task.abort();

    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&pending)
        .unwrap();
    fs::write(&pending, &next).unwrap();
    let (health, task) = fixture.start().await;
    until(|| {
        health.snapshot().rotation_phase == Some("confirm")
            && health.snapshot().heartbeat_failures == 1
    })
    .await;
    task.abort();
    assert!(next == fs::read(file).unwrap() && !pending.exists());
    fs::write(&sidecar, OLD).unwrap();
    let (health, task) = fixture.start().await;
    until(|| health.snapshot().healthy).await;
    assert_eq!(fs::read_to_string(sidecar).unwrap(), NEW);
    task.abort();
}

#[tokio::test]
async fn outage_recovers_without_losing_pending_restart_or_fetching_again() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let reads = Arc::new(AtomicUsize::new(0));
    let gets = reads.clone();
    let attempts = Arc::new(AtomicUsize::new(0));
    let wait = move || {
        let attempt = attempts.fetch_add(1, Ordering::Relaxed);
        async move {
            match attempt {
                0 => Ok(Json(json!({"changed":true}))),
                1 => Err(StatusCode::SERVICE_UNAVAILABLE),
                _ => std::future::pending().await,
            }
        }
    };
    let get = move |Json(req): Json<Request>| {
        let version = gets.fetch_add(1, Ordering::Relaxed) + 1;
        async move { snapshot(req, &version.to_string()) }
    };
    let fixture = Fixture::serve(
        Router::new()
            .route(
                "/internal/v1/config/report",
                post(|| async { Json(json!({})) }),
            )
            .route("/internal/v1/config/wait", post(wait))
            .route(
                "/internal/v1/config/version",
                post(|| async { Json(json!({"changed":false})) }),
            )
            .route("/internal/v1/config/get", post(get)),
    )
    .await;
    let mut client = MeridianClient::new(fixture.config.clone(), "test".into()).unwrap();
    client.start().await.unwrap();
    let health = client.health();
    let task = tokio::spawn(client.watch(|_| Apply::Restart));
    until(|| health.snapshot().sync_error == Some("unavailable")).await;
    assert!(!health.snapshot().healthy);
    until(|| health.snapshot().sync_failures == 0).await;
    let state = health.snapshot();
    assert_eq!(state.status, "pending_restart");
    assert_eq!(state.observed.as_deref(), Some("2"));
    assert_eq!(state.applied.as_deref(), Some("1"));
    assert!(!state.healthy);
    assert_eq!(reads.load(Ordering::Relaxed), 2);
    task.abort();
}

#[tokio::test]
async fn negotiated_wait_validates_inline_snapshot_and_skips_get() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let reads = Arc::new(AtomicUsize::new(0));
    let gets = reads.clone();
    let calls = Arc::new(AtomicUsize::new(0));
    let wait = move |headers: HeaderMap, Json(req): Json<Request>| {
        let attempt = calls.fetch_add(1, Ordering::Relaxed);
        async move {
            if headers
                .get("x-meridian-wait")
                .is_none_or(|v| v != "snapshot-v1")
            {
                return Err(StatusCode::BAD_REQUEST);
            }
            let mut value = snapshot(req, "2").0;
            match attempt {
                0 => value["scope"]["project"] = json!("other"),
                1 => (),
                _ => return std::future::pending().await,
            }
            Ok(Json(json!({"changed":true, "snapshot":value})))
        }
    };
    let get = move |Json(req): Json<Request>| {
        gets.fetch_add(1, Ordering::Relaxed);
        async move { snapshot(req, "1") }
    };
    let fixture = Fixture::serve(
        Router::new()
            .route(
                "/internal/v1/config/report",
                post(|| async { Json(json!({})) }),
            )
            .route("/internal/v1/config/wait", post(wait))
            .route("/internal/v1/config/get", post(get)),
    )
    .await;
    let (health, task) = fixture.start().await;
    until(|| health.snapshot().sync_failures > 0).await;
    let denied = health.snapshot();
    assert_eq!(denied.sync_error, Some("incompatible"));
    assert_eq!(denied.applied.as_deref(), Some("1"));
    until(|| health.snapshot().applied.as_deref() == Some("2")).await;
    assert!(health.snapshot().healthy);
    assert_eq!(reads.load(Ordering::Relaxed), 1);
    task.abort();
}

#[tokio::test]
async fn first_transient_error_keeps_health_and_checks_version_before_waiting_again() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let waits = Arc::new(AtomicUsize::new(0));
    let count = waits.clone();
    let wait = move || {
        let first = count.fetch_add(1, Ordering::Relaxed) == 0;
        async move {
            if first {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                std::future::pending().await
            }
        }
    };
    let fixture = Fixture::serve(
        Router::new()
            .route(
                "/internal/v1/config/report",
                post(|| async { Json(json!({})) }),
            )
            .route("/internal/v1/config/wait", post(wait))
            .route(
                "/internal/v1/config/version",
                post(|| async { Json(json!({"changed":true})) }),
            )
            .route(
                "/internal/v1/config/get",
                post(|Json(req): Json<Request>| async move {
                    let version = if req.observed.is_none() { "1" } else { "2" };
                    snapshot(req, version)
                }),
            ),
    )
    .await;
    let (health, task) = fixture.start().await;
    until(|| {
        let s = health.snapshot();
        s.sync_failures == 1 && s.last_heartbeat_secs_ago.is_some()
    })
    .await;
    let first = health.snapshot();
    assert_eq!(first.sync_error, Some("unavailable"));
    assert_eq!(first.status, "active");
    assert!(first.healthy);
    until(|| waits.load(Ordering::Relaxed) == 2).await;
    let recovered = health.snapshot();
    assert_eq!(recovered.applied.as_deref(), Some("2"));
    assert_eq!(recovered.sync_failures, 0);
    assert!(recovered.healthy);
    task.abort();
}

#[tokio::test]
async fn consecutive_failures_mark_stale_then_recover_without_another_snapshot() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let reads = Arc::new(AtomicUsize::new(0));
    let gets = reads.clone();
    let versions = Arc::new(AtomicUsize::new(0));
    let probes = versions.clone();
    let fixture = Fixture::serve(
        Router::new()
            .route(
                "/internal/v1/config/get",
                post(move |Json(req)| {
                    gets.fetch_add(1, Ordering::Relaxed);
                    async move { snapshot(req, "1") }
                }),
            )
            .route(
                "/internal/v1/config/report",
                post(|| async { Json(json!({})) }),
            )
            .route(
                "/internal/v1/config/wait",
                post(move || {
                    let first = versions.load(Ordering::Relaxed) == 0;
                    async move {
                        if first {
                            StatusCode::SERVICE_UNAVAILABLE
                        } else {
                            std::future::pending().await
                        }
                    }
                }),
            )
            .route(
                "/internal/v1/config/version",
                post(move || {
                    let first = probes.fetch_add(1, Ordering::Relaxed) == 0;
                    async move {
                        if first {
                            Err(StatusCode::SERVICE_UNAVAILABLE)
                        } else {
                            Ok(Json(json!({"changed":false})))
                        }
                    }
                }),
            ),
    )
    .await;
    let (health, task) = fixture.start().await;
    until(|| health.snapshot().sync_failures >= 2).await;
    let outage = health.snapshot();
    assert_eq!(outage.status, "stale");
    assert!(!outage.healthy);
    until(|| health.snapshot().healthy).await;
    assert_eq!(health.snapshot().status, "active");
    assert_eq!(reads.load(Ordering::Relaxed), 1);
    task.abort();
}
