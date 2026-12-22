# meridian-config-client

Async Rust client for the [Meridian configuration service](https://github.com/ooiai/meridian).
Use `cargo add meridian-config-client` with a Tokio runtime. The client re-exports
`Scope`, `Contract` and `Snapshot`. No server, database or Redis crate is needed.

Create a `MeridianClient` from a trusted `Bootstrap` and your application build ID.
Call `start().await`, validate and install the first snapshot, then call
`watch` after the application is ready. Return `Apply::Active` only after installing
the complete change. Return `Restart` for changes requiring a restart, `Invalid` for
invalid settings or `Failed` for a transient failure.

The watcher sends its first heartbeat immediately. Starting with 0.1.5, periodic heartbeats use
a randomized 9–11 second interval. A status change triggers a report without
waiting for that interval. A normal long poll that returns `changed: false`
starts another wait without fetching or applying a snapshot.

Starting with 0.1.1, the client requests dynamic fields with the `X-Meridian-Fields: dynamic`
header. A bootstrap pins the application protocol, not a list of runtime keys.
Decode only the fields your application owns. Ignore unrelated additions, use
defaults for optional values, and reject invalid or missing required values before
changing live state. A rejected update advances the observed version while the
applied version stays unchanged. Older clients receive the original protocol's
field projection from an upgraded server.

Starting with 0.1.3, an active watcher treats HTTP 423 from a frozen project
as temporary. It keeps the last applied snapshot and retries every 5–6 seconds.
After thaw it fetches the current snapshot without restarting the application.
A cold start still requires a valid snapshot. HTTP 401 or 403 ends the watcher
after any pending credential handoff has been checked. Monitor the watcher task
separately from application readiness.

For operator-triggered rotation with 0.1.2 or later, call `.with_automatic_rotation()`
on the client before startup. Use one private writable Unix directory per instance
and a 0600 credential file. Mount the directory, not an individual file. The SDK
stages a random key locally, registers only the digest over the machine endpoint,
checks a snapshot, then atomically replaces the credential. An existing matching
`.id` sidecar for a `.secret` slot tracks its public ID. The server retires the
old key on a verified new heartbeat. On each HTTP 401 or 403, the SDK retries
the in-flight request only if the installed credential changed since that
attempt. This also covers consecutive handoffs during long polls. Older servers
and read-only files retain manual rotation.

See [the worker example](https://github.com/ooiai/meridian/blob/main/sdk/rust/meridian-client/examples/worker.rs)
for a sample contract. Use HTTPS outside loopback. Keep the credential file private
and never log snapshots, which may contain secrets.
