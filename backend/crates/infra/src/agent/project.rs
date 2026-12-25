pub(super) mod launch;
use anyhow::{Context, Result, bail, ensure};
use meridian_domain::compose::{
    Document, File,
    env::{Environment, env_lines, identifier, private_value, sensitive},
    project_name,
    services::Changes,
};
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
    pub(super) dir: PathBuf,
    pub(super) files: Vec<String>,
    #[serde(default = "legacy_env", deserialize_with = "explicit_env")]
    pub(super) public_env: Option<BTreeSet<String>>,
}

// Never broaden an old allowlist when the optional public_env field was absent.
fn legacy_env() -> Option<BTreeSet<String>> {
    Some(BTreeSet::new())
}
fn explicit_env<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<BTreeSet<String>>, D::Error> {
    BTreeSet::deserialize(d).map(Some)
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
                    .flatten()
                    .all(|k| identifier(k) && !sensitive(k)),
            "invalid project manifest"
        );
        Ok(())
    }

    fn editable(&self, k: &str, v: &str) -> bool {
        identifier(k)
            && !sensitive(&format!("{k}="))
            && !private_value(v)
            && self.public_env.as_ref().is_none_or(|keys| keys.contains(k))
    }

    fn merge_env(&self, original: &str, public: &str) -> Result<String> {
        ensure!(
            public
                .lines()
                .all(|l| l.trim().is_empty() || (!l.trim().starts_with('#') && !l.contains(" #"))),
            "invalid"
        );
        let values = env_lines(public)?;
        ensure!(values.iter().all(|(k, v)| self.editable(k, v)), "secret");
        let existing = env_lines(original)?;
        ensure!(
            existing
                .iter()
                .all(|(k, v)| self.editable(k, v) || !values.contains_key(*k)),
            "secret"
        );
        let mut out = String::new();
        let mut remaining = values;
        for line in original.split_inclusive('\n') {
            if let Some((key, _)) = line.trim().split_once('=')
                && existing.get(key).is_some_and(|v| self.editable(key, v))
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
        self.snapshot(name, false)
    }

    fn snapshot(&self, name: &str, creating: bool) -> Result<Snapshot> {
        self.check(name)?;
        let mut files = Vec::new();
        let mut originals = Vec::new();
        for file in &self.files {
            let text = read_file(&self.dir.join(file))?;
            let display = redact(&text)?;
            policy(&text).context("unsupported")?;
            check_mounts(&text, &self.dir, creating.then_some("services: {}"), false)?;
            files.push(File {
                name: file.clone(),
                text: display,
            });
            originals.push(File {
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
        let private_env = self.public_env.is_none().then(|| Environment {
            source: raw.clone(),
        });
        let env = if let Some(snapshot) = &private_env {
            snapshot.split()?.0
        } else {
            env_lines(raw.as_deref().unwrap_or_default())?
                .into_iter()
                .filter(|(k, v)| self.editable(k, v))
                .map(|(k, v)| format!("{k}={v}\n"))
                .collect()
        };
        let doc = Document {
            files,
            env,
            private_env,
            directories: vec![],
        };
        doc.validate()?;
        let fingerprint = hex::encode(Sha256::digest(serde_json::to_vec(&(
            &self.dir, &originals, &raw,
        ))?));
        Ok(Snapshot {
            originals,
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
    async fn verify(
        &self,
        name: &str,
        hashes: &BTreeMap<String, String>,
        import: bool,
    ) -> Result<BTreeMap<String, String>> {
        let seen = self.containers(name, hashes, import, None).await?;
        ensure!(!seen.is_empty() && seen.len() == hashes.len(), "drift");
        Ok(seen)
    }

    async fn containers(
        &self,
        name: &str,
        hashes: &BTreeMap<String, String>,
        allow_stopped: bool,
        only: Option<&[String]>,
    ) -> Result<BTreeMap<String, String>> {
        let fields = r#"{{.Label "com.docker.compose.project.config_files"}}{{"\t"}}{{.Label "com.docker.compose.project.working_dir"}}{{"\t"}}{{.Label "com.docker.compose.service"}}{{"\t"}}{{.Label "com.docker.compose.config-hash"}}{{"\t"}}{{.State}}{{"\t"}}{{.ID}}"#;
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
        let mut seen = BTreeMap::new();
        for line in data.lines() {
            let cols = line.split('\t').collect::<Vec<_>>();
            if cols.len() == 6 && only.is_some_and(|list| !list.iter().any(|name| name == cols[2]))
            {
                continue;
            }
            ensure!(
                cols.len() == 6 && (allow_stopped || cols[4] == "running"),
                "stopped"
            );
            ensure!(
                cols.len() == 6
                    && cols[0] == paths
                    && Path::new(cols[1]) == self.dir
                    && hashes.get(cols[2]).is_some_and(|h| h == cols[3])
                    && cols[5].len() == 64
                    && cols[5].bytes().all(|c| c.is_ascii_hexdigit())
                    && seen
                        .insert(cols[2].to_owned(), cols[5].to_owned())
                        .is_none(),
                "drift"
            );
        }
        Ok(seen)
    }

    // Never use --remove-orphans or delete data volumes. Only touch the exact
    // containers verified against the project's files, directory and hashes.
    async fn retire(ids: &[&str]) -> Result<()> {
        if !ids.is_empty() {
            output(docker().args(["stop", "--time", "10"]).args(ids), 20).await?;
            output(docker().arg("rm").args(ids), 10).await?;
        }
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

    fn prepare_files(&self, doc: &mut Document, before: &Snapshot, restoring: bool) -> Result<()> {
        ensure!(before.doc.same_files(doc), "invalid");
        for ((f, visible), original) in doc
            .files
            .iter_mut()
            .zip(&before.doc.files)
            .zip(&before.originals)
        {
            if visible.text != original.text {
                f.text = restore_lines(&original.text, &visible.text, &f.text)?;
            } else {
                ensure!(redact(&f.text)? == f.text, "secret");
                policy(&f.text)?;
            }
            let candidate = check_mounts(&f.text, &self.dir, Some(&original.text), restoring)?;
            if self.public_env.is_some() {
                ensure!(candidate == mounts(&original.text, &self.dir)?, "mount");
            }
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
        self.verify(name, &hashes, action == "import").await?;
        if action == "import" {
            return Ok(
                json!({"detail":"imported","document":before.doc,"fingerprint":before.fingerprint}),
            );
        }
        let mut doc: Document = serde_json::from_value(job["document"].clone())?;
        doc.validate()?;
        self.prepare_files(&mut doc, &before, job["restoring"] == true)?;
        let raw = before.raw.as_deref().unwrap_or_default();
        let remove_env = doc.private_env.as_ref().is_some_and(|e| e.source.is_none());
        let env = if let Some(snapshot) = &doc.private_env {
            ensure!(
                self.public_env.is_none() && snapshot.split()?.0 == doc.env,
                "secret"
            );
            snapshot.source.clone().unwrap_or_default()
        } else if doc.env == before.doc.env {
            raw.to_owned()
        } else {
            self.merge_env(raw, &doc.env)?
        };
        let staged = Stage::new(&self.dir, &doc, &env)?;
        let next = self.hashes(name, &staged.0).await?;
        let delta = Changes::between(&hashes, &next)?;
        let changed = delta.names()?;
        let resizing = !delta.added.is_empty() || !delta.removed.is_empty();
        if resizing {
            ensure!(self.public_env.is_none(), "unsupported");
            self.preflight(name, &staged.0, Some(&delta.added)).await?;
        }
        if action == "preview" {
            return Ok(
                json!({"detail":if changed.is_empty(){"unchanged"}else{"validated"},"services":changed,"changes":delta}),
            );
        }
        ensure!(
            matches!(action, "deploy" | "rollback")
                && job["services"] == json!(changed)
                && (job["changes"] == json!(delta) || (!resizing && job["changes"].is_null())),
            "drift"
        );
        if !delta.added.is_empty() {
            output(
                self.compose(name, &staged.0)
                    .args(["pull", "--policy", "missing", "--quiet"])
                    .args(&delta.added),
                35,
            )
            .await
            .context("pull")?;
        }
        let start = delta
            .added
            .iter()
            .chain(&delta.updated)
            .map(String::as_str)
            .collect::<Vec<_>>();
        let restore = delta
            .removed
            .iter()
            .chain(&delta.updated)
            .map(String::as_str)
            .collect::<Vec<_>>();
        let baseline = Document {
            files: before.originals,
            private_env: None,
            directories: vec![],
            env: String::new(),
        };
        let backup = Stage::new(&self.dir, &baseline, raw)?;
        let original_ids = self.verify(name, &hashes, false).await?;
        ensure!(self.read(name)?.fingerprint == before.fingerprint, "drift");
        let changes = doc
            .files
            .iter()
            .zip(&baseline.files)
            .filter(|(a, b)| a != b)
            .map(|(a, _)| a.name.as_str())
            .chain(
                (before.raw.as_deref().unwrap_or_default() != env
                    || remove_env && before.raw.is_some())
                .then_some(".env"),
            )
            .collect::<Vec<_>>();
        let applied = async {
            staged.install(&self.dir, &changes, remove_env)?;
            self.up(name, &start).await?;
            if !delta.removed.is_empty() {
                let mut combined = next.clone();
                for service in &delta.removed {
                    combined.insert(service.clone(), hashes[service].clone());
                }
                let running = self.verify(name, &combined, false).await?;
                ensure!(
                    delta
                        .removed
                        .iter()
                        .all(|svc| running[svc] == original_ids[svc]),
                    "drift"
                );
                let ids = delta
                    .removed
                    .iter()
                    .map(|s| running[s].as_str())
                    .collect::<Vec<_>>();
                Self::retire(&ids).await?;
            }
            self.verify(name, &next, false).await?;
            self.read(name)
        }
        .await;
        match applied {
            Ok(snapshot) => Ok(
                json!({"detail":"applied","fingerprint":snapshot.fingerprint,"document":snapshot.doc}),
            ),
            Err(_) => {
                let cleanup = async {
                    if !delta.added.is_empty() {
                        let seen = self
                            .containers(name, &next, true, Some(&delta.added))
                            .await?;
                        let ids = delta
                            .added
                            .iter()
                            .filter_map(|s| seen.get(s).map(String::as_str))
                            .collect::<Vec<_>>();
                        Self::retire(&ids).await?;
                    }
                    Ok::<_, anyhow::Error>(())
                }
                .await;
                if backup
                    .install(&self.dir, &changes, before.raw.is_none())
                    .is_err()
                    || self.up(name, &restore).await.is_err()
                    || cleanup.is_err()
                    || self.verify(name, &hashes, false).await.is_err()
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
    originals: Vec<File>,
    raw: Option<String>,
    fingerprint: String,
}

fn read_file(path: &Path) -> Result<String> {
    use std::io::Read;
    let file = fs::File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && meta.nlink() == 1 && meta.len() <= 400_000,
        "invalid"
    );
    let mut text = String::new();
    file.take(400_001).read_to_string(&mut text)?;
    ensure!(text.len() <= 400_000, "invalid");
    Ok(text)
}

pub(super) fn docker() -> Command {
    let mut cmd = Command::new("docker");
    cmd.kill_on_drop(true)
        .env_clear()
        .env("PATH", "/usr/local/bin:/usr/bin:/bin")
        .env("HOME", "/nonexistent");
    cmd
}
pub(super) async fn output(cmd: &mut Command, secs: u64) -> Result<String> {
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
    fn scratch(dir: &Path) -> Result<Self> {
        let path = dir.join(format!(".meridian-{:032x}", rand::random::<u128>()));
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }
    fn new(dir: &Path, doc: &Document, env: &str) -> Result<Self> {
        let stage = Self::scratch(dir)?;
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
                if name != ".env" {
                    f.set_permissions(fs::Permissions::from_mode(m.permissions().mode() & 0o777))?;
                }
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

// Keep inline credentials on the host. Never install redactions.
const MASK: &str = "# [Meridian: protected]";
fn redact(text: &str) -> Result<String> {
    ensure!(!text.contains(MASK), "secret");
    let mut safe = String::new();
    let mut protected_indent = None;
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim();
        let indent = line.len() - line.trim_start().len();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            ensure!(
                protected_indent.take().is_none_or(|prev| indent <= prev),
                "secret"
            );
        }
        let assignment = trimmed.trim_start_matches("- ").split_once([':', '=']);
        let reference = assignment.is_some_and(|(_, v)| {
            let v = v.trim().trim_matches(['\'', '"']);
            v.starts_with("${") && v.ends_with('}') && identifier(&v[2..v.len() - 1])
        });
        let protected = sensitive(trimmed)
            || trimmed.contains("://") && trimmed.contains('@')
            || assignment.is_some_and(|(k, v)| {
                let value = v.trim().trim_matches(['\'', '"']);
                let path = matches!(k, "source" | "target")
                    && (value.starts_with('/') || value.starts_with("./"));
                k != "image" && !path && private_value(v.trim()) && !v.contains('$')
            });
        if protected && !reference {
            if !trimmed.starts_with('#') {
                // Reject split arguments and multiline scalars instead of
                // masking just their first line and exporting the rest.
                ensure!(
                    assignment.is_some_and(|(_, v)| !v.trim().is_empty())
                        && !trimmed.ends_with(['|', '>', '\\', ',']),
                    "secret"
                );
                protected_indent = Some(indent);
            }
            safe.push_str(&line[..indent]);
            safe.push_str(MASK);
            if line.ends_with('\n') {
                safe.push('\n')
            }
        } else {
            safe.push_str(line)
        }
    }
    Ok(safe)
}

// The UI edits mount entries on a redacted document. Reinsert local lines only
// if the parsed result differs exclusively in mount definitions.
fn restore_lines(source: &str, display: &str, edited: &str) -> Result<String> {
    if edited == display {
        return Ok(source.to_owned());
    }
    let mut protected = source
        .lines()
        .zip(display.lines())
        .filter_map(|(raw, line)| (line.trim() == MASK).then_some(raw));
    let mut restored = String::new();
    for line in edited.split_inclusive('\n') {
        if line.trim() == MASK {
            restored.push_str(protected.next().context("secret")?);
            if line.ends_with('\n') {
                restored.push('\n');
            }
        } else {
            restored.push_str(line)
        }
    }
    ensure!(
        protected.next().is_none() && redact(&restored)? == edited,
        "secret"
    );
    fn without_mounts(text: &str) -> Result<Value> {
        let mut root: Value = serde_yaml::from_str(text)?;
        root.as_object_mut().context("invalid")?.remove("volumes");
        for svc in root["services"]
            .as_object_mut()
            .context("invalid")?
            .values_mut()
        {
            svc.as_object_mut().context("invalid")?.remove("volumes");
        }
        Ok(root)
    }
    ensure!(
        without_mounts(&restored)? == without_mounts(source)?,
        "secret"
    );
    policy(&restored)?;
    Ok(restored)
}

// Check raw YAML, wizard edits and restores through the same host path policy.
fn mounts(text: &str, dir: &Path) -> Result<BTreeMap<String, Value>> {
    check_mounts(text, dir, None, false)
}
fn check_mounts(
    text: &str,
    dir: &Path,
    original: Option<&str>,
    restoring: bool,
) -> Result<BTreeMap<String, Value>> {
    let root: Value = serde_yaml::from_str(text)?;
    let prior: Option<Value> = original.map(serde_yaml::from_str).transpose()?;
    let mut result = BTreeMap::new();
    for (service, svc) in root["services"].as_object().context("invalid")? {
        let Some(volumes) = svc.get("volumes") else {
            continue;
        };
        for mount in volumes.as_array().context("mount")? {
            let retained = prior.as_ref().is_none_or(|doc| {
                doc["services"][service]["volumes"]
                    .as_array()
                    .is_some_and(|old| old.contains(mount))
            });
            let (src, target, create, bind) = if let Some(short) = mount.as_str() {
                let mut parts = short.split(':');
                let src = parts.next().context("mount")?;
                let target = parts.next().context("mount")?;
                ensure!(
                    matches!(parts.next(), None | Some("ro" | "rw")) && parts.next().is_none(),
                    "mount"
                );
                (
                    src,
                    target,
                    false,
                    src.starts_with('.') || src.starts_with('/'),
                )
            } else {
                let object = mount.as_object().context("mount")?;
                ensure!(
                    matches!(mount["type"].as_str(), Some("volume" | "bind")),
                    "mount"
                );
                if !retained {
                    ensure!(
                        object.keys().all(|k| matches!(
                            k.as_str(),
                            "source" | "target" | "type" | "read_only" | "bind"
                        )) && object.get("read_only").is_none_or(Value::is_boolean)
                            && object
                                .get("bind")
                                .is_none_or(|v| v == &json!({"create_host_path":true})
                                    || v == &json!({"create_host_path":false})),
                        "mount"
                    );
                }
                (
                    mount["source"].as_str().context("mount")?,
                    mount["target"].as_str().context("mount")?,
                    mount["bind"]["create_host_path"] == true,
                    mount["type"] == "bind",
                )
            };
            ensure!(
                target.starts_with('/')
                    && !target.contains(['$', '\n', '\0'])
                    && !target.split('/').any(|s| s == ".."),
                "mount"
            );
            if !bind {
                ensure!(
                    identifier(src) && src.as_bytes()[0].is_ascii_alphanumeric() && !create,
                    "mount"
                );
                continue;
            }
            ensure!(
                (src.starts_with("./") || src.starts_with('/'))
                    && !src.contains(['$', '\n', '\0', ':'])
                    && !src.contains("//")
                    && !src.split('/').any(|p| p == ".."),
                "mount"
            );
            let path = dir.join(src.strip_prefix("./").unwrap_or(src).trim_end_matches('/'));
            super::directory::validate_bind(
                &path,
                dir,
                prior.is_some() && !restoring && !retained && create,
            )?;
        }
        result.insert(service.clone(), volumes.clone());
    }
    result.insert(String::new(), root["volumes"].clone());
    Ok(result)
}
// Fail closed before invoking Compose. No builds, includes, devices or privileges.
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
                    ensure!(value.is_array(), "mount");
                }
                _ => bail!("invalid"),
            }
        }
    }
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
            public_env: Some(BTreeSet::from(["MODE".into()])),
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
        assert!(before.doc == after.doc);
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
    fn discovery_preserves_local_values_and_existing_data_directories() {
        let (mut project, _cleanup) = fixture();
        project.public_env = None;
        fs::create_dir(project.dir.join("data")).unwrap();
        let source = "services:\n  api:\n    image: registry.example.org/demo/image:20261228\n    volumes: [./data:/data:ro]\n    environment:\n      PASSWORD: local-only\n";
        fs::write(project.dir.join("compose.yml"), source).unwrap();
        let env = "# local\nMODE=base\nAPI_TOKEN=local-only\nNAME='example value'\n";
        fs::write(project.dir.join(".env"), env).unwrap();
        let snapshot = project.read("sample").unwrap();
        assert_eq!(snapshot.doc.env, "MODE=base\nNAME='example value'\n");
        assert_eq!(
            snapshot.doc.files[0].text,
            source.replace("PASSWORD: local-only", MASK)
        );
        assert_eq!(snapshot.originals[0].text, source);
        assert_eq!(
            project.merge_env(env, "MODE=next\nEXTRA=enabled").unwrap(),
            "# local\nMODE=next\nAPI_TOKEN=local-only\nEXTRA=enabled\n"
        );
        assert!(project.merge_env(env, "API_TOKEN=other").is_err());
        assert!(redact("PASSWORD: |-\n  local-only").is_err());
        assert!(redact("- --requirepass\n- local-only").is_err());
        assert!(mounts(&source.replace("./data", "../other"), &project.dir).is_err());
        std::os::unix::fs::symlink("data", project.dir.join("alias")).unwrap();
        assert!(mounts(&source.replace("./data", "./alias"), &project.dir).is_err());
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
    fn long_bind_paths_are_not_inline_keys() {
        let source = "services:\n  db:\n    image: demo\n    volumes:\n      - type: bind\n        source: /data/tenant/postgres16/production/storage\n        target: /var/lib/postgresql/16/instance/data\n";
        assert_eq!(redact(source).unwrap(), source);
        assert!(
            mounts(
                "services: {db: {volumes: ['.//tmp/untrusted:/data']}}",
                Path::new("/srv/app")
            )
            .is_err()
        );
    }

    #[test]
    fn protected_yaml_only_accepts_mount_changes() {
        let source = "services:\n  db:\n    image: demo\n    environment:\n      PASSWORD: local-only\n    volumes: [./data:/data]\n";
        let visible = redact(source).unwrap();
        let edited = visible.replace("./data", "./other");
        assert!(
            restore_lines(source, &visible, &edited).unwrap()
                == source.replace("./data", "./other")
        );
        assert!(restore_lines(source, &visible, &edited.replace("demo", "another")).is_err());
        assert!(restore_lines(source, &visible, &edited.replace(MASK, "")).is_err());
        assert!(
            restore_lines(
                source,
                &visible,
                &edited.replace("    volumes:", "    command: [echo]\n    volumes:")
            )
            .is_err()
        );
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
                {
                    let text = format!("services:\n  api:\n    {setting}");
                    policy(&text).is_err()
                        || mounts(&text, Path::new("/tmp")).is_err()
                        || redact(&text).unwrap() != text
                },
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
