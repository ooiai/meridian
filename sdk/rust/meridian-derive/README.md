# meridian-config-client-derive

Derive Meridian field metadata from named Rust structs. Add `meridian-config-client-derive` and
`serde_json` to your dependencies. Use `serde` with its derive feature for deserialization.

```rust
use meridian_config_client_derive::MeridianConfig;
use serde::Deserialize;

#[derive(Deserialize, MeridianConfig)]
#[meridian(hot_type = WorkerUpdates)]
struct Worker {
    #[meridian(restart, overridable, min = 1, max = 1024)]
    concurrency: usize,

    #[serde(default, rename = "label")]
    #[meridian(hot, group = "labels", optional, max = 64)]
    display_name: Option<String>,
}

#[derive(Deserialize, MeridianConfig)]
struct Config {
    #[meridian(section)]
    worker: Worker,
}

let fields = Config::meridian_fields();
assert_eq!(fields[1].0, "worker.label");
assert_eq!(fields[1].1["mode"], "hot");
let update: WorkerUpdates = serde_json::from_value(serde_json::json!({"label":"new"})).unwrap();
assert_eq!(update.display_name.as_deref(), Some("new"));
```

The generated function returns a vector of dotted Serde paths and JSON rules. It never
reads instance values. With client 0.1.10, pass these pairs to `ConfigSchema::managed`.
The SDK consumes local directives before provisioning. Generating rules does not publish changes.

Use `root_group = "access"` on a struct for its ungrouped root leaves or `group` on
individual leaves to preserve existing wire groups. Only restart fields directly
under a top-level section can be `overridable`. On strings, `instance_id` also
fills the override from the enrolled identity. Overrides cannot enable absent services.
`hot_type` generates a Serde type containing only the struct's direct hot fields.
Deserialize the matching section of the update in your business callback.

Each leaf needs an explicit policy. Use `secret` for sensitive values, `managed` for
coordinated changes, `restart` for restart-only managed settings, or `hot` for editable
scalars. Mark child structs with `section`. Supported types include strings, socket
addresses, booleans, integer types up to 64 bits and string vectors. Integer bounds
use the Meridian signed 64-bit range. `Option<T>` makes a leaf nullable. Missing keys
require `optional` and a compatible Rust default. A section does not override child rules.

Rules can specify `nullable`, `min`, `max`, `format`, `choices = ["a", "b"]`,
`requires = ["field"]` and `cases(a = ["first"], b = ["second"])`.
Use explicit Serde field renames. For an external type, `with = function` supplies
a complete rule as a JSON value. With `#[serde(flatten)]` it supplies a vector of
path and rule pairs instead. Keep metadata free of configuration values.
