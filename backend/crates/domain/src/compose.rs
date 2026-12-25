pub mod directory;
pub mod env;
pub mod services;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};

pub const COMPOSE_FILES: [&str; 4] = [
    "compose.yaml",
    "compose.yml",
    "docker-compose.yaml",
    "docker-compose.yml",
];

pub fn project_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with(['-', '_'])
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Document {
    pub files: Vec<File>,
    pub env: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private_env: Option<env::Environment>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub directories: Vec<String>,
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct File {
    pub name: String,
    pub text: String,
}
impl Document {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            (1..=8).contains(&self.files.len())
                && self.files.iter().all(|f| f.name.len() <= 128
                    && (f.name.ends_with(".yaml") || f.name.ends_with(".yml"))
                    && f.name
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                    && !f.text.trim().is_empty())
                && serde_json::to_vec(self)?.len() <= 400_000,
            "invalid"
        );
        Ok(())
    }
    pub fn same_files(&self, other: &Self) -> bool {
        self.files
            .iter()
            .map(|f| &f.name)
            .eq(other.files.iter().map(|f| &f.name))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Discovery {
    pub key: String,
    pub total: usize,
    pub running: usize,
    pub blocked: bool,
}

impl Discovery {
    pub fn valid(&self) -> bool {
        self.key.len() == 64
            && self.key.bytes().all(|b| b.is_ascii_hexdigit())
            && self.total > 0
            && self.running <= self.total
    }
}

pub fn protected(name: &str) -> bool {
    matches!(
        name,
        "meridian" | "meridian-local" | "meridian-production" | "openresty"
    )
}
