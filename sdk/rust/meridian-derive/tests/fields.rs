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
