use axum::{
    Json, Router,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use meridian_config_client::{Apply, Bootstrap, MeridianClient};
use meridian_protocol::Request;
use serde_json::json;
use std::{
    fs,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

#[tokio::test]
async fn watch_follows_two_handoffs_then_stops_on_revocation() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let random = || hex::encode(rand::random::<[u8; 32]>());
    let file = std::env::temp_dir().join(random());
    fs::File::create_new(&file).unwrap();
    fs::write(&file, random()).unwrap();
    let count = Arc::new(AtomicUsize::new(0));
    let calls = count.clone();
    let slot = file.clone();
    let wait = move |headers: HeaderMap| {
        let attempt = calls.fetch_add(1, Ordering::Relaxed);
        let current = fs::read_to_string(&slot).unwrap();
        let valid = headers["authorization"] == format!("Bearer {current}");
        // Complete a handoff while each of the first two waits is in flight.
        if valid && attempt < 2 {
            fs::write(&slot, random()).unwrap();
        }
        async move {
            if !valid {
                return Err(StatusCode::UNAUTHORIZED);
            }
            match attempt {
                0 => Err(StatusCode::UNAUTHORIZED),
                1 => Err(StatusCode::FORBIDDEN),
                2 => Ok(Json(json!({"changed":false}))), // A timeout must not fetch a snapshot.
                3 => Ok(Json(json!({"changed":true}))),
                _ => Err(StatusCode::UNAUTHORIZED), // Current credential actually revoked.
            }
        }
    };
    let gets = Arc::new(AtomicUsize::new(0));
    let fetches = gets.clone();
    let checks = Arc::new(AtomicUsize::new(0));
    let verified = checks.clone();
    let current_key = file.clone();
    let attempts = count.clone();
    let app = Router::new()
        .route("/internal/v1/config/wait", post(wait))
        .route(
            "/internal/v1/config/version",
            post(move |headers: HeaderMap, Json(req): Json<Request>| {
                // A second blocking wait would exceed the 45s freshness budget.
                let index = verified.fetch_add(1, Ordering::Relaxed);
                assert_eq!(attempts.load(Ordering::Relaxed), index + 1);
                let key = fs::read_to_string(&current_key).unwrap();
                assert!(headers["authorization"] == format!("Bearer {key}"));
                assert_eq!(req.observed.as_deref(), Some("1"));
                async { Json(json!({"changed":false, "version":"1"})) }
            }),
        )
        .route(
            "/internal/v1/config/report",
            post(|| async { Json(json!({})) }),
        )
        .route(
            "/internal/v1/config/get",
            post(move |Json(req): Json<Request>| {
                fetches.fetch_add(1, Ordering::Relaxed);
                async move {
                    let version = if req.observed.is_none() { "1" } else { "2" };
                    Json(json!({
                        "scope":req.scope, "deployment":req.deployment, "contract":req.supported[0],
                        "release_id":version, "version":version, "mode":"hot", "sets":{}
                    }))
                }
            }),
        );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let cfg: Bootstrap = serde_json::from_value(json!({
        "endpoint":endpoint, "deployment":"local-test", "instance":"worker",
        "scope":{"project":"1","environment":"1","application":"1","cluster":"1"},
        "supported":[{"version":"1","digest":"test"}], "credential_file":file
    }))
    .unwrap();
    let mut client = MeridianClient::new(cfg, "test".into()).unwrap();
    let applied = Arc::new(AtomicUsize::new(0));
    let updates = applied.clone();
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        assert_eq!(client.start().await.unwrap().version, "1");
        client
            .watch(move |snap| {
                assert_eq!(snap.version, "2");
                updates.fetch_add(1, Ordering::Relaxed);
                Apply::Active
            })
            .await;
    })
    .await;
    server.abort();
    fs::remove_file(file).unwrap();
    result.expect("watch must exit on revocation");
    assert_eq!(checks.load(Ordering::Relaxed), 2);
    assert_eq!(applied.load(Ordering::Relaxed), 1);
    assert_eq!(count.load(Ordering::Relaxed), 5);
    assert_eq!(gets.load(Ordering::Relaxed), 2); // Startup and the changed version only.
}
