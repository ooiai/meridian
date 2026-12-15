use anyhow::{Context, Result};
use meridian_infra::Service;
use serde_json::Value;
use std::{env, fs, io::Read};

fn setting(k: &str, default: &str) -> String {
    env::var(k).unwrap_or_else(|_| default.to_string())
}
fn read(k: &str) -> Result<String> {
    Ok(fs::read_to_string(env::var(k).context(k.to_owned())?)?
        .trim()
        .to_owned())
}
fn input() -> Result<Value> {
    let mut text = String::new();
    std::io::stdin().take(1200001).read_to_string(&mut text)?;
    anyhow::ensure!(text.len() <= 1200000, "input limit");
    let doc: serde_yaml::Value =
        serde_yaml::from_str(&text).map_err(|_| anyhow::anyhow!("invalid document"))?;
    Ok(serde_json::to_value(doc)?)
}
#[tokio::main]
async fn main() -> Result<()> {
    if let Err(e) = run().await {
        if let Some(code) = meridian_infra::db_code(&e) {
            eprintln!("database failure {code}")
        } else if [
            "conflict",
            "forbidden",
            "unauthorized",
            "unchanged",
            "invalid",
            "unpublished",
            "incompatible",
            "import required",
        ]
        .contains(&e.to_string().as_str())
        {
            eprintln!("{e}")
        } else {
            eprintln!("operation rejected, verify deployment, credentials, contract and input")
        }
        std::process::exit(1)
    }
    Ok(())
}
async fn run() -> Result<()> {
    let mut args = env::args().skip(1);
    let op = args.next().context("command")?;
    let root = hex::decode(read("MERIDIAN_KEY_FILE")?)?
        .try_into()
        .map_err(|_| anyhow::anyhow!("key"))?;
    let s = Service::connect(
        &read("MERIDIAN_DATABASE_FILE")?,
        &read("MERIDIAN_REDIS_FILE")?,
        root,
        env::var("MERIDIAN_DEPLOYMENT")?,
    )
    .await?;
    if op == "serve" {
        return meridian_http::serve(
            s,
            setting("MERIDIAN_ORIGIN", "http://meridian.localhost:8608"),
            setting("MERIDIAN_ADMIN_BIND", "127.0.0.1:6621"),
            setting("MERIDIAN_MACHINE_BIND", "127.0.0.1:6622"),
        )
        .await;
    }
    if op == "migrate" {
        return s.migrate().await;
    }
    if op == "init-admin" || op == "add-user" {
        s.create_user(
            &args.next().context("login")?,
            &read("MERIDIAN_PASSWORD_FILE")?,
            op == "init-admin",
        )
        .await?;
        return Ok(());
    }
    let v = input()?;
    let result = {
        let (session, _) = s
            .login(
                &args.next().context("login")?,
                read("MERIDIAN_PASSWORD_FILE")?,
            )
            .await?;
        let uid = s.session(&session).await?;
        s.logout(&session).await?;
        match op.as_str() {
            "provision" => s.provision(uid, &v).await?,
            "credential" => s.credential(uid, &v).await?,
            "preview" | "publish" | "activate" | "cancel" => s.change(uid, &v, &op, true).await?,
            "current" | "history" | "audit" | "instances" | "clients" => {
                s.read(uid, &v, &op).await?
            }
            _ => anyhow::bail!("command"),
        }
    };
    println!("{result}");
    Ok(())
}
