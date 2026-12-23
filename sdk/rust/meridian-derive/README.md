# meridian-config-client-derive

Derive Meridian field metadata from named Rust structs. Add `meridian-config-client-derive` and
`serde_json` to your dependencies. Use `serde` with its derive feature for deserialization.

```rust
use meridian_config_client_derive::MeridianConfig;
use serde::Deserialize;

#[derive(Deserialize, MeridianConfig)]
struct Worker {
    #[meridian(restart, min = 1, max = 1024)]
    concurrency: usize,

    #[serde(default, rename = "label")]
    #[meridian(hot, optional, max = 64)]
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
```

The generated function returns a vector of dotted Serde paths and JSON rules. It never
reads instance values. The application maps paths to wire groups, validates incoming
snapshots and supplies handlers for hot fields. Generating rules does not publish changes.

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
