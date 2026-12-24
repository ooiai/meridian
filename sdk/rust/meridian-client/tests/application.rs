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
