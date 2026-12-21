use super::*;
use anyhow::Context;
use std::collections::BTreeSet;

fn portable(field: &Field) -> bool {
    field.editable || field.access == Some(Access::Managed)
}

/// Clients predating dynamic fields receive exactly the original shape.
/// Never send a missing required value or a changed type to a strict decoder.
pub fn legacy_projection(original: &Schema, sets: &mut Value) -> Result<()> {
    let groups = sets.as_object_mut().context("sets")?;
    groups.retain(|group, _| original.contains_key(group));
    for (group, values) in groups {
        values
            .as_object_mut()
            .context("set")?
            .retain(|key, _| original[group].fields.contains_key(key));
    }
    validate(original, sets).map_err(|_| anyhow::anyhow!("incompatible"))
}

/// Replace affects only the portable projection. Never interpret absence as null.
pub fn document(s: &Schema, current: &Value, data: &Value, mode: &str) -> Result<Value> {
    ensure!(matches!(mode, "merge" | "replace"), "invalid");
    let mut next = current.clone();
    for (group, values) in data.as_object().context("sets")? {
        let def = s.get(group).context("unknown set")?;
        let entries = values.as_object().context("set")?;
        if next.get(group).is_none() && (def.required || !entries.is_empty()) {
            next[group] = json!({});
        }
        for (key, value) in entries {
            let rule = def.fields.get(key).context("unknown field")?;
            ensure!(portable(rule), "protected");
            next[group][key] = value.clone();
        }
    }
    if mode == "replace" {
        for (group, def) in s {
            if !def.required && data.get(group).is_none() && def.fields.values().all(portable) {
                next.as_object_mut().context("sets")?.remove(group);
                continue;
            }
            if let Some(values) = next.get_mut(group).and_then(Value::as_object_mut) {
                values
                    .retain(|key, _| !portable(&def.fields[key]) || data[group].get(key).is_some());
            }
        }
    }
    validate(s, &next)?;
    Ok(next)
}

/// Only plain editable fields may be redefined by the console. Never promote
/// a private, managed or otherwise hidden field into a readable field.
pub fn restructure(old: &Schema, new: &Schema, current: &Value) -> Result<Value> {
    validate_schema(new)?;
    let mut retained = current.clone();
    for (group, def) in old {
        let updated = new.get(group);
        for (key, field) in &def.fields {
            let proposed = updated.and_then(|d| d.fields.get(key));
            if !field.editable {
                ensure!(
                    proposed == Some(field) && updated.is_some_and(|d| d.required == def.required),
                    "protected"
                );
            }
            if proposed.is_none()
                && let Some(values) = retained.get_mut(group).and_then(Value::as_object_mut)
            {
                values.remove(key);
            }
        }
        if updated.is_none() {
            retained.as_object_mut().context("sets")?.remove(group);
        }
    }
    for (group, def) in new {
        for (key, field) in &def.fields {
            let original = old.get(group).and_then(|d| d.fields.get(key));
            if original != Some(field) {
                ensure!(field.editable, "protected");
            }
        }
        if def.required && retained.get(group).is_none() {
            retained[group] = json!({});
        }
    }
    ensure!(old != new, "unchanged");
    Ok(retained)
}

pub fn structure_changes(old: &Schema, new: &Schema) -> Vec<Value> {
    let mut changes = Vec::new();
    for group in old.keys().chain(new.keys()).collect::<BTreeSet<_>>() {
        let a = old.get(group);
        let b = new.get(group);
        if a == b {
            continue;
        }
        let required = a.map(|d| d.required);
        let next = b.map(|d| d.required);
        if required != next {
            changes.push(json!({"path":group,"before":required,"after":next}));
        }
        let keys = a
            .into_iter()
            .chain(b)
            .flat_map(|d| d.fields.keys())
            .collect::<BTreeSet<_>>();
        for key in keys {
            let before = a.and_then(|d| d.fields.get(key));
            let after = b.and_then(|d| d.fields.get(key));
            if before != after {
                changes
                    .push(json!({"path":format!("{group}.{key}"),"before":before,"after":after}));
            }
        }
    }
    changes
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rules() -> Schema {
        serde_json::from_value(json!({"runtime":{"required":true,"fields":{
            "label":{"kind":"string","editable":true,"mode":"hot"},
            "extra":{"kind":"integer","optional":true,"editable":true,"mode":"restart"},
            "hidden":{"kind":"string","mode":"restart","access":"secret"}
        }}}))
        .unwrap()
    }
    #[test]
    fn strict_clients_keep_their_shape_and_required_types() {
        let original = rules();
        let mut data =
            json!({"runtime":{"label":"A","hidden":"opaque","new":true},"custom":{"count":1}});
        legacy_projection(&original, &mut data).unwrap();
        assert_eq!(data, json!({"runtime":{"label":"A","hidden":"opaque"}}));
        data["runtime"]["label"] = json!(42);
        assert!(legacy_projection(&original, &mut data).is_err());
        data["runtime"].as_object_mut().unwrap().remove("label");
        assert!(legacy_projection(&original, &mut data).is_err());
    }

    #[test]
    fn file_replacement_preserves_protected_and_rejects_missing_required() {
        let schema = rules();
        let current = json!({"runtime":{"label":"A","extra":4,"hidden":"opaque"}});
        let update = json!({"runtime":{"label":"B"}});
        assert_eq!(
            document(&schema, &current, &update, "merge").unwrap()["runtime"]["extra"],
            4
        );
        assert_eq!(
            document(&schema, &current, &update, "replace").unwrap(),
            json!({"runtime":{"label":"B","hidden":"opaque"}})
        );
        assert!(document(&schema, &current, &json!({}), "replace").is_err());
        for field in ["hidden", "unknown"] {
            assert!(document(&schema, &current, &json!({"runtime":{field:"x"}}), "merge").is_err());
        }
    }
    #[test]
    fn structural_deletion_removes_value_and_never_exposes_hidden_fields() {
        let old = rules();
        let mut next = old.clone();
        next.get_mut("runtime").unwrap().fields.remove("extra");
        let retained = restructure(&old, &next, &json!({"runtime":{"extra":4}})).unwrap();
        assert_eq!(retained, json!({"runtime":{}}));
        assert_eq!(structure_changes(&old, &next)[0]["path"], "runtime.extra");
        let fields = &mut next.get_mut("runtime").unwrap().fields;
        fields.insert("hidden".into(), fields["label"].clone());
        assert!(restructure(&old, &next, &json!({})).is_err());
    }
}
