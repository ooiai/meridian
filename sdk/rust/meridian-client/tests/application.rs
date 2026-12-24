use meridian_config_client::application;
use meridian_config_client_derive::MeridianConfig;
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;

#[derive(Deserialize, MeridianConfig)]
struct App {
    #[serde(rename = "worker-pool")]
    worker: Worker,
    request_timeout: Option<u64>,
}

#[derive(Deserialize, MeridianConfig)]
#[meridian(hot_type = Updates, target = Runtime)]
struct Worker {
    #[meridian(deployment, overridable, min = 1)]
    port: u16,
    #[meridian(hot, group = "live", format = "header")]
    label: Option<String>,
}

#[derive(Clone)]
struct Runtime {
    port: u16,
    label: Option<String>,
}

fn validate(cfg: &App) -> anyhow::Result<()> {
    anyhow::ensure!(cfg.request_timeout != Some(0), "invalid timeout");
    Ok(())
}

#[test]
fn one_declaration_drives_import_roundtrip_and_updates() {
    let app = application!(App, validate);
    let mut input = json!({"worker-pool":{"port":1234,"label":"A"}});
    let old = app.import(input.clone()).unwrap();
    assert_eq!(old["deployment"], json!({"worker-pool":{"port":1234}}));
    assert!(!old["schema"].to_string().contains('$'));
    assert!(old["sets"].get("root").is_none());
    input["request_timeout"] = json!(60);
    let doc = app.import(input.clone()).unwrap();
    assert_eq!(doc["sets"]["root"]["request_timeout"], 60);
    assert_eq!(
        doc["schema"]["root"]["fields"]["request_timeout"]["optional"],
        true
    );
    let owned = app.schema.project(&doc["sets"]).unwrap();
    let raw = app.schema.assemble(&owned);
    assert_eq!(raw, input);
    let cfg: App = serde_json::from_value(raw).unwrap();
    let initial = Arc::new(Runtime::from(&cfg.worker));
    let mut running = initial.clone();
    let headers = |label: &str| Updates {
        label: Some(label.to_owned()),
    };
    assert!(!headers("A").apply(&mut running));
    assert!(Arc::ptr_eq(&running, &initial));
    assert!(headers("B").apply(&mut running));
    assert_eq!(initial.label.as_deref(), Some("A"));
    assert_eq!(running.label.as_deref(), Some("B"));
    assert_eq!(running.port, 1234);
    input["request_timeout"] = json!(0);
    assert!(app.import(input).is_err());
}

#[tokio::test]
async fn command_is_private_exclusive_and_validates_before_writing() {
    let app = application!(App);
    let dir = std::env::temp_dir().join(format!("meridian-import-{}", rand::random::<u64>()));
    std::fs::create_dir(&dir).unwrap();
    let src = dir.join("example.yml");
    let dst = dir.join("bundle.json");
    let args = || {
        [
            "meridian-import".into(),
            src.clone().into_os_string(),
            dst.clone().into_os_string(),
        ]
        .into_iter()
    };
    std::fs::write(&src, "worker-pool: { port: 0 }").unwrap();
    assert!(app.command(args()).await.is_err());
    assert!(!dst.exists());
    std::fs::write(&src, "worker-pool: { port: 42 }").unwrap();
    assert!(app.command(args()).await.unwrap());
    assert!(app.command(args()).await.is_err());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(dst.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[derive(Deserialize, MeridianConfig)]
struct LegacyApp {
    #[meridian(legacy = OldLocation)]
    storage_node: Location,
    limit: Option<u32>,
}

#[derive(Deserialize, serde::Serialize, MeridianConfig)]
#[serde(deny_unknown_fields)]
struct Location {
    #[serde(alias = "old_port")]
    #[meridian(restart, min = 1)]
    port: u16,
}

#[derive(MeridianConfig)]
#[allow(dead_code)]
struct OldLocation {
    #[meridian(restart, min = 1, max = 1024)]
    old_port: u16,
}

#[test]
fn legacy_input_preserves_binding_and_only_publishes_current_fields() {
    use sha2::{Digest, Sha256};
    let app = application!(LegacyApp);
    let input = json!({"storage_node":{"old_port":80}});
    let doc = app.import(input.clone()).unwrap();
    assert_eq!(
        doc["resources_sha256"],
        hex::encode(Sha256::digest(serde_json::to_vec(&input).unwrap()))
    );
    assert_eq!(doc["sets"]["storage-node"], json!({"port":80}));
    assert!(!doc["schema"].to_string().contains("old_port"));
    assert_eq!(
        app.schema.to_sets(&input).unwrap()["storage-node"],
        json!({"port":80})
    );
    let mut wire = doc["sets"].clone();
    wire["storage-node"] = json!({"old_port":80,"future":true});
    let first = app.schema.project(&wire).unwrap();
    assert_eq!(first, doc["sets"]);
    wire["root"]["limit"] = json!(42);
    let updated = app.schema.project(&wire).unwrap();
    assert!(app.schema.same_restart_fields(&first, &updated));
    let decoded: LegacyApp = serde_json::from_value(app.schema.assemble(&updated)).unwrap();
    assert_eq!(decoded.storage_node.port, 80);
    assert_eq!(decoded.limit, Some(42));
    for bad in [
        json!({"old_port":0}),
        json!({"old_port":1025}),
        json!({"old_port":80,"port":80}),
        json!({"old_port":"invalid"}),
    ] {
        assert!(app.import(json!({"storage_node":bad})).is_err());
        wire["storage-node"] = bad;
        assert!(app.schema.project(&wire).is_err());
    }
    assert!(
        app.import(json!({"storage_node":{"old_port":80,"typo":true}}))
            .is_err()
    );
}
