use meridian_config_client_derive::MeridianConfig;
use serde::Deserialize;
use serde_json::json;

#[allow(dead_code)]
#[derive(Deserialize, MeridianConfig)]
struct Worker {
    #[meridian(restart, min = 1, max = 10)]
    concurrency: usize,
    #[meridian(secret)]
    token: Option<String>,
    #[meridian(hot, optional)]
    #[serde(rename = "send-mail", default)]
    send_mail: bool,
}
#[allow(dead_code)]
#[derive(Deserialize, MeridianConfig)]
struct Config {
    #[serde(rename = "worker-pool")]
    #[meridian(section)]
    worker: Worker,
}

#[test]
fn fields_follow_types_paths_and_policies() {
    let fields = Config::meridian_fields();
    assert_eq!(
        fields,
        vec![
            (
                "worker-pool.concurrency".into(),
                json!({"kind":"integer","mode":"restart","access":"managed","min":1,"max":10})
            ),
            (
                "worker-pool.token".into(),
                json!({"kind":"string","mode":"coordinated","access":"secret","nullable":true})
            ),
            (
                "worker-pool.send-mail".into(),
                json!({"kind":"boolean","mode":"hot","editable":true,"optional":true})
            ),
        ]
    );
}

#[allow(dead_code)]
#[derive(MeridianConfig)]
struct Delivery {
    #[meridian(managed, choices = ["one", "two"], cases(one = ["endpoint"], two = ["key"]))]
    provider: String,
    #[meridian(secret, min = 1)]
    key: Option<String>,
    #[meridian(managed, nullable, format = "endpoint", requires = ["provider"])]
    endpoint: String,
}

#[test]
fn provider_dependencies_do_not_expose_secrets() {
    let fields = Delivery::meridian_fields();
    assert_eq!(fields[0].1["cases"]["two"], json!(["key"]));
    assert_eq!(fields[1].1["access"], "secret");
    assert_eq!(fields[2].1["requires"], json!(["provider"]));
}

#[test]
fn integer_bounds_keep_wire_precision() {
    #[allow(dead_code)]
    #[derive(MeridianConfig)]
    struct Limits {
        #[meridian(restart, min = 1, max = 9007199254740991)]
        maximum: u64,
    }
    assert_eq!(Limits::meridian_fields()[0].1["max"], 9007199254740991_i64);
}

#[test]
fn generated_hot_type_contains_only_live_fields_and_preserves_serde_names() {
    #[allow(dead_code)]
    #[derive(MeridianConfig, Deserialize)]
    #[meridian(hot_type = Live)]
    struct Service {
        #[meridian(secret)]
        password: String,
        #[meridian(restart, overridable)]
        port: u16,
        #[serde(rename = "display-name")]
        #[meridian(hot, group = "labels")]
        name: Option<String>,
    }
    let live: Live = serde_json::from_value(json!({"display-name":"new"})).unwrap();
    assert_eq!(live.name.as_deref(), Some("new"));
    assert!(serde_json::from_value::<Live>(json!({"password":"x"})).is_err());
    assert!(serde_json::from_value::<Live>(json!({"display-name":42})).is_err());
}

#[test]
fn ordinary_fields_and_groups_need_no_annotations() {
    #[allow(dead_code)]
    #[derive(Deserialize, MeridianConfig)]
    struct Limits {
        request_timeout: u64,
        label: Option<String>,
        #[serde(default)]
        enabled: bool,
        #[meridian(min = 1)]
        retries: u16,
        #[meridian(secret)]
        password: String,
    }
    #[allow(dead_code)]
    #[derive(Deserialize, MeridianConfig)]
    struct App {
        #[serde(rename = "query-limits")]
        limits: Limits,
    }
    let rules = App::meridian_fields();
    assert_eq!(rules[0].0, "query-limits.request_timeout");
    for (_, rule) in &rules[..4] {
        assert_eq!(rule["mode"], "hot");
        assert_eq!(rule["editable"], true);
        assert!(rule.get("access").is_none());
    }
    assert_eq!(rules[1].1["optional"], true);
    assert_eq!(rules[1].1["nullable"], true);
    assert_eq!(rules[2].1["optional"], true);
    assert_eq!(rules[3].1["min"], 1);
    assert_eq!(rules[4].1["access"], "secret");
}

#[test]
fn startup_resources_and_explicit_policies_stay_protected() {
    #[allow(dead_code)]
    #[derive(MeridianConfig)]
    struct Resources {
        #[meridian(deployment)]
        concurrency: usize,
        #[meridian(overridable)]
        port: u16,
        #[meridian(instance_id)]
        instance: String,
        endpoints: Vec<String>,
        listen: std::net::SocketAddr,
        #[meridian(restart)]
        workers: u32,
        #[meridian(managed)]
        enabled: bool,
        #[meridian(secret)]
        password: String,
    }
    let rules = Resources::meridian_fields();
    for (_, rule) in &rules[..6] {
        assert_eq!(rule["mode"], "restart");
        assert_eq!(rule["access"], "managed");
        assert_ne!(rule["editable"], true);
    }
    assert_eq!(rules[6].1["mode"], "coordinated");
    assert_eq!(rules[7].1["access"], "secret");
}

#[test]
fn record_view_requires_every_private_column_to_opt_in() {
    #[allow(dead_code)]
    #[derive(MeridianConfig)]
    struct Row {
        #[meridian(managed, identity)]
        id: String,
        #[meridian(secret, revealable)]
        first: String,
        #[meridian(secret)]
        second: String,
    }
    #[allow(dead_code)]
    #[derive(MeridianConfig)]
    struct Form {
        #[meridian(records = Row)]
        rows: Vec<Row>,
        #[meridian(secret, revealable, min = 1)]
        value: Option<String>,
    }
    let rules = Form::meridian_fields();
    assert_eq!(rules[0].1["private"], json!(["first", "second"]));
    assert!(rules[0].1.get("revealable").is_none());
    assert_eq!(
        rules[1].1,
        json!({"kind":"string","mode":"coordinated","access":"secret","revealable":true,"nullable":true,"min":1})
    );
}

#[test]
fn target_moves_matching_fields_and_omits_local_settings() {
    #[derive(MeridianConfig)]
    #[meridian(target = Target)]
    struct Input {
        #[meridian(managed)]
        name: String,
        #[meridian(managed, skip_target)]
        local: bool,
    }
    struct Target {
        name: String,
    }
    let item = Input {
        name: "worker".into(),
        local: true,
    };
    assert!(item.local);
    assert_eq!(Target::from(item).name, "worker");
    assert_eq!(Input::meridian_fields().len(), 2);
}
