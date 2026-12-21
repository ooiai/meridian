use super::*;
use std::collections::BTreeSet;

// A past value must be visible under both historical rules and today's policy.
// A missing rule in the current schema cannot grant access to a deleted value.
pub fn compare_versions(
    current: &Schema,
    (left, a): (&Schema, &Value),
    (right, b): (&Schema, &Value),
    managed: bool,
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
            if readable(group, field) {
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
