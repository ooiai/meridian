use meridian_config_client::config::{ConfigSchema, validate_rule};
use serde_json::{Value, json};

fn mapping() -> ConfigSchema {
    let fields = [
        (
            "label".into(),
            json!({"kind":"string","mode":"hot","format":"header","nullable":true}),
        ),
        (
            "service.pool.size".into(),
            json!({"kind":"integer","min":1,"max":16,"requires":["name"]}),
        ),
        (
            "service.pool.name".into(),
            json!({"kind":"string","optional":true}),
        ),
        (
            "service.pool.kind".into(),
            json!({"kind":"string","optional":true,"choices":["remote"],"cases":{"remote":["url"]}}),
        ),
        (
            "service.pool.url".into(),
            json!({"kind":"string","optional":true}),
        ),
        (
            "accounts".into(),
            json!({"kind":"array","format":"records","columns":["name"],"private":["value"],"optional":true}),
        ),
    ];
    let metadata = json!({"meta":{"fields":{"id":{"kind":"integer"}}}});
    ConfigSchema::new(fields, metadata, |section, _| {
        section.unwrap_or("root").into()
    })
    .unwrap()
}

#[test]
fn roundtrip_keeps_wire_metadata_out_of_the_application_and_ignores_extensions() {
    let map = mapping();
    let input = json!({"label":"text","service":{"pool":{"name":"a","size":4}},"accounts":[{"name":"a","value":"b"}]});
    let mut wire = map.to_sets(&input).unwrap();
    assert_eq!(wire["service"]["pool__size"], 4);
    assert!(wire["service"].get("pool__url").is_none());
    assert!(map.project(&wire).is_err());
    wire["meta"]["id"] = json!(1);
    let expected = wire.clone();
    wire["service"]["extra"] = json!("ignored");
    let known = map.project(&wire).unwrap();
    assert_eq!(known, expected);
    assert_eq!(map.assemble(&known), input);
    wire["root"]["label"] = Value::Null;
    assert!(map.same_restart_fields(&known, &wire));
    assert!(map.project(&wire).is_ok());
    wire["service"]["pool__url"] = Value::Null;
    assert!(!map.same_restart_fields(&known, &wire));
    assert!(map.project(&wire).is_err());
    wire = expected.clone();
    wire["meta"]["id"] = json!(2);
    assert!(!map.same_restart_fields(&expected, &wire));
}

#[test]
fn invalid_configuration_never_exposes_values() {
    let map = mapping();
    let mut wire = json!({"root":{"label":null},"meta":{"id":1},"service":{"pool__size":2}});
    assert!(map.project(&wire).is_err());
    wire["service"]["pool__name"] = json!("local");
    assert!(map.project(&wire).is_ok());
    wire["service"]["pool__kind"] = json!("remote");
    assert!(map.project(&wire).is_err());
    wire["service"]["pool__url"] = json!("test");
    assert!(map.project(&wire).is_ok());
    for bad in [json!(0), json!(17), json!(true), json!("private-value")] {
        wire["service"]["pool__size"] = bad;
        assert!(
            !map.project(&wire)
                .unwrap_err()
                .to_string()
                .contains("private-value")
        );
    }
    assert!(map.to_sets(&json!({"accounts":[{"extra":true}]})).is_err());
    assert!(
        map.check_input(&json!({"service":{"pool":{"typo":1}}}))
            .is_err()
    );
    assert!(
        validate_rule(
            &map.schema()["root"]["fields"]["label"],
            &json!("bad\r\n"),
            &Value::Null
        )
        .is_err()
    );
}

#[test]
fn flat_wire_name_collisions_fail_at_construction() {
    let fields = ["a.b.c", "a.b__c"].map(|name| (name.into(), json!({"kind":"string"})));
    assert!(ConfigSchema::new(fields, json!({}), |_, _| "fields".into()).is_err());
}
