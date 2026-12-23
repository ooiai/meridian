use axum::{Json, Router, http::HeaderMap, routing::post};
use meridian_config_client::{Enrollment, MeridianClient};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    sync::Arc,
    sync::atomic::{AtomicUsize, Ordering},
};

#[tokio::test]
async fn enrollment_is_private_persistent_and_scoped() {
    let addr = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", addr.local_addr().unwrap());
    let dir = std::env::temp_dir().join(hex::encode(rand::random::<[u8; 16]>()));
    fs::create_dir(&dir).unwrap();
    let token = format!("mrj_{}", hex::encode(rand::random::<[u8; 32]>()));
    let token_file = dir.join("token");
    fs::write(&token_file, &token).unwrap();
    let config: Enrollment = serde_json::from_value(json!({
        "endpoint":origin,"deployment":"test","scope":{"project":"1","environment":"1","application":"1","cluster":"2"},
        "contract":{"version":"2","digest":"test"},"token_file":token_file,"state_dir":dir.join("state")
    })).unwrap();
    let count = Arc::new(AtomicUsize::new(0));
    let calls = count.clone();
    let state = config.state_dir.clone();
    let app = Router::new().route(
        "/internal/v1/config/enroll",
        post(move |headers: HeaderMap, Json(v): Json<Value>| async move {
            calls.fetch_add(1, Ordering::SeqCst);
            let secret = fs::read_to_string(state.join("pending.secret")).unwrap();
            assert!(headers["authorization"] == format!("Bearer {token}"));
            assert!(!v.to_string().contains(&secret) && !v.to_string().contains(&token));
            assert!(v["digest"] == hex::encode(Sha256::digest(secret)));
            Json(json!({"public_id":"0123456789abcdef"}))
        }),
    );
    let app = app.route(
        "/internal/v1/config/get",
        post(|Json(v): Json<Value>| async move {
            Json(
                json!({"scope":v["scope"],"deployment":v["deployment"],"contract":v["supported"][0],
              "release_id":"1","version":"1","mode":"hot","sets":{}}),
            )
        }),
    );
    let server = tokio::spawn(async move { axum::serve(addr, app).await.unwrap() });
    let connect = |p| MeridianClient::enroll(p, "test".to_string());
    let client = connect(config.clone()).await.unwrap();
    let instance = client.bootstrap().instance.clone();
    let key = client.bootstrap().credential_file.clone();
    assert!(connect(config.clone()).await.is_err());
    drop(client);
    fs::remove_file(token_file).unwrap();
    let restarted = connect(config.clone()).await.unwrap();
    assert_eq!(restarted.bootstrap().instance, instance);
    drop(restarted);
    // Simulate committed enrollment with a lost response and an expired invitation.
    fs::rename(&key, config.state_dir.join("pending.secret")).unwrap();
    fs::remove_file(key.with_extension("id")).unwrap();
    let recovered = connect(config.clone()).await.unwrap();
    assert_eq!(recovered.bootstrap().instance, instance);
    assert!(key.is_file());
    drop(recovered);
    let mut other = config.clone();
    other.scope.project = "3".into();
    assert!(connect(other).await.is_err());
    fs::remove_file(key).unwrap();
    assert!(connect(config).await.is_err());
    assert_eq!(count.load(Ordering::SeqCst), 1);
    server.abort();
    fs::remove_dir_all(dir).unwrap();
}
