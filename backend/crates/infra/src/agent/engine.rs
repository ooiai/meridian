use super::{
    project::{docker, output},
    *,
};
use meridian_domain::DockerAction;

pub(super) async fn execute(job: &Value) -> Result<Value> {
    let raw = output(
        docker().args([
            "ps",
            "-a",
            "--no-trunc",
            "--format",
            "{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}",
        ]),
        4,
    )
    .await?;
    let mut rows = Vec::new();
    for line in raw.lines() {
        let fields = line.split('\t').collect::<Vec<_>>();
        let [id, name, image, state] = fields.as_slice() else {
            anyhow::bail!("invalid")
        };
        rows.push(json!({"Id":id,"Names":[name],"Image":image,"State":state}));
    }
    let Some(change) = job.get("change") else {
        return Ok(json!({"detail":"engine","containers":rows}));
    };
    let id = change["id"].as_str().context("invalid")?;
    let action: DockerAction = serde_json::from_value(change["action"].clone())?;
    ensure!(
        id.len() == 64
            && id.bytes().all(|c| c.is_ascii_hexdigit())
            && action.allowed(change["state"].as_str().context("invalid")?)
            && rows.iter().any(|r| r["Id"] == id
                && r["Names"][0] == change["name"]
                && r["State"] == change["state"]),
        "drift"
    );
    let command = match action {
        DockerAction::Start => "start",
        DockerAction::Stop => "stop",
        DockerAction::Restart => "restart",
        DockerAction::Remove => "rm",
    };
    output(docker().args([command, id]), 15).await?;
    Ok(json!({"detail":"engine"}))
}
