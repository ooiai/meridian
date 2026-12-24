//! Map derived serde paths to Meridian groups without importing application types.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::collections::BTreeMap;

struct LegacySection {
    name: &'static str,
    fields: Vec<(String, Value)>,
    convert: fn(Value) -> serde_json::Result<Value>,
}

impl LegacySection {
    fn applies(&self, value: &Value) -> bool {
        self.fields.iter().any(|(key, _)| value.get(key).is_some())
    }

    fn canonical(&self, value: Value) -> Result<Value> {
        for (key, rule) in &self.fields {
            if let Some(field) = value.get(key) {
                validate_rule(rule, field, &value)?;
            }
        }
        (self.convert)(value).map_err(|_| anyhow::anyhow!("invalid legacy section"))
    }
}

struct Field {
    path: Vec<String>,
    group: String,
    key: String,
    local: bool,
    instance_id: bool,
    hot: bool,
}

/// A reusable mapping for fields owned by this build. Construct once at startup.
pub struct ConfigSchema {
    fields: Vec<Field>,
    schema: Value,
    shape: Value,
    legacy: BTreeMap<String, LegacySection>,
    pub(crate) layout: crate::layout::Layout,
}

impl ConfigSchema {
    /// Standard v2 profile mapping with a pinned deployment binding.
    pub fn managed(fields: impl IntoIterator<Item = (String, Value)>) -> Result<Self> {
        Self::new(
            fields,
            json!({"binding":{"required":true,"fields":{
                "anchor":{"kind":"string","mode":"coordinated","min":64,"max":64}
            }}}),
            |section, _| section.unwrap_or("root").replace('_', "-"),
        )
    }

    /// Supply the derived fields, any wire-only groups (or `json!({})`), and a
    /// group selector receiving the top-level section (None for a root field)
    /// and field rule. Nested keys use double underscores on the wire.
    pub fn new(
        fields: impl IntoIterator<Item = (String, Value)>,
        mut schema: Value,
        group_for: impl Fn(Option<&str>, &Value) -> String,
    ) -> Result<Self> {
        for group in schema.as_object().context("invalid schema")?.values() {
            ensure!(group["fields"].is_object(), "invalid group");
        }
        let mut shape = json!({});
        let mut mapped = Vec::new();
        let mut layout = crate::layout::Layout::default();
        for (name, mut rule) in fields {
            let path: Vec<_> = name.split('.').map(String::from).collect();
            ensure!(
                rule.is_object() && !path.iter().any(String::is_empty),
                "invalid field"
            );
            let (section, keys) = match path.as_slice() {
                [section, ..] if path.len() > 1 => (Some(section.as_str()), &path[1..]),
                _ => (None, path.as_slice()),
            };
            // Local directives must never affect the provisioned wire rules.
            layout.record(&path, &mut rule)?;
            let metadata = rule.as_object_mut().unwrap();
            let group = metadata.remove("$group");
            let local = metadata.remove("$override");
            let instance_id = local.as_ref().is_some_and(|v| v == "instance_id");
            if let Some(ref kind) = local {
                ensure!(
                    path.len() == 2
                        && rule["mode"] == "restart"
                        && rule["access"] != "secret"
                        && (kind == "overridable" || (instance_id && rule["kind"] == "string")),
                    "invalid instance override rule"
                );
            }
            let local = local.is_some();
            let group = match group {
                Some(name) => name.as_str().context("invalid group")?.to_owned(),
                None => group_for(section, &rule),
            };
            let key = keys.join("__");
            ensure!(
                !group.is_empty() && schema[&group]["fields"].get(&key).is_none(),
                "duplicate or invalid Meridian field"
            );
            if keys.len() > 1 {
                qualify_dependencies(&mut rule, keys)?;
            }
            add_input_path(&mut shape, &path, &rule)?;
            let hot = rule["mode"] == "hot";
            schema[&group]["required"] = json!(true);
            schema[&group]["fields"][&key] = rule;
            mapped.push(Field {
                path,
                group,
                key,
                local,
                instance_id,
                hot,
            });
        }
        Ok(Self {
            fields: mapped,
            schema,
            shape,
            legacy: BTreeMap::new(),
            layout,
        })
    }

    // Legacy keys are local input only. Never add them to the published schema.
    #[doc(hidden)]
    pub fn add_legacy(
        &mut self,
        name: &'static str,
        fields: Vec<(String, Value)>,
        convert: fn(Value) -> serde_json::Result<Value>,
    ) {
        let group = name.replace('_', "-");
        assert!(
            self.schema[&group]["fields"].is_object()
                && self.fields.iter().all(|f| {
                    if f.path[0] == name {
                        f.path.len() == 2 && f.group == group
                    } else {
                        f.group != group
                    }
                }),
            "legacy requires a flat section with its own group"
        );
        for (key, rule) in &fields {
            assert!(
                !key.contains('.') && self.shape[name].get(key).is_none(),
                "conflicting legacy key"
            );
            add_input_path(&mut self.shape, &[name.into(), key.clone()], rule)
                .expect("invalid legacy key");
        }
        self.legacy.insert(
            group,
            LegacySection {
                name,
                fields,
                convert,
            },
        );
    }

    pub(crate) fn normalize(&self, input: &mut Value) -> Result<()> {
        for section in self.legacy.values() {
            let name = section.name;
            if section.applies(&input[name]) {
                input[name] = section.canonical(input[name].take())?;
            }
        }
        Ok(())
    }

    /// Grouped rules for provisioning.
    pub fn schema(&self) -> &Value {
        &self.schema
    }

    /// Reject unknown input paths, including extra columns in record arrays.
    pub fn check_input(&self, input: &Value) -> Result<()> {
        check(input, &self.shape)
    }

    /// Flatten application input. The caller supplies wire-only values separately.
    pub fn to_sets(&self, input: &Value) -> Result<Value> {
        self.check_input(input)?;
        let mut canonical;
        let input = if self.legacy.values().any(|s| s.applies(&input[s.name])) {
            canonical = input.clone();
            self.normalize(&mut canonical)?;
            &canonical
        } else {
            input
        };
        let mut sets = json!({});
        for f in &self.fields {
            let value = f.path.iter().try_fold(input, |v, k| v.get(k));
            if value.is_none() && self.schema[&f.group]["fields"][&f.key]["optional"] == true {
                continue;
            }
            sets[&f.group][&f.key] = value.cloned().unwrap_or(Value::Null);
        }
        Ok(sets)
    }

    /// Validate owned values and ignore dynamic additions from other consumers.
    pub fn project(&self, sets: &Value) -> Result<Value> {
        let mut known = json!({});
        for (group, definition) in self.schema.as_object().unwrap() {
            let mut values = &sets[group];
            let converted;
            if let Some(section) = self.legacy.get(group).filter(|s| s.applies(values)) {
                let name = section.name;
                // Keep unrelated dynamic additions out of strict application deserializers.
                let mut owned = values.clone();
                owned
                    .as_object_mut()
                    .unwrap()
                    .retain(|key, _| self.shape[name].get(key).is_some());
                converted = section.canonical(owned)?;
                values = &converted;
            }
            for (name, rule) in definition["fields"].as_object().unwrap() {
                let Some(value) = values.get(name) else {
                    ensure!(
                        rule["optional"] == true,
                        "missing required configuration field"
                    );
                    continue;
                };
                validate_rule(rule, value, values)?;
                known[group][name] = value.clone();
            }
        }
        Ok(known)
    }

    /// Restore the serde tree from projected values. Null leaves use serde defaults.
    pub fn assemble(&self, sets: &Value) -> Value {
        let mut out = json!({});
        for f in &self.fields {
            let value = &sets[&f.group][&f.key];
            if !value.is_null() {
                *f.path.iter().fold(&mut out, |v, k| &mut v[k]) = value.clone();
            }
        }
        out
    }

    /// Apply only declared slot overrides. Absent optional services stay disabled.
    pub fn with_overrides(
        &self,
        sets: &Value,
        overrides: &Value,
        enrolled: Option<&str>,
    ) -> Result<Value> {
        let mut out = self.assemble(sets);
        let mut overrides = overrides.clone();
        ensure!(overrides.is_object(), "invalid overrides");
        if let Some(instance) = enrolled {
            for f in self.fields.iter().filter(|f| f.instance_id) {
                ensure!(
                    overrides.get(&f.path[0]).is_none_or(Value::is_object),
                    "invalid override"
                );
                overrides[&f.path[0]][&f.path[1]] = json!(instance);
            }
        }
        for (section, fields) in overrides.as_object().unwrap() {
            for (key, value) in fields.as_object().context("invalid override")? {
                let field = self
                    .fields
                    .iter()
                    .find(|f| f.local && f.path[0] == *section && f.path[1] == *key)
                    .context("invalid instance override")?;
                if out[section][key].is_null() {
                    continue;
                }
                validate_rule(
                    &self.schema[&field.group]["fields"][&field.key],
                    value,
                    &sets[&field.group],
                )?;
                out[section][key] = value.clone();
            }
        }
        Ok(out)
    }

    /// Validate and project only live values, including explicit nulls.
    pub fn hot_values(&self, sets: &Value) -> Result<Value> {
        let mut hot = json!({});
        for f in self.fields.iter().filter(|f| f.hot) {
            let rule = &self.schema[&f.group]["fields"][&f.key];
            let Some(value) = sets[&f.group].get(&f.key) else {
                ensure!(rule["optional"] == true, "missing hot field");
                continue;
            };
            validate_rule(rule, value, &sets[&f.group])?;
            *f.path.iter().fold(&mut hot, |v, k| &mut v[k]) = value.clone();
        }
        Ok(hot)
    }

    /// Compare by reference, preserving missing vs null. Validate hot values
    /// before applying them, even when the restart fields are unchanged.
    pub fn same_restart_fields(&self, initial: &Value, next: &Value) -> bool {
        self.schema
            .as_object()
            .unwrap()
            .iter()
            .all(|(group, definition)| {
                let old = &initial[group];
                let new = &next[group];
                definition["fields"]
                    .as_object()
                    .unwrap()
                    .iter()
                    .all(|(key, rule)| rule["mode"] == "hot" || old.get(key) == new.get(key))
            })
    }
}

fn qualify_dependencies(rule: &mut Value, keys: &[String]) -> Result<()> {
    let prefix = keys[..keys.len() - 1].join("__");
    let qualify = |list: &mut Value| -> Result<()> {
        for field in list.as_array_mut().context("invalid dependencies")? {
            *field = json!(format!(
                "{prefix}__{}",
                field.as_str().context("invalid dependency")?
            ));
        }
        Ok(())
    };
    if let Some(required) = rule.get_mut("requires") {
        qualify(required)?;
    }
    if let Some(cases) = rule.get_mut("cases") {
        for case in cases.as_object_mut().context("invalid cases")?.values_mut() {
            qualify(case)?;
        }
    }
    Ok(())
}

fn add_input_path(shape: &mut Value, path: &[String], rule: &Value) -> Result<()> {
    let mut leaf = shape;
    for part in path {
        ensure!(leaf.is_null() || leaf.is_object(), "conflicting input path");
        leaf = &mut leaf[part];
    }
    ensure!(leaf.is_null(), "duplicate input field");
    *leaf = json!(true);
    if rule["format"] == "records" {
        *leaf = json!([{}]);
        for column in ["columns", "private"]
            .iter()
            .filter_map(|k| rule[*k].as_array())
            .flatten()
        {
            leaf[0][column.as_str().context("invalid column")?] = json!(true);
        }
    }
    Ok(())
}

fn check(value: &Value, shape: &Value) -> Result<()> {
    if let Some(map) = value.as_object() {
        for (key, v) in map {
            check(
                v,
                shape
                    .get(key)
                    .context("unknown nested configuration field")?,
            )?;
        }
    } else if let Some(items) = value.as_array()
        && shape.is_array()
    {
        for item in items {
            check(item, &shape[0])?;
        }
    }
    Ok(())
}

/// Validate a single field with its sibling values for dependency checks.
pub fn validate_rule(rule: &Value, value: &Value, group: &Value) -> Result<()> {
    if value.is_null() {
        ensure!(rule["nullable"] == true, "unexpected null");
        return Ok(());
    }
    let valid = match rule["kind"].as_str() {
        Some("boolean") => value.is_boolean(),
        Some("integer") => value.is_i64(),
        Some("string") => value.is_string(),
        Some("array") => value.is_array(),
        _ => false,
    };
    ensure!(valid, "invalid configuration field type");
    if rule["format"] == "header" {
        let text = value.as_str().context("invalid mail header")?;
        ensure!(
            !text.chars().any(char::is_control) && !text.contains(['<', '>']),
            "invalid mail header"
        );
    }
    if let Some(n) = value
        .as_i64()
        .or_else(|| value.as_str().map(|s| s.len() as i64))
    {
        ensure!(
            rule["min"].as_i64().is_none_or(|min| n >= min)
                && rule["max"].as_i64().is_none_or(|max| n <= max),
            "field outside bounds"
        );
    }
    ensure!(
        rule["choices"]
            .as_array()
            .is_none_or(|choices| choices.contains(value)),
        "invalid choice"
    );
    let case = &rule["cases"][value.as_str().unwrap_or_default()];
    for field in [&rule["requires"], case]
        .into_iter()
        .filter_map(Value::as_array)
        .flatten()
    {
        let other = &group[field.as_str().context("invalid dependency")?];
        ensure!(!other.is_null() && other != "", "missing dependent field");
    }
    Ok(())
}
