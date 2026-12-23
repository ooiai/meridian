mod config;
use anyhow::{Context, Result};
use meridian_infra::Service;
use serde_json::Value;
use std::{env, io::Read};

fn input() -> Result<Value> {
    let mut text = String::new();
    std::io::stdin().take(1200001).read_to_string(&mut text)?;
    anyhow::ensure!(text.len() <= 1200000, "input limit");
    let doc: serde_yaml::Value =
        serde_yaml::from_str(&text).map_err(|_| anyhow::anyhow!("invalid document"))?;
    let mut value = serde_json::to_value(&doc)?;
    // Preserve mapping order before schema deserialization sorts the keys.
    if let Some(schema) = doc.get("schema").and_then(serde_yaml::Value::as_mapping) {
        let mut paths = Vec::new();
        for (group, def) in schema {
            let group = group.as_str().context("invalid")?;
            paths.push(group.to_owned());
            if let Some(fields) = def.get("fields").and_then(serde_yaml::Value::as_mapping) {
                for name in fields.keys() {
                    paths.push(format!("{group}.{}", name.as_str().context("invalid")?));
                }
            }
        }
        value["field_order"] = serde_json::json!(paths);
    }
    Ok(value)
}
#[tokio::main]
async fn main() -> Result<()> {
    if let Err(e) = run().await {
        if let Some(code) = meridian_infra::db_code(&e) {
            eprintln!("database failure {code}")
        } else if matches!(
            e.to_string().as_str(),
            "inventory_missing" | "inventory_expired"
        ) {
            eprintln!("incompatible: {e}");
        } else if [
            "invalid configuration",
            "invalid master key file",
            "invalid database URL",
            "invalid Redis URL",
            "invalid log level",
            "PostgreSQL connection failed",
            "Redis connection or PING failed",
            "check deployment and master key",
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
    let cfg = config::Config::load().context("invalid configuration")?;
    let level = cfg
        .log
        .level
        .parse::<tracing::Level>()
        .context("invalid log level")?;
    use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};
    tracing_subscriber::registry()
        .with(tracing_subscriber::filter::Targets::new().with_target("meridian", level))
        .with(
            tracing_subscriber::fmt::layer()
                .with_writer(std::io::stderr)
                .with_target(false),
        )
        .init();
    let root = cfg.key().context("invalid master key file")?;
    let db = cfg.postgres().context("invalid database URL")?;
    let cache = cfg.cache().context("invalid Redis URL")?;
    let s = Service::connect(
        &db,
        &cache,
        root,
        cfg.server.deployment.clone(),
        cfg.database.min_connections,
        cfg.database.max_connections,
    )
    .await?;
    if matches!(
        op.as_str(),
        "check" | "serve" | "migrate" | "migrate-password"
    ) {
        s.check_binding()
            .await
            .context("check deployment and master key")?;
    }
    if op == "check" {
        s.check_redis()
            .await
            .context("Redis connection or PING failed")?;
        eprintln!("Meridian configuration and connections OK");
        return Ok(());
    }
    if op == "serve" {
        let s = if let Some(file) = env::var_os("MERIDIAN_OPERATIONS_FILE") {
            s.configure(&std::fs::read(file)?)
                .context("invalid configuration")?
        } else {
            s
        };
        tracing::info!("Starting Meridian {}", cfg.server.deployment);
        tokio::spawn(s.clone().run_notifications());
        tokio::spawn(s.clone().run_plans());
        return meridian_http::serve(
            s,
            cfg.server.origin,
            cfg.server.admin_bind,
            cfg.server.machine_bind,
            cfg.security.slider_captcha_enabled,
        )
        .await;
    }
    if op == "migrate" {
        return s.migrate().await;
    }
    if op == "migrate-password" {
        return s
            .migrate_password(&cfg.admin.username, cfg.password()?)
            .await;
    }
    if op == "init-local" {
        anyhow::ensure!(cfg.server.deployment == "local-test", "local deployment");
        if !s.has_operators().await? {
            s.create_user(&cfg.admin.username, &cfg.password()?, true)
                .await?;
        }
        return Ok(());
    }
    if op == "init-admin" || op == "add-user" {
        let login = match args.next() {
            Some(login) => login,
            None if op == "init-admin" => cfg.admin.username.clone(),
            None => anyhow::bail!("login"),
        };
        s.create_user(&login, &cfg.password()?, op == "init-admin")
            .await?;
        return Ok(());
    }
    let v = input()?;
    let result = {
        let (session, _) = s
            .login(
                &args.next().context("login")?,
                meridian_infra::crypto::Password::Raw(cfg.password()?),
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
