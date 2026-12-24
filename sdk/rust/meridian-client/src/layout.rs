//! Compatibility metadata is local to the consumer and never part of the wire schema.
use crate::{Snapshot, config::ConfigSchema, managed::Profile};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(crate) struct Layout {
    pub hash: &'static [&'static str],
    groups: BTreeMap<String, String>,
    local: BTreeSet<String>,
    aliases: Vec<Alias>,
    defaults: BTreeSet<String>,
}

struct Alias {
    root: String,
    key: String,
    name: String,
    hot: bool,
}

impl Layout {
    pub fn record(&mut self, path: &[String], rule: &mut Value) -> Result<()> {
        let root = &path[0];
        let meta = rule.as_object_mut().context("invalid field rule")?;
        if let Some(group) = meta.remove("$v1_group") {
            let group = group.as_str().context("invalid v1 group")?;
            let previous = self.groups.insert(root.clone(), group.into());
            ensure!(previous.is_none_or(|g| g == group), "conflicting v1 groups");
        }
        if let Some(local) = meta.remove("$deployment") {
            ensure!(
                meta.get("access") != Some(&json!("secret")),
                "private deployment field"
            );
            ensure!(
                local == "root" || path.len() <= 2,
                "nested deployment field"
            );
            let name = if local == "root" {
                root.clone()
            } else {
                path.join(".")
            };
            self.local.insert(name);
        }
        if let Some(key) = meta.remove("$v1_key") {
            ensure!(path.len() == 2, "expected nested v1 field");
            self.aliases.push(Alias {
                root: root.clone(),
                key: path[1].clone(),
                name: key.as_str().context("invalid v1 key")?.into(),
                hot: meta.get("mode").is_some_and(|m| m == "hot"),
            });
        }
        if meta.remove("$default_object").is_some() {
            self.defaults.insert(root.clone());
        }
        meta.remove("$identity");
        Ok(())
    }

    pub fn defaults(&self, input: &mut Value) {
        for name in &self.defaults {
            if input.get(name).is_none() {
                input[name] = json!({});
            }
        }
    }

    fn digest(&self, sets: &Value) -> Result<String> {
        let targets: Vec<_> = self
            .hash
            .iter()
            .map(|path| path.split('.').fold(sets, |v, k| &v[k]))
            .collect();
        Ok(hex::encode(Sha256::digest(serde_json::to_vec(&targets)?)))
    }
}

impl ConfigSchema {
    // A provider-specific alias belongs to the currently selected case only.
    fn selected(&self, root: &str, key: &str, section: &Value) -> bool {
        let mut conditional = false;
        for (selector, rule) in self.schema()[root.replace('_', "-")]["fields"]
            .as_object()
            .into_iter()
            .flatten()
        {
            for (case, keys) in rule["cases"].as_object().into_iter().flatten() {
                if keys
                    .as_array()
                    .is_some_and(|list| list.iter().any(|k| k == key))
                {
                    conditional = true;
                    if section[selector] == *case {
                        return true;
                    }
                }
            }
        }
        !conditional
    }

    /// Only the historical resource fingerprint and deployment fragment require
    /// this projection. The v2 bundle itself is always built from the original input.
    pub(crate) fn binding_parts(&self, input: &Value) -> Result<(Value, String)> {
        self.check_input(input)?;
        let layout = &self.layout;
        ensure!(input.is_object(), "expected configuration object");
        let mut data = input.clone();
        let mut local = json!({});
        for path in &layout.local {
            let (source, dest, key) = if let Some((root, key)) = path.split_once('.') {
                if data[root].get(key).is_none() {
                    continue;
                }
                (&mut data[root], &mut local[root], key)
            } else {
                (&mut data, &mut local, path.as_str())
            };
            if let Some(v) = source.as_object_mut().and_then(|s| s.remove(key)) {
                dest[key] = v;
            }
        }
        if layout.hash.is_empty() {
            return Ok((
                local,
                hex::encode(Sha256::digest(serde_json::to_vec(&data)?)),
            ));
        }
        let mut groups = json!({});
        for path in layout.hash {
            groups[path.split('.').next().unwrap()] = json!({});
        }
        for (root, value) in data.as_object_mut().unwrap() {
            let group = layout
                .groups
                .get(root)
                .map(String::as_str)
                .unwrap_or(layout.hash[0]);
            groups[group][root] = value.take();
        }
        for Alias { root, key, hot, .. } in &layout.aliases {
            let group = layout.groups.get(root).context("missing v1 group")?;
            if self.selected(root, key, &groups[group][root]) {
                let section = groups[group][root]
                    .as_object_mut()
                    .context("invalid v1 section")?;
                let value = section.remove(key);
                if !*hot {
                    ensure!(
                        value
                            .as_ref()
                            .and_then(Value::as_str)
                            .is_some_and(|v| !v.trim().is_empty()),
                        "missing active v1 field"
                    );
                }
            }
        }
        Ok((local, layout.digest(&groups)?))
    }

    pub(crate) fn legacy(&self, p: &Profile, snap: &Snapshot) -> Result<(Value, Value)> {
        let layout = &self.layout;
        ensure!(
            !layout.hash.is_empty() && snap.contract.version == "1",
            "unsupported legacy contract"
        );
        let mut input = json!({});
        for (root, group) in &layout.groups {
            let section = snap.sets[group].as_object().context("missing v1 group")?;
            if let Some(v) = section.get(root) {
                input[root] = v.clone();
            }
        }
        for Alias {
            root, key, name, ..
        } in &layout.aliases
        {
            if !self.selected(root, key, &input[root]) {
                continue;
            }
            let group = layout.groups.get(root).context("missing v1 group")?;
            let section = input[root].as_object_mut().context("invalid v1 section")?;
            let v = snap.sets[group].get(name).context("missing v1 field")?;
            ensure!(
                section.insert(key.clone(), v.clone()).is_none(),
                "duplicate v1 field"
            );
        }
        for (root, value) in p.deployment.as_object().context("invalid deployment")? {
            if layout.local.contains(root) {
                ensure!(input.get(root).is_none(), "duplicate deployment field");
                input[root] = value.clone();
            } else {
                let section = input[root]
                    .as_object_mut()
                    .context("invalid deployment section")?;
                for (key, child) in value.as_object().context("invalid deployment field")? {
                    ensure!(
                        layout.local.contains(&format!("{root}.{key}"))
                            && !section.contains_key(key),
                        "invalid deployment field"
                    );
                    section.insert(key.clone(), child.clone());
                }
            }
        }
        let (deployment, pin) = self.binding_parts(&input)?;
        ensure!(
            deployment == p.deployment && pin == p.resources_sha256,
            "v1 field ownership"
        );
        // The stored binding hashes the original input, before any conversion.
        self.normalize(&mut input)?;
        let mut projected = self.to_sets(&input)?;
        projected["binding"]["anchor"] = json!(pin);
        self.project(&projected)?;
        // The restart comparison excludes live values but retains the selected aliases.
        for (group, def) in self.schema().as_object().unwrap() {
            for (key, field) in def["fields"].as_object().unwrap() {
                if field["mode"] == "hot" {
                    projected[group][key] = Value::Null;
                }
            }
        }
        Ok((input, projected))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v1_checks_original_binding_before_canonicalizing_legacy_keys() {
        let mut schema = ConfigSchema::managed([(
            "worker.port".into(),
            json!({"kind":"integer","mode":"restart","$v1_group":"old"}),
        )])
        .unwrap();
        schema.layout.hash = &["old.worker"];
        schema.add_legacy(
            "worker",
            vec![("number".into(), json!({"kind":"integer"}))],
            |v| Ok(json!({"port":v["number"]})),
        );
        let input = json!({"worker":{"number":42}});
        let (deployment, pin) = schema.binding_parts(&input).unwrap();
        let profile: Profile = serde_json::from_value(json!({
            "client":{"endpoint":"http://localhost:1234","deployment":"test","instance":"one",
            "scope":{"project":"1","environment":"1","application":"1","cluster":"1"},
            "supported":[{"version":"1","digest":"test"}],"credential_file":"unused"},
            "deployment":deployment,"resources_sha256":pin
        }))
        .unwrap();
        let mut snap = Snapshot {
            scope: profile.client.scope.clone(),
            deployment: "test".into(),
            contract: profile.client.supported[0].clone(),
            version: "1".into(),
            release_id: "1".into(),
            mode: "hot".into(),
            sets: json!({"old":input}),
        };
        let (current, _) = schema.legacy(&profile, &snap).unwrap();
        assert_eq!(current, json!({"worker":{"port":42}}));
        snap.sets["old"] = current;
        assert!(schema.legacy(&profile, &snap).is_err());
    }

    #[test]
    fn v1_uses_only_owned_fields_active_alias_and_pinned_resources() {
        let mut schema=ConfigSchema::managed([
            ("worker.port".into(), json!({"kind":"integer","mode":"restart","$deployment":"leaf","$v1_group":"old"})),
            ("worker.source".into(),json!({"kind":"string","mode":"restart","cases":{"a":["first"],"b":["second"]}})),
            ("worker.first".into(),json!({"kind":"string","mode":"restart","nullable":true,"$v1_key":"selected"})),
            ("worker.second".into(),json!({"kind":"string","mode":"restart","nullable":true,"$v1_key":"selected"})),
            ("worker.label".into(),json!({"kind":"string","mode":"hot","format":"header","$group":"live","$v1_key":"label"})),
        ]).unwrap();
        schema.layout.hash = &["old.worker"];
        let raw =
            json!({"worker":{"port":2,"source":"a","first":"one","second":"two","label":"A"}});
        let (deployment, pin) = schema.binding_parts(&raw).unwrap();
        assert_eq!(deployment, json!({"worker":{"port":2}}));
        let mut profile: Profile = serde_json::from_value(json!({
            "client":{"endpoint":"http://localhost:1234","deployment":"test","instance":"one",
            "scope":{"project":"1","environment":"1","application":"1","cluster":"1"},
            "supported":[{"version":"1","digest":"test"}],"credential_file":"unused"},
            "deployment":deployment,"resources_sha256":pin
        }))
        .unwrap();
        let mut snap = Snapshot {
            scope: profile.client.scope.clone(),
            deployment: "test".into(),
            contract: profile.client.supported[0].clone(),
            version: "1".into(),
            release_id: "1".into(),
            mode: "hot".into(),
            sets: json!({"old":{"worker":{"source":"a","second":"two"},"selected":"one","label":"A","unowned":3},"dynamic":{"extra":true}}),
        };
        let (full, cold) = schema.legacy(&profile, &snap).unwrap();
        assert_eq!(full, raw);
        snap.sets["old"]["label"] = json!("B");
        assert_eq!(schema.legacy(&profile, &snap).unwrap().1, cold);
        snap.sets["old"]["selected"] = json!("changed");
        let (next, restart) = schema.legacy(&profile, &snap).unwrap();
        assert_ne!(restart, cold);
        assert_eq!(next["worker"]["first"], "changed");
        assert_eq!(next["worker"]["second"], "two");
        for bad in ["", "   "] {
            snap.sets["old"]["selected"] = json!(bad);
            assert!(schema.legacy(&profile, &snap).is_err());
        }
        snap.sets["old"]["selected"] = json!("one");
        for (key, value) in [
            ("first", "duplicate"),
            ("second", "tampered"),
            ("port", "local"),
        ] {
            let mut other = snap.clone();
            other.sets["old"]["worker"][key] = json!(value);
            assert!(schema.legacy(&profile, &other).is_err());
        }
        snap.sets["old"]["label"] = json!("bad\r\nheader");
        assert!(schema.legacy(&profile, &snap).is_err());
        snap.sets["old"]["label"] = json!("A");
        profile.deployment["worker"]["source"] = json!("b");
        assert!(schema.legacy(&profile, &snap).is_err());
    }
}
