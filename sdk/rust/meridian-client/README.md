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

Starting with 0.1.7, clients request inline snapshots with `X-Meridian-Wait: snapshot-v1`.
When a version changes, the wait response can carry the complete snapshot.
The same scope, deployment, contract and version checks apply as for `get`.
With older servers, a change notification still triggers a separate `get`.
No change means no snapshot download. Clients through 0.1.6 continue to use
separate requests.

Since 0.1.6, keep a handle from `client.health()` before moving the client
into `watch`. `health.snapshot()` reads local state, including observed and
applied versions, success ages, consecutive failures, error codes and the
rotation step. A healthy watcher is running and active, has applied the
observed version, and has successful sync and heartbeat ages below 45 and
30 seconds respectively. Two consecutive failures on either channel, a
stale status or a hard failure such as a frozen project make it unhealthy.
Use this signal for alerting independently of business readiness.

A rejected long poll (HTTP 429) retries the wait with exponential backoff
and jitter. It does not fetch a snapshot or toggle the reported status.
The client accepts Retry-After seconds or an HTTP date, capped at 5 minutes.
Cold startup still has a 30 second deadline. Downcast startup errors to
`SyncError` to distinguish machine failures without parsing messages.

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

After an interrupted handoff, restart with the same private directory.
When the server indicates a registered successor and its pending file is
missing, the SDK reports `missing_pending_credential` and retains the
current key. Recover the original pending file or have an operator
revoke and reissue credentials for the instance.

See [the worker example](https://github.com/ooiai/meridian/blob/main/sdk/rust/meridian-client/examples/worker.rs)
for a sample contract. Use HTTPS outside loopback. Keep the credential file private
and never log snapshots, which may contain secrets.

## Shared enrollment profile (since 0.1.8)

For first boot on multiple hosts, deserialize the console profile's
`enrollment` object as `Enrollment` and call
`MeridianClient::enroll(enrollment, build).await?` in place of `new`.
Then use the normal `start` and `watch` sequence. The registered instance
name is available at `client.bootstrap().instance`. Automatic rotation
is enabled. Existing `Bootstrap` clients need no changes.

Use a trusted profile with a machine HTTPS origin and mount the short-lived
token separately at `token_file`. Give each instance a different persistent
private volume at `state_dir` (0700, writable by the service UID, with file
locking and atomic rename support). Never clone that volume into another
replica. An installed key takes precedence over the token even if revoked.
After a lost registration response, restart with the same volume to recover.
