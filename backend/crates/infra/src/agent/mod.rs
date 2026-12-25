mod project;

use anyhow::{Context, Result, ensure};
use project::Project;
use reqwest::Client;
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::Path, time::Duration};
use tokio::time::sleep;

pub async fn run(endpoint: &str, token_file: &Path, manifest: &Path) -> Result<()> {
    let url = reqwest::Url::parse(endpoint).context("invalid machine API URL")?;
    ensure!(
        url.scheme() == "https" || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")),
        "HTTPS required"
    );
    let secret = fs::read_to_string(token_file).context("cannot read agent token file")?;
    let projects: BTreeMap<String, Project> =
        serde_json::from_slice(&fs::read(manifest).context("cannot read project manifest")?)
            .map_err(|_| anyhow::anyhow!("invalid manifest"))?;
    // Empty allowlist keeps the host online without granting project access.
    ensure!(projects.len() <= 100, "invalid project count");
    for (name, project) in &projects {
        project.check(name)?;
    }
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
    let inventory = json!({"projects":projects.keys().collect::<Vec<_>>()});
    loop {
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
        if job["id"].is_null() {
            continue;
        }
        let name = job["project"].as_str().unwrap_or_default();
        let result = match projects.get(name) {
            Some(project) => project.run(name, &job).await,
            None => Err(anyhow::anyhow!("unavailable")),
        };
        // Neither command output, file contents nor transport errors go to logs.
        let mut reply = result.unwrap_or_else(|err| {
            let code = err.to_string();
            json!({"detail":match code.as_str(){
                "drift"|"unavailable"|"restored"|"recovery_required"=>code.as_str(),_=>"invalid"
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
