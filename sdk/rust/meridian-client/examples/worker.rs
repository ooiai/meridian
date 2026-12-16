use meridian_config_client::{Apply, MeridianClient};
#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    let mut client = MeridianClient::new(
        serde_json::from_slice(&std::fs::read(std::env::args().nth(1).unwrap())?)?,
        "sample-1".into(),
    )?;
    let first = client.start().await?;
    println!("ready {}", first.version);
    client
        .watch(move |snapshot| {
            if snapshot.contract != first.contract
                || snapshot.sets["runtime"]["parallelism"] != first.sets["runtime"]["parallelism"]
                || snapshot.sets["db"] != first.sets["db"]
                || snapshot.sets["mail"]["key"] != first.sets["mail"]["key"]
            {
                return Apply::Restart;
            }
            println!("applied {}", snapshot.version);
            Apply::Active
        })
        .await;
    Ok(())
}
