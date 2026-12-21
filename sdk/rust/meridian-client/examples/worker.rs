use meridian_config_client::{Apply, MeridianClient, Snapshot};
use serde::Deserialize;

// Only decode settings owned by this worker. Extra fields are ignored.
// A missing optional value uses its default. A missing required one fails.
#[derive(Deserialize)]
struct Runtime {
    parallelism: std::num::NonZeroU32,
    #[serde(default)]
    label: String,
}

fn runtime(snapshot: &Snapshot) -> anyhow::Result<Runtime> {
    Ok(Runtime::deserialize(&snapshot.sets["runtime"])?)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    let mut client = MeridianClient::new(
        serde_json::from_slice(&std::fs::read(std::env::args().nth(1).unwrap())?)?,
        "sample-1".into(),
    )?;
    let first = client.start().await?;
    let mut current = runtime(&first)?;
    println!("ready {}", first.version);
    client
        .watch(move |snapshot| {
            let Ok(next) = runtime(snapshot) else {
                return Apply::Invalid;
            };
            if snapshot.contract != first.contract
                || next.parallelism != current.parallelism
                || snapshot.sets["db"] != first.sets["db"]
                || snapshot.sets["mail"]["key"] != first.sets["mail"]["key"]
            {
                return Apply::Restart;
            }
            if current.label != next.label {
                current.label = next.label;
            }
            println!("applied {}", snapshot.version);
            Apply::Active
        })
        .await;
    Ok(())
}
