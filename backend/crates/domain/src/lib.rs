use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Hot,
    Restart,
    Coordinated,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Field {
    pub kind: String,
    pub mode: Mode,
    #[serde(default)]
    pub editable: bool,
    #[serde(default)]
    pub nullable: bool,
    #[serde(default)]
    pub optional: bool,
    #[serde(default)]
    pub choices: Vec<Value>,
    pub min: Option<i64>,
    pub max: Option<i64>,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Definition {
    pub required: bool,
    pub fields: BTreeMap<String, Field>,
}
pub type Schema = BTreeMap<String, Definition>;

pub fn code(s: &str) -> bool {
    s.len() <= 63
        && s.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && s.bytes()
            .all(|v| v.is_ascii_lowercase() || v.is_ascii_digit() || v == b'-')
}
fn validate_field(f: &Field, v: &Value) -> bool {
    if v.is_null() {
        return f.nullable;
    }
    if !f.choices.is_empty() && !f.choices.contains(v) {
        return false;
    }
    let n = match f.kind.as_str() {
        "string" if v.is_string() => v.as_str().unwrap().len() as i64,
        "integer" if v.is_i64() => v.as_i64().unwrap(),
        "boolean" => return v.is_boolean(),
        "array" => return v.is_array(),
        "object" => return v.is_object(),
        _ => return false,
    };
    f.min.is_none_or(|x| n >= x) && f.max.is_none_or(|x| n <= x)
}

pub fn validate_schema(s: &Schema) -> Result<()> {
    ensure!(!s.is_empty() && s.len() <= 32, "schema");
    for (k, set) in s {
        ensure!(code(k) && !set.fields.is_empty(), "definition");
        for (p, f) in &set.fields {
            ensure!(
                !p.is_empty()
                    && p.len() <= 128
                    && p.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)),
                "field"
            );
            ensure!(
                matches!(
                    f.kind.as_str(),
                    "string" | "integer" | "boolean" | "array" | "object"
                ),
                "kind"
            );
            ensure!(
                !f.editable || matches!(f.kind.as_str(), "string" | "boolean" | "integer"),
                "scalar edits only"
            );
            ensure!(f.editable || f.choices.is_empty(), "protected choices");
            ensure!(
                f.min.zip(f.max).is_none_or(|(min, max)| min <= max),
                "range"
            );
            ensure!(f.choices.iter().all(|v| validate_field(f, v)), "choice");
        }
    }
    Ok(())
}
pub fn validate(s: &Schema, sets: &Value) -> Result<()> {
    ensure!(
        sets.as_object()
            .is_some_and(|m| m.keys().all(|k| s.contains_key(k))),
        "unknown set"
    );
    ensure!(serde_json::to_vec(sets)?.len() <= 1048576, "size");
    for (k, def) in s {
        let Some(set) = sets.get(k) else {
            ensure!(!def.required, "required set");
            continue;
        };
        ensure!(serde_json::to_vec(set)?.len() <= 262144, "size");
        ensure!(
            set.as_object()
                .is_some_and(|m| m.keys().all(|p| def.fields.contains_key(p))),
            "unknown field"
        );
        for (p, f) in &def.fields {
            match set.get(p) {
                None => ensure!(f.optional, "required"),
                Some(v) => ensure!(validate_field(f, v), "type"),
            }
        }
    }
    Ok(())
}
pub fn visible(s: &Schema, sets: &Value) -> Value {
    let mut out = json!({});
    for (k, d) in s {
        for (p, f) in &d.fields {
            if f.editable
                && let Some(v) = sets.get(k).and_then(|x| x.get(p))
            {
                out[k][p] = v.clone()
            }
        }
    }
    out
}
pub fn candidate(s: &Schema, current: &Value, changes: &Value) -> Result<Value> {
    let mut out = current.clone();
    for (k, m) in changes
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("changes"))?
    {
        for (p, v) in m.as_object().ok_or_else(|| anyhow::anyhow!("changes"))? {
            ensure!(
                s.get(k)
                    .and_then(|x| x.fields.get(p))
                    .is_some_and(|f| f.editable),
                "protected"
            );
            out[k][p] = v.clone()
        }
    }
    validate(s, &out)?;
    Ok(out)
}
pub fn difference(s: &Schema, a: &Value, b: &Value) -> (Mode, Vec<String>) {
    let mut mode = Mode::Hot;
    let mut paths = vec![];
    for (k, d) in s {
        if a.get(k).is_some() != b.get(k).is_some() {
            mode = Mode::Coordinated;
            paths.push(k.clone());
        }
        for (p, f) in &d.fields {
            if a[k].get(p) != b[k].get(p) {
                mode = mode.max(f.mode);
                paths.push(format!("{k}.{p}"))
            }
        }
    }
    (mode, paths)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn permissions_and_types() {
        let schema:Schema=serde_json::from_value(json!({"mail":{"required":true,"fields":{"password":{"kind":"string","mode":"restart"},"title":{"kind":"string","mode":"hot","editable":true,"max":6}}}})).unwrap();
        let current = json!({"mail":{"password":"private","title":"old"}});
        assert_eq!(visible(&schema, &current), json!({"mail":{"title":"old"}}));
        for edit in [
            json!({"mail":{"password":"x"}}),
            json!({"mail":{"title":null}}),
            json!({"mail":{"title":"too long"}}),
        ] {
            assert!(candidate(&schema, &current, &edit).is_err())
        }
        let next = candidate(&schema, &current, &json!({"mail":{"title":"new"}})).unwrap();
        assert_eq!(difference(&schema, &current, &next).0, Mode::Hot);
        assert!(validate(&schema, &json!({})).is_err());
    }
}
