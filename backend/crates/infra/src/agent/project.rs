use anyhow::{Context, Result, bail, ensure};
use meridian_domain::compose::{Document, File, project_name};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Project {
    dir: PathBuf,
    files: Vec<String>,
    #[serde(default)]
    public_env: BTreeSet<String>,
}

fn identifier(key: &str) -> bool {
    !key.is_empty()
        && !key.starts_with('-')
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
fn sensitive(text: &str) -> bool {
    let upper = text.to_ascii_uppercase();
    [
        "PASSWORD",
        "PASSWD",
        "SECRET",
        "TOKEN",
        "PRIVATE_KEY",
        "API_KEY",
        "CREDENTIAL",
        "PRIVATE KEY",
        "DATABASE_URL",
        "ACCESS_KEY",
        "AUTHORIZATION",
        "BEARER ",
        "JWT_KEY",
    ]
    .iter()
    .any(|key| upper.contains(key))
}

// Only simple public assignments are exported. Retain all private lines on host.
fn env_lines(text: &str) -> Result<BTreeMap<&str, &str>> {
    let mut lines = BTreeMap::new();
    for line in text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
    {
        let (key, val) = line.split_once('=').context("invalid")?;
        ensure!(
            identifier(key)
                && !key.starts_with("COMPOSE_")
                && !key.starts_with("DOCKER_")
                && !val.contains(['\0', '\r', '\'', '"', '`', '$'])
                && !val.ends_with('\\')
                && lines.insert(key, val).is_none(),
            "invalid"
        );
    }
    Ok(lines)
}

impl Project {
    pub fn check(&self, name: &str) -> Result<()> {
        ensure!(
            project_name(name)
                && self.dir.is_absolute()
                && self.dir.canonicalize()? == self.dir
                && !self.dir.to_string_lossy().contains([',', '\n', '\t'])
                && self
                    .files
                    .iter()
                    .all(|s| identifier(s) && (s.ends_with(".yml") || s.ends_with(".yaml")))
                && (1..=8).contains(&self.files.len())
                && self.files.iter().collect::<BTreeSet<_>>().len() == self.files.len()
                && self
                    .public_env
                    .iter()
                    .all(|k| identifier(k) && !sensitive(k)),
            "invalid project manifest"
        );
        Ok(())
    }

    fn merge_env(&self, original: &str, public: &str) -> Result<String> {
        ensure!(
            public
                .lines()
                .all(|l| l.trim().is_empty() || (!l.trim().starts_with('#') && !l.contains(" #"))),
            "invalid"
        );
        let values = env_lines(public)?;
        ensure!(
            values.keys().all(|k| self.public_env.contains(*k)),
            "invalid"
        );
        let mut out = String::new();
        let mut remaining = values;
        for line in original.split_inclusive('\n') {
            if let Some((key, _)) = line.trim().split_once('=')
                && self.public_env.contains(key)
            {
                if let Some(value) = remaining.remove(key) {
                    let ending = if line.ends_with("\r\n") {
                        "\r\n"
                    } else if line.ends_with('\n') {
                        "\n"
                    } else {
                        ""
                    };
                    let comment = line
                        .trim()
                        .split_once(" #")
                        .map_or(String::new(), |(_, s)| format!(" #{s}"));
                    out.push_str(&format!("{key}={value}{comment}{ending}"));
                }
            } else {
                out.push_str(line)
            }
        }
        for (key, val) in remaining {
            if !out.is_empty() && !out.ends_with('\n') {
                out.push('\n')
            }
            out.push_str(&format!("{key}={val}\n"));
        }
        env_lines(&out)?;
        Ok(out)
    }

    fn read(&self, name: &str) -> Result<Snapshot> {
        self.check(name)?;
        let mut files = Vec::new();
        for file in &self.files {
            let text = read_file(&self.dir.join(file))?;
            policy(&text)?;
            files.push(File {
                name: file.clone(),
                text,
            });
        }
        let env_path = self.dir.join(".env");
        let raw = match env_path.symlink_metadata() {
            Ok(_) => Some(read_file(&env_path)?),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
            Err(err) => return Err(err.into()),
        };
        let env = env_lines(raw.as_deref().unwrap_or_default())?
            .into_iter()
            .filter(|(k, _)| self.public_env.contains(*k))
            .map(|(k, v)| format!("{k}={}\n", v.split_once(" #").map_or(v, |(value, _)| value)))
            .collect();
        let doc = Document { files, env };
        doc.validate()?;
        let fingerprint = hex::encode(Sha256::digest(serde_json::to_vec(&(
            &self.dir, &doc, &raw,
        ))?));
        Ok(Snapshot {
            doc,
            raw,
            fingerprint,
        })
    }

    fn compose(&self, name: &str, source: &Path) -> Command {
        let mut command = docker();
        command
            .current_dir(&self.dir)
            .args(["compose", "--project-directory"])
            .arg(&self.dir)
            .args(["-p", name, "--env-file"]);
        let env = source.join(".env");
        command.arg(if env.exists() {
            env
        } else {
            PathBuf::from("/dev/null")
        });
        for file in &self.files {
            command.arg("-f").arg(source.join(file));
        }
        command
    }

    async fn hashes(&self, name: &str, source: &Path) -> Result<BTreeMap<String, String>> {
        let text = output(
            self.compose(name, source).args(["config", "--hash", "*"]),
            8,
        )
        .await?;
        text.lines()
            .map(|line| {
                let (service, hash) = line.split_once(' ').context("invalid")?;
                ensure!(identifier(service) && hash.len() == 64, "invalid");
                Ok((service.to_owned(), hash.to_owned()))
            })
            .collect()
    }

    // Never adopt a project by name alone. Match each existing container to
    // the ordered file list, directory and actual Compose service definition.
    async fn verify(&self, name: &str, hashes: &BTreeMap<String, String>) -> Result<()> {
        let fields = r#"{{.Label "com.docker.compose.project.config_files"}}{{"\t"}}{{.Label "com.docker.compose.project.working_dir"}}{{"\t"}}{{.Label "com.docker.compose.service"}}{{"\t"}}{{.Label "com.docker.compose.config-hash"}}{{"\t"}}{{.State}}"#;
        let data = output(
            docker().args([
                "ps",
                "-a",
                "--no-trunc",
                "--filter",
                &format!("label=com.docker.compose.project={name}"),
                "--format",
                fields,
            ]),
            8,
        )
        .await?;
        let paths = self
            .files
            .iter()
            .map(|f| self.dir.join(f).display().to_string())
            .collect::<Vec<_>>()
            .join(",");
        let mut seen = BTreeSet::new();
        for line in data.lines() {
            let cols = line.split('\t').collect::<Vec<_>>();
            ensure!(
                cols.len() == 5
                    && cols[0] == paths
                    && Path::new(cols[1]) == self.dir
                    && hashes.get(cols[2]).is_some_and(|h| h == cols[3])
                    && cols[4] == "running"
                    && seen.insert(cols[2]),
                "drift"
            );
        }
        ensure!(!seen.is_empty() && seen.len() == hashes.len(), "drift");
        Ok(())
    }

    async fn up(&self, name: &str, services: &[&str]) -> Result<()> {
        if !services.is_empty() {
            output(
                self.compose(name, &self.dir)
                    .args([
                        "up",
                        "-d",
                        "--no-deps",
                        "--no-build",
                        "--pull",
                        "never",
                        "--wait",
                        "--wait-timeout",
                        "30",
                    ])
                    .args(services),
                45,
            )
            .await?;
        }
        Ok(())
    }

    pub async fn run(&self, name: &str, job: &Value) -> Result<Value> {
        let before = self.read(name)?;
        let action = job["action"].as_str().context("invalid")?;
        if action != "import" {
            ensure!(job["fingerprint"] == before.fingerprint, "drift")
        }
        let hashes = self.hashes(name, &self.dir).await?;
        self.verify(name, &hashes).await?;
        if action == "import" {
            return Ok(
                json!({"detail":"imported","document":before.doc,"fingerprint":before.fingerprint}),
            );
        }
        let doc: Document = serde_json::from_value(job["document"].clone())?;
        doc.validate()?;
        ensure!(before.doc.same_files(&doc), "invalid");
        for f in &doc.files {
            policy(&f.text)?;
        }
        let raw = before.raw.as_deref().unwrap_or_default();
        let env = if doc.env == before.doc.env {
            raw.to_owned()
        } else {
            self.merge_env(raw, &doc.env)?
        };
        let staged = Stage::new(&self.dir, &doc, &env)?;
        let next = self.hashes(name, &staged.0).await?;
        ensure!(hashes.keys().eq(next.keys()), "invalid");
        let changed = hashes
            .keys()
            .filter(|s| hashes[*s] != next[*s])
            .map(String::as_str)
            .collect::<Vec<_>>();
        if action == "preview" {
            return Ok(
                json!({"detail":if changed.is_empty(){"unchanged"}else{"validated"},"services":changed}),
            );
        }
        ensure!(
            matches!(action, "deploy" | "rollback") && job["services"] == json!(changed),
            "drift"
        );
        let backup = Stage::new(
            &self.dir,
            &before.doc,
            before.raw.as_deref().unwrap_or_default(),
        )?;
        self.verify(name, &hashes).await?;
        ensure!(self.read(name)?.fingerprint == before.fingerprint, "drift");
        let changes = doc
            .files
            .iter()
            .zip(&before.doc.files)
            .filter(|(a, b)| a != b)
            .map(|(a, _)| a.name.as_str())
            .chain((before.raw.as_deref().unwrap_or_default() != env).then_some(".env"))
            .collect::<Vec<_>>();
        let applied = async {
            staged.install(&self.dir, &changes, false)?;
            self.up(name, &changed).await?;
            self.verify(name, &next).await?;
            self.read(name)
        }
        .await;
        match applied {
            Ok(snapshot) => Ok(
                json!({"detail":"applied","fingerprint":snapshot.fingerprint,"document":snapshot.doc}),
            ),
            Err(_) => {
                if backup
                    .install(&self.dir, &changes, before.raw.is_none())
                    .is_err()
                    || self.up(name, &changed).await.is_err()
                    || self.verify(name, &hashes).await.is_err()
                {
                    std::mem::forget(backup);
                    bail!("recovery_required")
                }
                bail!("restored")
            }
        }
    }
}

struct Snapshot {
    doc: Document,
    raw: Option<String>,
    fingerprint: String,
}

fn read_file(path: &Path) -> Result<String> {
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_file() && meta.nlink() == 1 && meta.len() <= 400_000,
        "invalid"
    );
    Ok(fs::read_to_string(path)?)
}

fn docker() -> Command {
    let mut cmd = Command::new("docker");
    cmd.kill_on_drop(true)
        .env_clear()
        .env("PATH", "/usr/local/bin:/usr/bin:/bin")
        .env("HOME", "/nonexistent");
    cmd
}
async fn output(cmd: &mut Command, secs: u64) -> Result<String> {
    let result = tokio::time::timeout(Duration::from_secs(secs), cmd.output())
        .await
        .context("unavailable")??;
    ensure!(result.status.success(), "invalid");
    Ok(String::from_utf8(result.stdout)?)
}

// Staged files stay on the same filesystem. Compose receives the original
// project directory even when validating a candidate.
struct Stage(PathBuf);
impl Stage {
    fn new(dir: &Path, doc: &Document, env: &str) -> Result<Self> {
        let path = dir.join(format!(".meridian-{:032x}", rand::random::<u128>()));
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        let stage = Self(path);
        for (name, text) in doc
            .files
            .iter()
            .map(|f| (f.name.as_str(), f.text.as_str()))
            .chain([(".env", env)])
        {
            let mut f = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(stage.0.join(name))?;
            f.write_all(text.as_bytes())?;
            if let Ok(m) = dir.join(name).symlink_metadata() {
                ensure!(
                    m.is_file() && m.uid() == f.metadata()?.uid() && m.gid() == f.metadata()?.gid(),
                    "invalid"
                );
                f.set_permissions(fs::Permissions::from_mode(m.permissions().mode() & 0o777))?;
            }
            f.sync_all()?;
        }
        Ok(stage)
    }
    fn install(&self, dir: &Path, changes: &[&str], remove_env: bool) -> Result<()> {
        for &file in changes {
            let dest = dir.join(file);
            if file == ".env" && remove_env {
                if dest.exists() {
                    fs::remove_file(dest)?
                }
            } else {
                fs::rename(self.0.join(file), dest)?
            }
        }
        Ok(())
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

// Fail closed before invoking the Compose parser. No host files, plugins,
// builds, external networks, mounts, devices or privileged service options.
fn policy(text: &str) -> Result<()> {
    let root: Value = serde_yaml::from_str(text)?;
    let map = root.as_object().context("invalid")?;
    ensure!(
        map.keys()
            .all(|k| matches!(k.as_str(), "version" | "name" | "services" | "volumes")),
        "invalid"
    );
    if let Some(volumes) = map.get("volumes") {
        ensure!(
            volumes
                .as_object()
                .context("invalid")?
                .iter()
                .all(|(k, v)| identifier(k) && (v.is_null() || v == &json!({}))),
            "invalid"
        )
    }
    for (name, svc) in root["services"].as_object().context("invalid")? {
        ensure!(identifier(name), "invalid");
        for (key, value) in svc.as_object().context("invalid")? {
            match key.as_str() {
                "image" | "restart" | "ports" | "expose" | "command" | "entrypoint"
                | "healthcheck" | "depends_on" | "environment" | "user" | "working_dir"
                | "read_only" | "init" | "stop_grace_period" | "mem_limit" | "cpus"
                | "hostname" | "container_name" => {}
                "volumes" => {
                    for v in value.as_array().context("invalid")? {
                        let (source, dest) = v
                            .as_str()
                            .context("invalid")?
                            .split_once(':')
                            .context("invalid")?;
                        ensure!(
                            identifier(source)
                                && source.as_bytes()[0].is_ascii_alphanumeric()
                                && dest.starts_with('/')
                                && !dest.contains('$'),
                            "invalid"
                        )
                    }
                }
                _ => bail!("invalid"),
            }
        }
    }
    for line in text.lines() {
        if sensitive(line) {
            let (_, value) = line.split_once([':', '=']).context("invalid")?;
            let value = value.trim().trim_matches(['\'', '"']);
            ensure!(
                value.starts_with("${")
                    && value.ends_with('}')
                    && identifier(&value[2..value.len() - 1]),
                "invalid"
            );
        }
    }
    ensure!(!text.contains("://") || !text.contains('@'), "invalid");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (Project, Stage) {
        let dir = std::env::temp_dir().join(format!("meridian-{:032x}", rand::random::<u128>()));
        fs::create_dir(&dir).unwrap();
        let project = Project {
            dir: dir.clone(),
            files: vec!["compose.yml".into(), "override.yaml".into()],
            public_env: BTreeSet::from(["MODE".into()]),
        };
        for file in &project.files {
            fs::write(dir.join(file), "services:\n  api:\n    image: sample\n").unwrap();
        }
        (project, Stage(dir))
    }

    #[test]
    fn local_only_values_and_comments_never_enter_document() {
        let (project, _cleanup) = fixture();
        let original = "# local\r\nMODE=base # annotation\r\nLOCAL=unchanged\r\n";
        fs::write(project.dir.join(".env"), original).unwrap();
        let before = project.read("sample").unwrap();
        assert_eq!(before.doc.env, "MODE=base\n");
        assert_eq!(before.doc.files[1].name, "override.yaml");
        let merged = project.merge_env(original, "MODE=next").unwrap();
        assert_eq!(merged, original.replace("base", "next"));
        fs::write(
            project.dir.join(".env"),
            original.replace("unchanged", "changed"),
        )
        .unwrap();
        let after = project.read("sample").unwrap();
        assert_ne!(before.fingerprint, after.fingerprint);
        assert_eq!(before.doc, after.doc);
        for bad in [
            "LOCAL=1",
            "MODE=1\nMODE=2",
            "MODE=$LOCAL",
            "COMPOSE_FILE=other",
            "DOCKER_HOST=other",
        ] {
            assert!(project.merge_env(original, bad).is_err());
        }
    }

    #[test]
    fn rejects_outside_paths_and_symlinks_before_compose_runs() {
        let (mut project, _cleanup) = fixture();
        std::os::unix::fs::symlink("compose.yml", project.dir.join(".env")).unwrap();
        assert!(project.read("sample").is_err());
        project.files[0] = "../compose.yml".into();
        assert!(project.check("sample").is_err());
        assert!(!project_name("--help"));
    }

    #[test]
    fn no_host_access_or_inline_secrets() {
        for setting in [
            "privileged: true",
            "build: .",
            "network_mode: host",
            "env_file: ../file",
            "volumes: [/var/run/docker.sock:/socket]",
            "environment: {PASSWORD: value}",
            "extends: {file: path}",
            "post_start: []",
        ] {
            assert!(
                policy(&format!("services:\n  api:\n    {setting}")).is_err(),
                "{setting}"
            );
        }
        assert!(policy("include: [other.yaml]\nservices: {}").is_err());
        assert!(policy("services:\n  api:\n    environment:\n      PASSWORD: ${PASSWORD}").is_ok());
    }

    #[test]
    fn failed_install_can_restore_previous_files_and_missing_env() {
        let (project, _cleanup) = fixture();
        let before = project.read("sample").unwrap();
        let mut next = before.doc.clone();
        next.files[1].text.push_str("# update\n");
        let prior = Stage::new(&project.dir, &before.doc, "").unwrap();
        let staged = Stage::new(&project.dir, &next, "MODE=next").unwrap();
        let changes = ["override.yaml", ".env"];
        staged.install(&project.dir, &changes, false).unwrap();
        assert_ne!(
            project.read("sample").unwrap().fingerprint,
            before.fingerprint
        );
        prior.install(&project.dir, &changes, true).unwrap();
        assert_eq!(
            project.read("sample").unwrap().fingerprint,
            before.fingerprint
        );
    }
}
