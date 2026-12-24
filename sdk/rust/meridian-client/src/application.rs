//! Typed application entry point shared by runtime, import and upgrade.
use crate::{
    MeridianClient,
    config::ConfigSchema,
    managed::{Profile, Watch},
};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{ffi::OsString, fs, path::Path};

/// Construct one application descriptor per call site. Validation runs after
/// deserialization on both imported and remotely loaded configurations.
#[macro_export]
macro_rules! application {
    ($config:ty $(, $validate:path)? $(,)?) => {{
        static APP: ::std::sync::LazyLock<$crate::Meridian<$config>> =
            ::std::sync::LazyLock::new(|| {
                #[allow(unused_imports)]
                use $crate::application::NoConversions as _;
                let mut app = $crate::Meridian::new(
                    <$config>::meridian_fields(),
                    <$config>::MERIDIAN_V1_HASH,
                    env!("CARGO_PKG_VERSION"),
                    |value| {
                        let cfg: $config = $crate::application::decode(value)?;
                        $($validate(&cfg)?;)?
                        Ok(cfg)
                    },
                ).expect("invalid Meridian configuration declaration");
                <$config>::meridian_conversions(|name, fields, convert| {
                    app.schema.add_legacy(name, fields, convert);
                });
                app
            });
        &*APP
    }};
}

// Older derive versions only generated meridian_fields and MERIDIAN_V1_HASH.
#[doc(hidden)]
pub trait NoConversions {
    fn meridian_conversions(
        _: impl FnMut(&'static str, Vec<(String, Value)>, fn(Value) -> serde_json::Result<Value>),
    ) {
    }
}
impl<T> NoConversions for T {}

#[doc(hidden)]
pub fn decode<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(|_| anyhow::anyhow!("invalid application configuration"))
}

pub struct Meridian<T> {
    pub schema: ConfigSchema,
    build: &'static str,
    decode: fn(Value) -> Result<T>,
}

impl<T> Meridian<T> {
    #[doc(hidden)]
    pub fn new(
        fields: Vec<(String, Value)>,
        hash: &'static [&'static str],
        build: &'static str,
        decode: fn(Value) -> Result<T>,
    ) -> Result<Self> {
        let mut schema = ConfigSchema::managed(fields)?;
        schema.layout.hash = hash;
        Ok(Self {
            schema,
            build,
            decode,
        })
    }

    pub async fn load(&'static self, path: &Path) -> Result<(T, Watch<T>)> {
        self.schema.load(path, self.build, self.decode, None).await
    }

    pub fn import(&self, mut input: Value) -> Result<Value> {
        let (local, pin) = self.schema.binding_parts(&input)?;
        self.schema.normalize(&mut input)?;
        // Check the source too: null removal during projection must not
        // turn an invalid application value into a valid default.
        let mut source = input.clone();
        self.schema.layout.defaults(&mut source);
        (self.decode)(source)?;
        self.schema.bundle(input, local, pin, self.decode)
    }

    pub async fn upgrade(&self, path: &Path) -> Result<Value> {
        let profile = Profile::read(path)?;
        let mut client = MeridianClient::new(profile.client.clone(), self.build.into())?;
        let snap = client.start().await?;
        let (input, _) = self.schema.legacy(&profile, &snap)?;
        let mut bundle = self.schema.bundle(
            input,
            profile.deployment,
            profile.resources_sha256,
            self.decode,
        )?;
        bundle["base"] = Value::String(snap.release_id);
        Ok(bundle)
    }

    /// Handle the existing CLI verbs. Never print configuration or overwrite a file.
    pub async fn command(&self, mut args: impl Iterator<Item = OsString>) -> Result<bool> {
        let Some(command) = args.next() else {
            return Ok(false);
        };
        let input = args.next().context("expected input file")?;
        let output = args.next().context("expected output file")?;
        ensure!(args.next().is_none(), "unexpected command arguments");
        let doc = if command == "meridian-import" {
            let yaml: serde_yaml::Value = serde_yaml::from_slice(&fs::read(input)?)
                .map_err(|_| anyhow::anyhow!("invalid YAML"))?;
            self.import(serde_json::to_value(yaml)?)?
        } else if command == "meridian-upgrade" {
            self.upgrade(Path::new(&input)).await?
        } else {
            anyhow::bail!("expected meridian-import or meridian-upgrade")
        };
        let mut options = fs::OpenOptions::new();
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        serde_json::to_writer(options.write(true).create_new(true).open(output)?, &doc)?;
        Ok(true)
    }
}
