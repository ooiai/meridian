use super::*;
use std::collections::BTreeSet;

/// Only for the authorized current form, with the same schema on both sides.
pub fn compare_form(schema: &Schema, before: &Value, after: &Value) -> Value {
    compare(schema, (schema, before), (schema, after), true, true)
}

// Preserve row order and public context. Compare private columns by identity,
// so a retained value never appears as a deletion when omitted from the patch.
fn form_value(field: &Field, value: &Value, other: Option<&Value>) -> Value {
    let mut result = value.clone();
    if let (Some(id), Some(rows), Some(peers)) = (
        field.identity.as_deref(),
        result.as_array_mut(),
        other.and_then(Value::as_array),
    ) {
        let by_id: BTreeMap<_, _> = peers
            .iter()
            .filter_map(|row| Some((row[id].as_str()?, row)))
            .collect();
        for row in rows {
            if let Some(peer) = row[id].as_str().and_then(|key| by_id.get(key))
                && let Some(columns) = row.as_object_mut()
            {
                columns.retain(|key, v| !field.private.contains(key) || *v != peer[key]);
            }
        }
    }
    result
}

// A past value must be visible under both historical rules and today's policy.
// A missing rule in the current schema cannot grant access to a deleted value.
pub fn compare_versions(
    current: &Schema,
    left: (&Schema, &Value),
    right: (&Schema, &Value),
    managed: bool,
) -> Value {
    compare(current, left, right, managed, false)
}

fn compare(
    current: &Schema,
    (left, a): (&Schema, &Value),
    (right, b): (&Schema, &Value),
    managed: bool,
    form: bool,
) -> Value {
    let readable = |group: &str, field: &str| {
        let visible = |f: &Field| {
            f.access != Some(Access::Secret)
                && (f.editable || (managed && f.access == Some(Access::Managed)))
        };
        let lookup = |s: &Schema| s.get(group).and_then(|d| d.fields.get(field)).map(visible);
        lookup(current) == Some(true) && lookup(left) != Some(false) && lookup(right) != Some(false)
    };
    let mut changes = vec![];
    for group in left.keys().chain(right.keys()).collect::<BTreeSet<_>>() {
        let fields = [left, right]
            .into_iter()
            .filter_map(|s| s.get(group))
            .flat_map(|d| d.fields.keys())
            .collect::<BTreeSet<_>>();
        for field in fields {
            let old = a[group].get(field);
            let new = b[group].get(field);
            if old == new {
                continue;
            }
            let kind = match (old, new) {
                (None, _) => "added",
                (_, None) => "removed",
                _ => "changed",
            };
            let mut item = json!({"path":format!("{group}.{field}"), "kind":kind});
            if form && current[group].fields[field].access == Some(Access::Secret) {
                let rule = &current[group].fields[field];
                if let Some(value) = old {
                    item["before"] = form_value(rule, value, new);
                }
                if let Some(value) = new {
                    item["after"] = form_value(rule, value, old);
                }
            } else if readable(group, field) {
                if let Some(value) = old {
                    item["before"] = value.clone();
                }
                if let Some(value) = new {
                    item["after"] = value.clone();
                }
            } else {
                item["redacted"] = json!(true);
            }
            changes.push(item);
        }
    }
    let mut rules = structure_changes(left, right);
    for change in &mut rules {
        if let Some((group, field)) = change["path"].as_str().and_then(|p| p.split_once('.'))
            && !readable(group, field)
        {
            for side in ["before", "after"] {
                if let Some(rule) = change[side].as_object_mut() {
                    rule.remove("choices");
                    rule.remove("cases");
                }
            }
        }
    }
    json!({"changes":changes,"structure":rules})
}

#[test]
fn form_compares_changed_private_columns_by_identity_and_keeps_history_private() {
    let schema: Schema = serde_json::from_value(json!({"app":{"required":true,"fields":{
        "clients":{"kind":"array","mode":"coordinated","access":"secret","format":"records",
            "identity":"id","columns":["id"],"private":["tag","other"]},
        "key":{"kind":"string","mode":"coordinated","access":"secret"}
    }}}))
    .unwrap();
    let a = json!({"app":{"clients":[
        {"id":"one","tag":"old","other":"retained"},
        {"id":"two","tag":"unchanged","other":"retained"}
    ],"key":"first"}});
    let b = patch(
        &schema,
        &a,
        &json!({"app":{"clients":[
        {"id":"two"},{"id":"one","tag":"new"}
    ],"key":"second"}}),
        true,
    )
    .unwrap();
    let changes = &compare_form(&schema, &a, &b)["changes"];
    assert_eq!(
        changes[0]["before"],
        json!([{"id":"one","tag":"old"},{"id":"two"}])
    );
    assert_eq!(
        changes[0]["after"],
        json!([{"id":"two"},{"id":"one","tag":"new"}])
    );
    assert_eq!(changes[1]["before"], "first");
    assert_eq!(changes[1]["after"], "second");
    let history = compare_versions(&schema, (&schema, &a), (&schema, &b), true);
    for change in history["changes"].as_array().unwrap() {
        assert_eq!(change["redacted"], true);
        assert!(change.get("before").is_none() && change.get("after").is_none());
    }
}

#[test]
fn comparison_hides_protected_values_and_distinguishes_null_from_missing() {
    let mut s: Schema = serde_json::from_value(json!({"app":{"required":true,"fields":{
        "value":{"kind":"string","mode":"hot","editable":true,"nullable":true},
        "key":{"kind":"string","mode":"restart","access":"secret"},
        "pool":{"kind":"integer","mode":"hot","access":"managed"}
    }}}))
    .unwrap();
    let a = json!({"app":{"key":"private-old","pool":1}});
    let b = json!({"app":{"key":"private-new","pool":2,"value":null}});
    let diff = compare_versions(&s, (&s, &a), (&s, &b), false);
    assert!(!diff.to_string().contains("private"));
    assert_eq!(diff["changes"][1]["redacted"], true);
    assert_eq!(
        diff["changes"][2],
        json!({"path":"app.value","kind":"added","after":null})
    );
    let old = s.clone();
    s.get_mut("app").unwrap().fields.remove("value");
    let diff = compare_versions(&s, (&old, &b), (&s, &a), true);
    assert_eq!(diff["changes"][1]["after"], 1);
    assert_eq!(diff["changes"][2]["redacted"], true);
    assert!(!diff.to_string().contains("private"));
}
