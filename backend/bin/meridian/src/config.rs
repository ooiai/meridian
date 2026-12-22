use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    env, fs,
    net::SocketAddr,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub server: Server,
    pub database: Database,
    pub redis: Address,
    pub security: Security,
    pub admin: Admin,
    pub log: Log,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Server {
    pub deployment: String,
    pub origin: String,
    pub admin_bind: String,
    pub machine_bind: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Database {
    url: String,
    pub min_connections: u32,
    pub max_connections: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Address {
    url: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Security {
    master_key_file: PathBuf,
    #[serde(default)]
    pub slider_captcha_enabled: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Admin {
    pub username: String,
    password_file: Option<PathBuf>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Log {
    pub level: String,
}

fn secret(path: &Path) -> Result<String> {
    let value = fs::read_to_string(path)?;
    ensure!(!value.trim().is_empty(), "empty secret");
    Ok(value.trim().to_owned())
}

fn address(value: &str, schemes: &[&str]) -> Result<String> {
    let parsed = url::Url::parse(value)?;
    ensure!(
        schemes.contains(&parsed.scheme()) && parsed.host().is_some(),
        "invalid endpoint"
    );
    Ok(value.to_owned())
}

// Translate only the local deployment's known endpoints. Never retry another database.
fn local_endpoint(
    value: &mut String,
    docker: bool,
    published: u16,
    service: &str,
    port: u16,
) -> Result<()> {
    let mut url = url::Url::parse(value)?;
    let host = url.host_str().context("missing host")?;
    let (target, new_port) = match (docker, host) {
        (true, "127.0.0.1" | "localhost" | "[::1]") if url.port() == Some(published) => {
            (service, Some(port))
        }
        (true, "127.0.0.1" | "localhost" | "[::1]") => ("host.docker.internal", None),
        (false, "host.docker.internal") => ("127.0.0.1", None),
        (false, name) if name == service && url.port().unwrap_or(port) == port => {
            ("127.0.0.1", Some(published))
        }
        _ => return Ok(()),
    };
    url.set_host(Some(target))?;
    if let Some(p) = new_port {
        url.set_port(Some(p))
            .map_err(|_| anyhow::anyhow!("invalid port"))?;
    }
    *value = url.into();
    Ok(())
}

impl Config {
    pub fn load() -> Result<Self> {
        if let Some(path) = env::var_os("MERIDIAN_CONFIG_FILE") {
            return Self::file(Path::new(&path));
        }
        // Legacy CLI, including restore jobs, must not silently use a nearby YAML.
        if [
            "MERIDIAN_DEPLOYMENT",
            "MERIDIAN_DATABASE_FILE",
            "MERIDIAN_REDIS_FILE",
            "MERIDIAN_KEY_FILE",
        ]
        .iter()
        .any(|k| env::var_os(k).is_some())
        {
            let setting = |k, default: &str| env::var(k).unwrap_or_else(|_| default.to_owned());
            return Ok(Self {
                server: Server {
                    deployment: env::var("MERIDIAN_DEPLOYMENT")?,
                    origin: setting("MERIDIAN_ORIGIN", "http://meridian.localhost:8608"),
                    admin_bind: setting("MERIDIAN_ADMIN_BIND", "127.0.0.1:6621"),
                    machine_bind: setting("MERIDIAN_MACHINE_BIND", "127.0.0.1:6622"),
                },
                database: Database {
                    url: secret(Path::new(&env::var("MERIDIAN_DATABASE_FILE")?))?,
                    min_connections: 0,
                    max_connections: 10,
                },
                redis: Address {
                    url: secret(Path::new(&env::var("MERIDIAN_REDIS_FILE")?))?,
                },
                security: Security {
                    slider_captcha_enabled: setting("MERIDIAN_SLIDER_CAPTCHA_ENABLED", "false")
                        .parse()?,
                    master_key_file: env::var("MERIDIAN_KEY_FILE")?.into(),
                },
                admin: Admin {
                    username: "developer".into(),
                    password_file: env::var_os("MERIDIAN_PASSWORD_FILE").map(Into::into),
                },
                log: Log {
                    level: "info".into(),
                },
            });
        }
        Self::file(Path::new("backend/config.yml"))
    }

    fn file(path: &Path) -> Result<Self> {
        let mut cfg = Self::parse(&fs::read_to_string(path)?, path.parent().context("path")?)?;
        let local_docker = env::var("MERIDIAN_LOCAL_DOCKER").as_deref() == Ok("1");
        let compose = env::var("MERIDIAN_COMPOSE").as_deref() == Ok("1");
        let local = cfg.server.deployment == "local-test";
        ensure!(!local_docker || local, "local deployment");
        if local && (local_docker || !compose) {
            local_endpoint(
                &mut cfg.database.url,
                local_docker,
                35471,
                "meridian-local-pg",
                5432,
            )?;
            local_endpoint(
                &mut cfg.redis.url,
                local_docker,
                35472,
                "meridian-local-redis",
                6379,
            )?;
        }
        if local_docker {
            cfg.server.admin_bind = "0.0.0.0:6621".into();
            cfg.server.machine_bind = "0.0.0.0:6622".into();
        }
        if compose {
            ensure!(
                cfg.server.admin_bind == "0.0.0.0:6621"
                    && cfg.server.machine_bind == "0.0.0.0:6622",
                "compose listeners"
            );
        }
        Ok(cfg)
    }

    fn parse(data: &str, base: &Path) -> Result<Self> {
        let mut cfg: Self =
            serde_yaml::from_str(data).map_err(|_| anyhow::anyhow!("invalid YAML"))?;
        let s = &cfg.server;
        let origin = url::Url::parse(&s.origin)?;
        ensure!(
            origin.origin().ascii_serialization() == s.origin
                && (origin.scheme() == "https"
                    || (origin.scheme() == "http"
                        && matches!(origin.host_str(), Some("meridian.localhost" | "127.0.0.1"))
                        && origin.port().is_some())),
            "origin"
        );
        let a = s.admin_bind.parse::<SocketAddr>()?;
        let b = s.machine_bind.parse::<SocketAddr>()?;
        ensure!(
            a != b
                && a.port() > 0
                && b.port() > 0
                && meridian_domain::code(&s.deployment)
                && meridian_domain::code(&cfg.admin.username),
            "server"
        );
        ensure!(
            cfg.database.max_connections > 0
                && cfg.database.min_connections <= cfg.database.max_connections,
            "pool"
        );
        cfg.security.master_key_file = base.join(&cfg.security.master_key_file);
        if let Some(p) = &mut cfg.admin.password_file {
            *p = base.join(&*p);
        }
        Ok(cfg)
    }

    pub fn postgres(&self) -> Result<String> {
        address(&self.database.url, &["postgres", "postgresql"])
    }
    pub fn cache(&self) -> Result<String> {
        address(&self.redis.url, &["redis", "rediss"])
    }
    pub fn key(&self) -> Result<[u8; 32]> {
        hex::decode(secret(&self.security.master_key_file)?)?
            .try_into()
            .map_err(|_| anyhow::anyhow!("key"))
    }
    pub fn password(&self) -> Result<String> {
        secret(
            self.admin
                .password_file
                .as_deref()
                .context("password file")?,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const LOCAL: &str = include_str!("../../../config.example.yml");
    const EXTERNAL: &str = include_str!("../../../config.production.example.yml");

    #[test]
    fn template_paths_and_external_connections() {
        let local = Config::parse(LOCAL, Path::new("/work/backend")).unwrap();
        assert_eq!(
            local.postgres().unwrap(),
            "postgres://postgres@127.0.0.1:35471/meridian"
        );
        assert_eq!(local.cache().unwrap(), "redis://127.0.0.1:35472/0");
        let cfg = Config::parse(EXTERNAL, Path::new("/etc/meridian")).unwrap();
        assert!(!local.security.slider_captcha_enabled);
        assert!(cfg.security.slider_captcha_enabled);
        let enabled = LOCAL.replace(
            "slider_captcha_enabled: false",
            "slider_captcha_enabled: true",
        );
        assert!(
            Config::parse(&enabled, Path::new("."))
                .unwrap()
                .security
                .slider_captcha_enabled
        );
        assert!(cfg.postgres().is_ok() && cfg.cache().is_ok());
        assert_eq!(
            cfg.security.master_key_file,
            PathBuf::from("/etc/meridian/master.key")
        );
    }

    #[test]
    fn bundled_addresses_roundtrip_between_native_and_docker() {
        let mut pg = "postgres://user:a%40b@127.0.0.1:35471/db?sslmode=prefer".to_owned();
        local_endpoint(&mut pg, true, 35471, "meridian-local-pg", 5432).unwrap();
        assert_eq!(
            pg,
            "postgres://user:a%40b@meridian-local-pg:5432/db?sslmode=prefer"
        );
        let mut redis = "redis://localhost:35472/2".to_owned();
        local_endpoint(&mut redis, true, 35472, "meridian-local-redis", 6379).unwrap();
        assert_eq!(redis, "redis://meridian-local-redis:6379/2");
        local_endpoint(&mut redis, false, 35472, "meridian-local-redis", 6379).unwrap();
        assert_eq!(redis, "redis://127.0.0.1:35472/2");
    }

    #[test]
    fn host_gateway_preserves_credentials_port_and_database() {
        let mut url = "redis://user:a%40b@127.0.0.1:6380/2".to_owned();
        local_endpoint(&mut url, true, 35472, "meridian-local-redis", 6379).unwrap();
        assert_eq!(url, "redis://user:a%40b@host.docker.internal:6380/2");
        local_endpoint(&mut url, false, 35472, "meridian-local-redis", 6379).unwrap();
        assert_eq!(url, "redis://user:a%40b@127.0.0.1:6380/2");
        for endpoint in [
            "rediss://remote.test:35472/1",
            "redis://cache:6379/2",
            "redis://host.docker.internal:35472/0",
        ] {
            let mut actual = endpoint.to_owned();
            local_endpoint(&mut actual, true, 35472, "meridian-local-redis", 6379).unwrap();
            assert_eq!(actual, endpoint);
        }
    }

    #[test]
    fn ambiguous_or_invalid_settings_fail_closed() {
        for bad in [
            LOCAL.replace("min_connections: 0", "min_connections: 11"),
            LOCAL.replace("8608", "8608/other"),
            LOCAL.replace("  username:", "  unknown:"),
            LOCAL.replace(
                "slider_captcha_enabled: false",
                "slider_captcha_enabled: typo",
            ),
            LOCAL.replace("6622", "6621"),
        ] {
            assert!(Config::parse(&bad, Path::new(".")).is_err());
        }
        let mut cfg = Config::parse(EXTERNAL, Path::new(".")).unwrap();
        cfg.redis.url = "rediss://cache.example.invalid:6379/0".into();
        assert!(cfg.cache().is_ok());
        cfg.database.url = cfg.redis.url.clone();
        assert!(cfg.postgres().is_err());
    }
}
