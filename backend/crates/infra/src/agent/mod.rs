mod directory;
mod discovery;
mod engine;
mod project;

use anyhow::{Context, Result, ensure};
use project::Project;
use reqwest::Client;
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::Path, time::Duration};
use tokio::time::sleep;

pub async fn run(endpoint: &str, token_file: &Path, manifest: Option<&Path>) -> Result<()> {
    let url = reqwest::Url::parse(endpoint).context("invalid machine API URL")?;
    ensure!(
        url.scheme() == "https" || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")),
        "HTTPS required"
    );
    let _ = directory::TOKEN_PATH.set(
        token_file
            .canonicalize()
            .context("cannot read agent token file")?,
    );
    let secret = fs::read_to_string(token_file).context("cannot read agent token file")?;
    let (engine, secret) = match secret.trim().strip_prefix("engine:") {
        Some(value) => (true, value),
        None => (false, secret.trim()),
    };
    // Explicit old invocations remain restricted to their original allowlist.
    let legacy: Option<BTreeMap<String, Project>> = if let Some(path) = manifest {
        let projects: BTreeMap<String, Project> =
            serde_json::from_slice(&fs::read(path).context("cannot read project manifest")?)
                .map_err(|_| anyhow::anyhow!("invalid manifest"))?;
        ensure!(projects.len() <= 100, "invalid project count");
        for (name, project) in &projects {
            project.check(name)?;
        }
        Some(projects)
    } else {
        None
    };
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()?;
    let post = |op: &str| {
        client
            .post(
                url.join(&format!("/internal/v1/compose/{op}"))
                    .expect("fixed endpoint"),
            )
            .bearer_auth(secret.trim())
    };
    let mut scan = true;
    loop {
        let mut inventory = if let Some(projects) = &legacy {
            json!({"projects":projects.keys().collect::<Vec<_>>()})
        } else if scan {
            match discovery::discover().await {
                Ok(entries) => {
                    json!({"projects":entries.into_iter().map(|(k,e)|(k,e.info)).collect::<BTreeMap<_,_>>()})
                }
                Err(_) => {
                    eprintln!("Compose discovery unavailable");
                    sleep(Duration::from_secs(5)).await;
                    continue;
                }
            }
        } else {
            json!({})
        };
        inventory["directory_support"] = json!(legacy.is_none());
        inventory["version"] = json!(env!("CARGO_PKG_VERSION"));
        let next = async {
            post("next")
                .json(&inventory)
                .send()
                .await?
                .error_for_status()?
                .json::<Value>()
                .await
        }
        .await;
        let Ok(job) = next else {
            eprintln!("Agent disconnected. Retrying.");
            sleep(Duration::from_secs(5)).await;
            continue;
        };
        scan = job["discover"] == true;
        if job["id"].is_null() {
            continue;
        }
        let name = job["project"].as_str().unwrap_or_default();
        let result = async {
            if job["action"] == "engine" {
                ensure!(engine && legacy.is_none(), "unavailable");
                return engine::execute(&job).await;
            }
            ensure!(!meridian_domain::compose::protected(name), "protected");
            if let Some(projects) = &legacy {
                return projects
                    .get(name)
                    .context("unavailable")?
                    .run(name, &job)
                    .await;
            }
            match job["action"].as_str() {
                Some("browse") => {
                    let req = serde_json::from_value(job["request"].clone())?;
                    return tokio::task::spawn_blocking(move || {
                        directory::execute(Path::new("/"), req)
                    })
                    .await?;
                }
                Some("inspect" | "validate" | "launch") => {
                    return project::launch::run(name, &job).await;
                }
                _ => {}
            }
            // Resolve the local path anew before every action, including import.
            let entry = discovery::discover()
                .await?
                .remove(name)
                .context("unavailable")?;
            ensure!(!entry.info.blocked && job["key"] == entry.info.key, "drift");
            let project = entry.project.context("unavailable")?;
            if job["action"] == "directory" {
                project.check(name)?;
                let req = serde_json::from_value(job["request"].clone())?;
                return tokio::task::spawn_blocking(move || directory::execute(&project.dir, req))
                    .await?;
            }
            project.run(name, &job).await
        }
        .await;
        // Neither command output, file contents nor transport errors go to logs.
        let mut reply = result.unwrap_or_else(|err| {
            let code = err.to_string();
            json!({"detail":match code.as_str(){
                "occupied"|"missing"|"port"|"pull"|"launch_failed"|"drift"|"exists"|"unavailable"|"restored"|"recovery_required"|"mount"|"secret"|"stopped"|"unsupported"=>code.as_str(),_=>"invalid"
            }})
        });
        reply["id"] = job["id"].clone();
        for attempt in 1..=3 {
            if post("finish")
                .json(&reply)
                .send()
                .await
                .is_ok_and(|r| r.status().is_success())
            {
                break;
            }
            eprintln!("Could not confirm job result (attempt {attempt}).");
            sleep(Duration::from_secs(1)).await;
        }
    }
}
