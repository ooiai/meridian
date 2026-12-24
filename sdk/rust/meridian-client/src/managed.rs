//! Typed configuration startup and updates for bound and enrolled instances.
use crate::{
    Apply, Bootstrap, Contract, Enrollment, MeridianClient, Snapshot, SyncHealth,
    config::ConfigSchema,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub client: Bootstrap,
    pub deployment: Value,
    pub resources_sha256: String,
    #[serde(default)]
    pub overrides: Option<Value>,
}

impl Profile {
    /// Resolve the application's existing source and bootstrap variables. With
    /// neither set, a mounted profile or local binding selects Meridian.
    /// An incomplete or ambiguous binding must not silently select another DB.
    pub fn discover(
        source: Option<OsString>,
        bootstrap: Option<OsString>,
        local: impl AsRef<Path>,
    ) -> Result<Option<PathBuf>> {
        let mounted = Path::new("/run/meridian/profile.json");
        match (source, bootstrap) {
            (Some(s), _) if s == "file" => Ok(None),
            (Some(s), Some(path)) if s == "meridian" => Ok(Some(path.into())),
            (None, None) => discover_binding(local.as_ref(), mounted),
            _ => anyhow::bail!("invalid configuration source or bootstrap"),
        }
    }

    pub fn read(path: &Path) -> Result<Self> {
        serde_json::from_slice(&fs::read(path)?).map_err(|_| anyhow::anyhow!("invalid profile"))
    }
}

fn discover_binding(local: &Path, mounted: &Path) -> Result<Option<PathBuf>> {
    let binding = |profile: &Path| -> Result<bool> {
        let dir = profile.parent().context("missing profile directory")?;
        match fs::symlink_metadata(dir) {
            Ok(_) => Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e.into()),
        }
    };
    match (binding(local)?, binding(mounted)?) {
        (false, false) => Ok(None),
        (true, false) => Ok(Some(local.into())),
        (false, true) => Ok(Some(mounted.into())),
        (true, true) => anyhow::bail!("multiple Meridian bindings, select a profile explicitly"),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SharedProfile {
    enrollment: Enrollment,
    #[serde(default)]
    overrides: Option<Value>,
}

/// Return the application's serde input and the v1 fields requiring a restart.
pub type Legacy = fn(&Profile, &Snapshot) -> Result<(Value, Value)>;

struct Binding<T> {
    profile: Profile,
    enrolled: bool,
    schema: &'static ConfigSchema,
    decode: fn(Value) -> Result<T>,
    legacy: Option<Legacy>,
}

impl<T> Binding<T> {
    fn read(&self, snap: &Snapshot) -> Result<(T, Value, Value)> {
        let schema = self.schema;
        let p = &self.profile;
        let (mut input, known, hot) = match snap.contract.version.as_str() {
            "1" if !self.enrolled => {
                let (input, known) = match self.legacy {
                    Some(adapter) => adapter(p, snap)?,
                    None => schema.legacy(p, snap)?,
                };
                let hot = schema.hot_values(&schema.to_sets(&input)?)?;
                (input, known, hot)
            }
            "2" => {
                let known = schema.project(&snap.sets)?;
                ensure!(
                    known["binding"]["anchor"].as_str() == Some(&p.resources_sha256),
                    "deployment target mismatch"
                );
                let input = schema.with_overrides(
                    &known,
                    p.overrides.as_ref().context("missing instance overrides")?,
                    self.enrolled.then_some(p.client.instance.as_str()),
                )?;
                schema.check_input(&input)?;
                let hot = schema.hot_values(&known)?;
                (input, known, hot)
            }
            _ => anyhow::bail!("unsupported contract"),
        };
        schema.layout.defaults(&mut input);
        Ok(((self.decode)(input)?, known, hot))
    }
}

struct State<T> {
    binding: Binding<T>,
    contract: Contract,
    initial: Value,
    active: Value,
}

impl<T> State<T> {
    fn apply_config(
        &mut self,
        next: &Snapshot,
        update: &mut impl FnMut(T) -> Result<()>,
    ) -> Result<Apply> {
        // Decode the complete snapshot, including slot overrides and application
        // validation. The v1 adapter already removes hot values from its restart key.
        let (config, known, hot) = self.binding.read(next)?;
        let unchanged = if self.contract.version == "2" {
            self.binding
                .schema
                .same_restart_fields(&self.initial, &known)
        } else {
            self.initial == known
        };
        if self.contract != next.contract || !unchanged {
            return Ok(Apply::Restart);
        }
        if self.active != hot {
            update(config)?;
            self.active = hot;
        }
        Ok(Apply::Active)
    }

    fn apply(
        &mut self,
        next: &Snapshot,
        update: &mut impl FnMut(&Value) -> Result<()>,
    ) -> Result<Apply> {
        let schema = self.binding.schema;
        let hot = if self.contract == next.contract
            && self.contract.version == "2"
            && schema.same_restart_fields(&self.initial, &next.sets)
        {
            schema.hot_values(&next.sets)?
        } else {
            let (_, known, hot) = self.binding.read(next)?;
            if self.contract != next.contract || self.initial != known {
                return Ok(Apply::Restart);
            }
            hot
        };
        if hot != self.active {
            update(&hot)?;
            self.active = hot;
        }
        Ok(Apply::Active)
    }
}

/// Start the watcher only after installing the initial configuration.
pub struct Watch<T> {
    client: MeridianClient,
    state: State<T>,
}

impl<T> Watch<T> {
    pub fn health(&self) -> SyncHealth {
        self.client.health()
    }

    /// Deliver a fully validated replacement when any owned hot value changes.
    /// Reject mixed restart changes as a unit. Install the initial config before calling.
    pub fn spawn_config(
        self,
        mut update: impl FnMut(T) -> Result<()> + Send + 'static,
    ) -> (tokio::task::JoinHandle<()>, SyncHealth)
    where
        T: 'static,
    {
        let health = self.health();
        let mut state = self.state;
        let task = tokio::spawn(async move {
            self.client
                .watch(move |next| {
                    state
                        .apply_config(next, &mut update)
                        .unwrap_or(Apply::Invalid)
                })
                .await;
        });
        (task, health)
    }

    /// Start a watcher for applications with one hot section. The handler
    /// receives only its typed live fields. Use on_change for multiple sections.
    pub fn spawn_section<U: DeserializeOwned>(
        self,
        section: &'static str,
        mut update: impl FnMut(U) -> Result<()> + Send + 'static,
    ) -> (tokio::task::JoinHandle<()>, SyncHealth)
    where
        T: 'static,
    {
        let health = self.health();
        let task = tokio::spawn(self.on_change(move |hot| update(decode_section(hot, section)?)));
        (task, health)
    }

    /// The callback receives the complete hot subtree in serde names. Returning
    /// an error rejects the update and retains the last accepted values.
    pub async fn on_change(self, mut update: impl FnMut(&Value) -> Result<()> + Send + 'static)
    where
        T: 'static,
    {
        let mut state = self.state;
        self.client
            .watch(move |next| state.apply(next, &mut update).unwrap_or(Apply::Invalid))
            .await
    }
}

fn decode_section<U: DeserializeOwned>(hot: &Value, section: &str) -> Result<U> {
    let live = hot.as_object().context("invalid hot configuration")?;
    ensure!(live.keys().all(|k| k == section), "unhandled hot section");
    // An absent section can clear the last optional field.
    let empty = json!({});
    U::deserialize(live.get(section).unwrap_or(&empty))
        .map_err(|_| anyhow::anyhow!("invalid hot section"))
}

impl ConfigSchema {
    /// Load an existing slot or enroll from a shared profile. Never fall back
    /// to files when the binding, identity or contract cannot be verified.
    pub async fn load<T>(
        &'static self,
        path: &Path,
        build: &str,
        decode: fn(Value) -> Result<T>,
        legacy: Option<Legacy>,
    ) -> Result<(T, Watch<T>)> {
        let doc: Value = serde_json::from_slice(&fs::read(path)?)
            .map_err(|_| anyhow::anyhow!("invalid profile"))?;
        let enrolled = doc.get("enrollment").is_some();
        let (client, profile, first) = if enrolled {
            let shared: SharedProfile = serde_json::from_value(doc)
                .map_err(|_| anyhow::anyhow!("invalid enrollment profile"))?;
            ensure!(
                shared.enrollment.contract.version == "2",
                "automatic enrollment requires v2"
            );
            let dir = shared.enrollment.state_dir.clone();
            let mut client = MeridianClient::enroll(shared.enrollment, build.into()).await?;
            let first = client.start().await?;
            let anchor = first.sets["binding"]["anchor"]
                .as_str()
                .context("missing resource anchor")?;
            pin_anchor(&dir, anchor)?;
            let profile = Profile {
                client: client.bootstrap().clone(),
                deployment: json!({}),
                resources_sha256: anchor.into(),
                overrides: Some(shared.overrides.unwrap_or_else(|| json!({}))),
            };
            (client, profile, first)
        } else {
            let p: Profile =
                serde_json::from_value(doc).map_err(|_| anyhow::anyhow!("invalid profile"))?;
            let mut client =
                MeridianClient::new(p.client.clone(), build.into())?.with_automatic_rotation();
            let first = client.start().await?;
            (client, p, first)
        };
        let binding = Binding {
            profile,
            enrolled,
            schema: self,
            decode,
            legacy,
        };
        let (cfg, initial, active) = binding.read(&first)?;
        Ok((
            cfg,
            Watch {
                client,
                state: State {
                    binding,
                    contract: first.contract,
                    initial,
                    active,
                },
            },
        ))
    }

    /// Build a provisioning document and verify that no application values
    /// disappear in the managed round trip.
    pub fn bundle<T>(
        &self,
        input: Value,
        deployment: Value,
        pin: String,
        decode: fn(Value) -> Result<T>,
    ) -> Result<Value> {
        let mut sets = self.to_sets(&input)?;
        sets["binding"]["anchor"] = json!(pin);
        self.project(&sets)?;
        let mut roundtrip = self.assemble(&sets);
        ensure!(
            strip_nulls(input) == strip_nulls(roundtrip.clone()),
            "managed roundtrip"
        );
        self.layout.defaults(&mut roundtrip);
        decode(roundtrip)?;
        Ok(
            json!({"sets":sets,"schema":self.schema(),"deployment":deployment,"resources_sha256":pin}),
        )
    }
}
fn strip_nulls(mut value: Value) -> Value {
    if let Some(map) = value.as_object_mut() {
        for v in map.values_mut() {
            *v = strip_nulls(v.take());
        }
        map.retain(|_, v| !v.is_null() && v != &json!({}));
    }
    value
}
fn pin_anchor(dir: &Path, anchor: &str) -> Result<()> {
    ensure!(
        anchor.len() == 64 && anchor.bytes().all(|b| b.is_ascii_hexdigit()),
        "invalid resource anchor"
    );
    let path = dir.join("binding");
    if !path.try_exists()? {
        let temp = dir.join("binding.tmp");
        std::fs::write(&temp, anchor)?;
        std::fs::rename(temp, &path)?;
    }
    ensure!(
        std::fs::read_to_string(path)? == anchor,
        "deployment target mismatch"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::LazyLock;

    #[test]
    fn default_mount_and_legacy_binding_never_fall_back_on_missing_profiles() {
        let root = std::env::temp_dir().join(format!("meridian-discovery-{}", std::process::id()));
        let local = root.join(".meridian/local-1.json");
        let mounted = root.join("run/meridian/profile.json");
        assert_eq!(discover_binding(&local, &mounted).unwrap(), None);
        fs::create_dir_all(mounted.parent().unwrap()).unwrap();
        assert_eq!(
            discover_binding(&local, &mounted).unwrap(),
            Some(mounted.clone())
        );
        assert!(Profile::read(&mounted).is_err());
        fs::create_dir(local.parent().unwrap()).unwrap();
        assert!(discover_binding(&local, &mounted).is_err());
        fs::remove_dir(mounted.parent().unwrap()).unwrap();
        assert_eq!(discover_binding(&local, &mounted).unwrap(), Some(local));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn typed_section_clears_optional_values_and_rejects_unhandled_updates() {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Live {
            label: Option<String>,
        }
        let read = |hot| decode_section::<Live>(&hot, "worker");
        assert_eq!(
            read(json!({"worker":{"label":"x"}}))
                .unwrap()
                .label
                .as_deref(),
            Some("x")
        );
        assert!(read(json!({})).unwrap().label.is_none());
        assert!(
            read(json!({"worker":{"label":null}}))
                .unwrap()
                .label
                .is_none()
        );
        assert!(read(json!({"worker":{"label":4}})).is_err());
        assert!(read(json!({"worker":{"secret":"x"}})).is_err());
        assert!(read(json!({"worker":{}, "other":{"name":"changed"}})).is_err());
    }

    #[test]
    fn registered_instance_pins_first_anchor_across_restarts() {
        let dir = std::env::temp_dir().join(format!("meridian-pin-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let anchor = "a".repeat(64);
        assert!(pin_anchor(&dir, "").is_err());
        pin_anchor(&dir, &anchor).unwrap();
        pin_anchor(&dir, &anchor).unwrap();
        assert!(pin_anchor(&dir, &"b".repeat(64)).is_err());
        std::fs::remove_file(dir.join("binding")).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    static SCHEMA: LazyLock<ConfigSchema> = LazyLock::new(|| {
        ConfigSchema::managed([
            (
                "worker.label".into(),
                json!({"$group":"live","kind":"string","nullable":true,"mode":"hot","max":10}),
            ),
            (
                "worker.port".into(),
                json!({"kind":"integer","mode":"restart","$override":"overridable","min":1}),
            ),
            (
                "worker.secret".into(),
                json!({"kind":"string","mode":"coordinated","access":"secret"}),
            ),
        ])
        .unwrap()
    });

    fn fixture() -> (State<Value>, Snapshot) {
        let profile: Profile = serde_json::from_value(json!({
            "client":{"endpoint":"http://localhost:1234","deployment":"test","instance":"one",
            "scope":{"project":"1","environment":"1","application":"1","cluster":"1"},
            "supported":[{"version":"2","digest":"test"}],"credential_file":"unused"},
            "deployment":{},"resources_sha256":"a".repeat(64),"overrides":{"worker":{"port":2}}
        }))
        .unwrap();
        let snap = Snapshot {
            scope: profile.client.scope.clone(),
            deployment: "test".into(),
            contract: profile.client.supported[0].clone(),
            version: "1".into(),
            release_id: "1".into(),
            mode: "hot".into(),
            sets: json!({"worker":{"port":1,"secret":"test"},"live":{"label":"first"},"binding":{"anchor":"a".repeat(64)}}),
        };
        let binding = Binding {
            schema: &SCHEMA,
            profile,
            enrolled: false,
            legacy: None,
            decode: Ok,
        };
        let (cfg, initial, active) = binding.read(&snap).unwrap();
        assert_eq!(cfg["worker"]["port"], 2);
        assert_eq!(active, json!({"worker":{"label":"first"}}));
        (
            State {
                binding,
                contract: snap.contract.clone(),
                initial,
                active,
            },
            snap,
        )
    }

    #[test]
    fn hot_callbacks_are_atomic_selective_and_restore_startup_values() {
        let (mut state, mut next) = fixture();
        next.sets["live"]["extra"] = json!(42);
        let mut calls = Vec::new();
        let mut record = |v: &Value| {
            calls.push(v.clone());
            Ok(())
        };
        assert_eq!(state.apply(&next, &mut record).unwrap(), Apply::Active);
        next.sets["live"]["label"] = json!("second");
        assert!(
            state
                .apply(&next, &mut |_| anyhow::bail!("rejected"))
                .is_err()
        );
        assert_eq!(state.apply(&next, &mut record).unwrap(), Apply::Active);
        next.sets["live"]["label"] = json!(true);
        assert!(state.apply(&next, &mut record).is_err());
        next.sets["live"]["label"] = Value::Null;
        next.sets["worker"]["port"] = json!(3);
        assert_eq!(state.apply(&next, &mut record).unwrap(), Apply::Restart);
        next.sets["worker"]["port"] = json!(1);
        assert_eq!(state.apply(&next, &mut record).unwrap(), Apply::Active);
        next.sets["live"]["label"] = json!("first");
        assert_eq!(state.apply(&next, &mut record).unwrap(), Apply::Active);
        assert_eq!(
            calls,
            vec![
                json!({"worker":{"label":"second"}}),
                json!({"worker":{"label":null}}),
                json!({"worker":{"label":"first"}})
            ]
        );
    }

    #[test]
    fn live_snapshots_validate_before_replacing_and_keep_instance_overrides() {
        let (mut state, mut next) = fixture();
        state.binding.decode = |value| {
            ensure!(value["worker"]["label"] != "invalid", "business rule");
            Ok(value)
        };
        let mut seen = Vec::new();
        let mut install = |cfg: Value| {
            assert_eq!(cfg["worker"]["port"], 2);
            seen.push(cfg["worker"]["label"].clone());
            Ok(())
        };
        next.sets["custom"] = json!({"unknown":42});
        assert_eq!(
            state.apply_config(&next, &mut install).unwrap(),
            Apply::Active
        );
        next.sets["live"]["label"] = json!("invalid");
        assert!(state.apply_config(&next, &mut install).is_err());
        next.sets["live"]["label"] = json!("second");
        next.sets["worker"]["port"] = json!(3);
        assert_eq!(
            state.apply_config(&next, &mut install).unwrap(),
            Apply::Restart
        );
        next.sets["worker"]["port"] = json!(1);
        assert!(
            state
                .apply_config(&next, &mut |_| anyhow::bail!("rejected"))
                .is_err()
        );
        assert_eq!(
            state.apply_config(&next, &mut install).unwrap(),
            Apply::Active
        );
        assert_eq!(
            state.apply_config(&next, &mut install).unwrap(),
            Apply::Active
        );
        next.sets["live"]["label"] = Value::Null;
        assert_eq!(
            state.apply_config(&next, &mut install).unwrap(),
            Apply::Active
        );
        next.sets["live"]["label"] = json!("first");
        assert_eq!(
            state.apply_config(&next, &mut install).unwrap(),
            Apply::Active
        );
        next.sets["binding"]["anchor"] = json!("b".repeat(64));
        assert!(state.apply_config(&next, &mut install).is_err());
        assert_eq!(seen, [json!("second"), Value::Null, json!("first")]);
    }

    #[test]
    fn binding_mismatch_and_unauthorized_overrides_are_rejected() {
        let (mut state, mut next) = fixture();
        assert!(!SCHEMA.schema().to_string().contains('$'));
        for invalid in [
            json!({"worker":{"secret":"x"}}),
            json!({"worker":{"port":0}}),
            json!({"worker":{"label":"x"}}),
        ] {
            assert!(SCHEMA.with_overrides(&next.sets, &invalid, None).is_err());
        }
        next.sets["binding"]["anchor"] = json!("b".repeat(64));
        assert!(
            state
                .apply(&next, &mut |_| panic!("unexpected callback"))
                .is_err()
        );
    }
}
