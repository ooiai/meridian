# meridian-config-client

Async Rust client for the [Meridian configuration service](https://github.com/ooiai/meridian).
Use `cargo add meridian-config-client` with a Tokio runtime. The client re-exports
`Scope`, `Contract` and `Snapshot`. No server, database or Redis crate is needed.

Create a `MeridianClient` from a trusted `Bootstrap` and your application build ID.
Call `start().await`, validate and install the first snapshot, then call
`watch` after the application is ready. Return `Apply::Active` only after installing
the complete change. Return `Restart` for changes requiring a restart, `Invalid` for
invalid settings or `Failed` for a transient failure.

See [the worker example](https://github.com/ooiai/meridian/blob/main/sdk/rust/meridian-client/examples/worker.rs)
for a sample contract. Use HTTPS outside loopback. Keep the credential file private
and never log snapshots, which may contain secrets.
