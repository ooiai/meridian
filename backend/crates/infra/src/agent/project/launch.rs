use super::*;
use crate::agent::{directory, discovery};
use meridian_domain::compose::{COMPOSE_FILES, directory::Request};

fn existing(dir: &Path) -> Result<&'static str> {
    let mut found = None;
    for file in COMPOSE_FILES {
        if dir.join(file).symlink_metadata().is_ok() {
            ensure!(found.is_none(), "unsupported");
            found = Some(file);
        }
    }
    for stem in ["compose", "docker-compose"] {
        for ext in ["yaml", "yml"] {
            ensure!(
                dir.join(format!("{stem}.override.{ext}"))
                    .symlink_metadata()
                    .is_err(),
                "unsupported"
            );
        }
    }
    found.context("missing")
}

fn empty(dir: &Path, stage: Option<&Path>) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        ensure!(Some(entry?.path().as_path()) == stage, "occupied");
    }
    Ok(())
}

fn prepare_dir(dir: &Path, create: bool) -> Result<()> {
    directory::validate_bind(dir, Path::new("/"), create)?;
    if create && !dir.exists() {
        directory::execute(
            Path::new("/"),
            Request {
                path: dir
                    .parent()
                    .context("mount")?
                    .to_string_lossy()
                    .into_owned(),
                search: String::new(),
                after: String::new(),
                create: Some(
                    dir.file_name()
                        .context("mount")?
                        .to_string_lossy()
                        .into_owned(),
                ),
            },
        )?;
    }
    directory::validate_bind(dir, Path::new("/"), false)
}

// A first deployment must not inherit another project's resources, including
// stopped containers, or accidentally reuse a volume left by a previous down.
async fn vacant(name: &str, dir: &Path) -> Result<()> {
    let projects = discovery::discover().await?;
    ensure!(
        !projects.contains_key(name)
            && !projects
                .values()
                .any(|e| e.project.as_ref().is_some_and(|p| p.dir == dir)),
        "occupied"
    );
    Ok(())
}

fn check_ports(svc: &Value) -> Result<()> {
    for port in svc["ports"].as_array().into_iter().flatten() {
        let Some(value) = port.get("published") else {
            continue;
        };
        let ip = port["host_ip"]
            .as_str()
            .unwrap_or("0.0.0.0")
            .parse::<std::net::IpAddr>()
            .context("port")?;
        let number = value
            .as_str()
            .context("port")?
            .parse::<u16>()
            .context("port")?;
        if port["protocol"] == "udp" {
            std::net::UdpSocket::bind((ip, number)).context("port")?;
        } else {
            std::net::TcpListener::bind((ip, number)).context("port")?;
        }
    }
    Ok(())
}

impl Project {
    pub(super) async fn preflight(
        &self,
        name: &str,
        source: &Path,
        additions: Option<&[String]>,
    ) -> Result<()> {
        let config: Value = serde_json::from_str(
            &output(
                self.compose(name, source)
                    .args(["config", "--format", "json"]),
                6,
            )
            .await?,
        )?;
        let services = config["services"].as_object().context("invalid")?;
        ensure!(!services.is_empty() && services.len() <= 256, "invalid");
        let names = output(docker().args(["ps", "-a", "--format", "{{.Names}}"]), 4).await?;
        let mut used = names.lines().map(str::to_owned).collect::<BTreeSet<_>>();
        for (service, svc) in services {
            ensure!(identifier(service) && svc["image"].is_string(), "invalid");
            if additions.is_some_and(|added| !added.contains(service)) {
                continue;
            }
            let container = svc["container_name"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{name}-{service}-1"));
            ensure!(used.insert(container), "occupied");
            check_ports(svc)?;
        }
        if additions.is_some() {
            return Ok(());
        }
        for (resource, key) in [("network", "networks"), ("volume", "volumes")] {
            if let Some(items) = config[key].as_object() {
                let taken =
                    output(docker().args([resource, "ls", "--format", "{{.Name}}"]), 4).await?;
                for item in items.values() {
                    let target = item["name"].as_str().context("invalid")?;
                    ensure!(!taken.lines().any(|n| n == target), "occupied");
                }
            }
        }
        Ok(())
    }

    // Remove by immutable ID only. No down, prune, orphan or volume removal.
    async fn cleanup_first(&self, name: &str, hashes: &BTreeMap<String, String>) -> Result<()> {
        let fields = r#"{{.ID}}{{"\t"}}{{.Label "com.docker.compose.service"}}{{"\t"}}{{.Label "com.docker.compose.config-hash"}}"#;
        let rows = output(
            docker().args([
                "ps",
                "-a",
                "--no-trunc",
                "--filter",
                &format!("label=com.docker.compose.project={name}"),
                "--filter",
                &format!(
                    "label=com.docker.compose.project.working_dir={}",
                    self.dir.display()
                ),
                "--filter",
                &format!(
                    "label=com.docker.compose.project.config_files={}",
                    self.dir.join(&self.files[0]).display()
                ),
                "--format",
                fields,
            ]),
            4,
        )
        .await?;
        for row in rows.lines() {
            let parts = row.split('\t').collect::<Vec<_>>();
            ensure!(
                parts.len() == 3 && hashes.get(parts[1]).is_some_and(|h| h == parts[2]),
                "drift"
            );
            output(docker().args(["rm", "-f", parts[0]]), 5).await?;
        }
        let network = output(
            docker().args([
                "network",
                "ls",
                "--no-trunc",
                "--filter",
                &format!("label=com.docker.compose.project={name}"),
                "--format",
                "{{.ID}} {{.Name}}",
            ]),
            4,
        )
        .await?;
        for line in network.lines() {
            if let Some((id, net)) = line.split_once(' ')
                && net == format!("{name}_default")
            {
                output(docker().args(["network", "rm", id]), 5).await?;
            }
        }
        Ok(())
    }
}

// Keep the original inode in the private staging directory. Only revert
// files we installed, and never replace a concurrent operator's edits.
struct Installed {
    path: PathBuf,
    original: Option<PathBuf>,
    content: String,
}

fn install(
    stage: &Stage,
    dir: &Path,
    file: &str,
    prior: Option<&str>,
    next: &str,
    installed: &mut Vec<Installed>,
) -> Result<()> {
    if prior == Some(next) {
        return Ok(());
    }
    let path = dir.join(file);
    let source = stage.0.join(file);
    ensure!(read_file(&source)? == next, "drift");
    let original = if let Some(old) = prior {
        ensure!(read_file(&path)? == old, "drift");
        let backup = stage.0.join(format!("original-{file}"));
        fs::hard_link(&path, &backup)?;
        fs::rename(source, &path)?;
        Some(backup)
    } else {
        fs::hard_link(&source, &path).context("occupied")?;
        fs::remove_file(source)?;
        None
    };
    installed.push(Installed {
        path,
        original,
        content: crate::crypto::digest(next),
    });
    Ok(())
}

fn restore(installed: &[Installed]) -> Result<()> {
    let mut complete = true;
    for item in installed.iter().rev() {
        if !read_file(&item.path).is_ok_and(|s| crate::crypto::digest(s) == item.content) {
            complete = false;
            continue;
        }
        let result = match &item.original {
            Some(backup) => fs::rename(backup, &item.path),
            None => fs::remove_file(&item.path),
        };
        complete &= result.is_ok();
    }
    ensure!(complete, "recovery_required");
    Ok(())
}

pub(in crate::agent) async fn run(name: &str, job: &Value) -> Result<Value> {
    ensure!(
        project_name(name) && !meridian_domain::compose::protected(name),
        "invalid"
    );
    let inspect = job["action"] == "inspect";
    let deploy = job["action"] == "launch";
    let input = if inspect {
        &job["request"]
    } else {
        &job["launch"]
    };
    let path = input["path"].as_str().context("invalid")?;
    let dir = Path::new(path);
    let imported = inspect || input.get("fingerprint").is_some();
    // An uncreated project may be previewed without creating its target directory.
    let scratch = if !imported && !deploy && !dir.exists() {
        directory::validate_bind(dir, Path::new("/"), true)?;
        Some(Stage::scratch(dir.parent().context("mount")?)?)
    } else {
        prepare_dir(dir, deploy && !imported)?;
        None
    };
    vacant(name, dir).await?;
    let file = if imported {
        existing(dir)?
    } else {
        "compose.yml"
    };
    let project = Project {
        dir: scratch
            .as_ref()
            .map_or_else(|| dir.to_owned(), |s| s.0.clone()),
        files: vec![file.into()],
        public_env: None,
    };
    project.check(name)?;
    let before = if imported {
        let snapshot = project.read(name)?;
        if inspect {
            return Ok(
                json!({"detail":"inspected","document":snapshot.doc,"fingerprint":snapshot.fingerprint}),
            );
        }
        ensure!(input["fingerprint"] == snapshot.fingerprint, "drift");
        Some(snapshot)
    } else {
        empty(&project.dir, None)?;
        None
    };
    ensure!(input["file"] == file, "drift");
    if deploy {
        ensure!(
            job["key"] == crate::compose::project_key(path, &format!("{path}/{file}")),
            "drift"
        );
    }
    let mut doc: Document = serde_json::from_value(input["document"].clone())?;
    doc.validate()?;
    ensure!(
        doc.files.len() == 1
            && doc.files[0].name == file
            && doc.private_env.is_none()
            && doc.directories.is_empty(),
        "invalid"
    );
    let changes = serde_json::from_value(input["changes"].clone())?;
    let prior_env = Environment {
        source: before.as_ref().and_then(|b| b.raw.clone()),
    };
    let env = prior_env.update(&doc.env, &changes)?;
    doc.env = env.split()?.0;
    doc.private_env = Some(env.clone());
    doc.validate()?;
    let visible = doc.clone();
    if let Some(before) = &before {
        project.prepare_files(&mut doc, before, false)?;
    } else {
        let text = &doc.files[0].text;
        policy(text).context("unsupported")?;
        ensure!(redact(text)? == *text, "secret");
        check_mounts(text, dir, Some("services: {}"), false)?;
    }
    let raw = env.source.as_deref().unwrap_or_default();
    let stage = Stage::new(&project.dir, &doc, raw)?;
    let source = &stage.0;
    project.preflight(name, source, None).await?;
    let hashes = project.hashes(name, source).await?;
    ensure!(!hashes.is_empty(), "invalid");
    let candidate = crate::crypto::digest(serde_json::to_vec(&doc)?);
    if !deploy {
        return Ok(
            json!({"detail":"validated","services":hashes.keys().collect::<Vec<_>>(),
            "document":visible,"candidate":candidate}),
        );
    }
    ensure!(input["approved"] == candidate, "drift");
    output(
        project
            .compose(name, source)
            .args(["pull", "--policy", "missing", "--quiet"]),
        60,
    )
    .await
    .context("pull")?;
    prepare_dir(dir, false)?;
    vacant(name, dir).await?;
    project.preflight(name, source, None).await?;
    if let Some(before) = &before {
        ensure!(
            existing(dir)? == file && project.read(name)?.fingerprint == before.fingerprint,
            "drift"
        );
    } else {
        empty(dir, Some(source))?;
    }
    let mut installed = Vec::new();
    let mut creating = false;
    let result = async {
        install(
            &stage,
            dir,
            file,
            before.as_ref().map(|b| b.originals[0].text.as_str()),
            &doc.files[0].text,
            &mut installed,
        )?;
        if !imported || env.source.is_some() {
            install(
                &stage,
                dir,
                ".env",
                prior_env.source.as_deref(),
                raw,
                &mut installed,
            )?;
        }
        let snapshot = project.snapshot(name, true)?;
        ensure!(
            snapshot.originals == doc.files
                && snapshot.raw.as_deref().unwrap_or_default() == raw
                && project.hashes(name, dir).await? == hashes,
            "drift"
        );
        creating = true;
        output(
            project.compose(name, dir).args([
                "create",
                "--no-build",
                "--no-recreate",
                "--pull",
                "never",
            ]),
            20,
        )
        .await?;
        project.verify(name, &hashes, true).await?;
        output(
            project
                .compose(name, dir)
                .args(["start", "--wait", "--wait-timeout", "30"]),
            38,
        )
        .await?;
        project.verify(name, &hashes, false).await?;
        ensure!(
            project.read(name)?.fingerprint == snapshot.fingerprint,
            "drift"
        );
        let info = discovery::discover()
            .await?
            .remove(name)
            .context("drift")?
            .info;
        ensure!(!info.blocked && job["key"] == info.key, "drift");
        Ok::<_, anyhow::Error>(json!({
            "detail":"applied", "fingerprint":snapshot.fingerprint,
            "document":snapshot.doc, "info":info
        }))
    }
    .await;
    if result.is_err() {
        let cleaned = !creating || project.cleanup_first(name, &hashes).await.is_ok();
        if prepare_dir(dir, false).is_err() || restore(&installed).is_err() {
            std::mem::forget(stage);
            bail!("recovery_required")
        }
        ensure!(cleaned, "recovery_required");
        if !creating {
            return result;
        }
        if imported {
            bail!("restored")
        }
        bail!("launch_failed");
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_deployment_requires_empty_directory_or_unambiguous_import() {
        let dir = std::env::temp_dir().join(format!("launch-{:032x}", rand::random::<u128>()));
        prepare_dir(&dir, true).unwrap();
        empty(&dir, None).unwrap();
        assert!(existing(&dir).is_err());
        fs::write(dir.join(".env"), "MODE=old").unwrap();
        assert!(empty(&dir, None).is_err());
        fs::write(dir.join("docker-compose.yaml"), "services: {}").unwrap();
        assert_eq!(existing(&dir).unwrap(), "docker-compose.yaml");
        fs::write(dir.join("compose.override.yml"), "").unwrap();
        assert!(existing(&dir).is_err());
        fs::write(dir.join("compose.yml"), "").unwrap();
        assert!(existing(&dir).is_err());
        assert_eq!(fs::read_to_string(dir.join(".env")).unwrap(), "MODE=old");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn recovery_preserves_original_mode_and_missing_env_and_never_overwrites_an_external_edit() {
        let root = Stage::scratch(&std::env::temp_dir()).unwrap();
        let dir = &root.0;
        let yaml = dir.join("compose.yml");
        let env = dir.join(".env");
        fs::write(&yaml, "old").unwrap();
        fs::set_permissions(&yaml, fs::Permissions::from_mode(0o640)).unwrap();
        let original = yaml.metadata().unwrap().ino();
        for external in [false, true] {
            let stage = Stage::scratch(dir).unwrap();
            fs::write(stage.0.join("compose.yml"), "updated").unwrap();
            fs::write(stage.0.join(".env"), "MODE=test").unwrap();
            let mut installed = vec![];
            install(
                &stage,
                dir,
                "compose.yml",
                Some("old"),
                "updated",
                &mut installed,
            )
            .unwrap();
            install(&stage, dir, ".env", None, "MODE=test", &mut installed).unwrap();
            if external {
                fs::write(&yaml, "operator").unwrap();
                assert!(restore(&installed).is_err());
                assert_eq!(read_file(&yaml).unwrap(), "operator");
                assert_eq!(
                    read_file(&stage.0.join("original-compose.yml")).unwrap(),
                    "old"
                );
            } else {
                restore(&installed).unwrap();
                assert_eq!(yaml.metadata().unwrap().ino(), original);
                assert_eq!(yaml.metadata().unwrap().mode() & 0o777, 0o640);
                assert_eq!(read_file(&yaml).unwrap(), "old");
            }
            assert!(!env.exists());
        }
    }

    #[test]
    fn preflight_rejects_a_busy_port() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let svc = json!({"ports":[{"host_ip":"127.0.0.1","published":port.to_string()}]});
        assert!(check_ports(&svc).is_err());
        drop(listener);
        check_ports(&svc).unwrap();
    }
}
