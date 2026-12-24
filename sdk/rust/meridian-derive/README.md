# meridian-config-client-derive

Derive Meridian field metadata from named Rust structs. Add `meridian-config-client-derive` and
`serde_json` to your dependencies. Use `serde` with its derive feature for deserialization.

```rust
use meridian_config_client_derive::MeridianConfig;
use serde::Deserialize;

#[derive(Deserialize, MeridianConfig)]
#[meridian(hot_type = WorkerUpdates)]
struct Worker {
    #[meridian(overridable, min = 1, max = 1024)]
    concurrency: usize,

    #[serde(default, rename = "label")]
    #[meridian(hot, group = "labels", optional, max = 64)]
    display_name: Option<String>,
}

#[derive(Deserialize, MeridianConfig)]
struct Config {
    worker: Worker,
    request_timeout: Option<u64>,
}

let fields = Config::meridian_fields();
assert_eq!(fields[1].0, "worker.label");
assert_eq!(fields[1].1["mode"], "hot");
assert_eq!(fields[2].1["mode"], "hot");
assert_eq!(fields[2].1["optional"], true);
let update: WorkerUpdates = serde_json::from_value(serde_json::json!({"label":"new"})).unwrap();
assert_eq!(update.display_name.as_deref(), Some("new"));
```

The generated function returns a vector of dotted Serde paths and JSON rules. It never
reads instance values. With client 0.1.12 or later use `application!(Config)` or pass these pairs to `ConfigSchema::managed`.
The SDK consumes local directives before provisioning. Generating rules does not publish changes.

Use `root_group = "access"` on a struct for its ungrouped root leaves or `group` on
individual leaves to preserve existing wire groups. Only restart fields directly
under a top-level section can be `overridable`. On strings, `instance_id` also
fills the override from the enrolled identity. Overrides cannot enable absent services.
`hot_type` generates a Serde type containing only the struct's direct hot fields.
Deserialize the matching section of the update in your business callback.

Since 0.1.11, child structs deriving `MeridianConfig` are nested automatically.
Since 0.1.13 plain string, integer and boolean fields default to hot and editable.
Use `#[meridian(restart)]` for values consumed only at startup. Deployment fields,
overrides, socket addresses and string vectors still default to managed restart.
Explicit policies keep their previous behavior. Existing clusters retain their
published rules. Add new editable fields in the console using the Serde name,
matching type and hot mode. Use the client's `spawn_config` to consume multiple
hot sections as one validated application snapshot. Supported
scalars include strings, socket addresses, booleans and integers up to 64 bits
within the signed 64-bit wire range. `Option<T>` allows null. Without an explicit
policy, `Option<T>` and fields marked `#[serde(default)]` also allow missing keys.
Use these for additions that must work with older snapshots. Required fields
must already exist when the application starts.

Always mark sensitive values `secret`. The macro rejects some common credential
names without a policy but cannot identify arbitrary secrets. Use `managed` for
coordinated changes and `hot` for editable scalars with an application handler.
Existing explicit policies, including `section` and `restart`, retain their old
behavior. Explicit leaf policies require `optional` to allow missing keys.

Rules can specify `nullable`, `min`, `max`, `format`, `choices = ["a", "b"]`,
`requires = ["field"]` and `cases(a = ["first"], b = ["second"])`.
Use explicit Serde field renames. For an external type, `with = function` supplies
a complete rule as a JSON value. With `#[serde(flatten)]` it supplies a vector of
path and rule pairs instead. Keep metadata free of configuration values.

## Application declarations (0.1.12)

- `#[meridian(hot_type = Updates, target = Runtime)]` generates `From<&Config>`
  for a matching runtime struct and `Updates::apply(&mut Arc<Runtime>) -> bool`.
  The target must have the same members. The update compares only hot fields
  and preserves existing snapshots when the Arc is shared.
- `#[meridian(records = Row)]` derives public, list and private columns from a
  row type. Mark one row string `#[meridian(managed, identity)]` and mark
  private fields `secret`.
- For a public flattened external type with serializable defaults,
  `#[meridian(defaults)]` infers nullable restart fields from named sections
  of strings, booleans and integers. Use only for non-sensitive settings.
- `deployment` includes a section or leaf in the deployment document.
  Override permission still requires an explicit override declaration.

Only applications migrating an existing v1 layout need compatibility metadata.
On the root, `v1_hash = ["resources", "delivery.transport"]` preserves the ordered
JSON inputs to the historical resource digest. Mark members of each old group
with `v1_group = "resources"` or its original name. New ungrouped roots join
the first digest group on import. A nested `v1_flat` live value used its own
name in the parent group. A `v1_key = "name"` alias restores an active nonempty
string from the old group using the provider's declared `cases`. These directives
are stripped from the v2 schema.

## 0.1.15

- `#[meridian(secret, revealable)]` opts a plain secret string into the
  server's permission-checked reveal operation. Record arrays opt in only when
  every private column is explicitly marked. Other secrets remain write-only.
- `#[meridian(target = Runtime)]` generates a consuming `From<Config>` using
  matching Rust field names. Use `#[meridian(skip_target)]` for local fields
  absent from the target. The existing `hot_type` adapter remains borrowing.
- `#[meridian(legacy = OldFields)]` on a required, flat top-level section
  declares extra keys accepted on input. Derive `MeridianConfig` on
  `OldFields` for those keys alone. The section deserializer must reject
  ambiguous forms. Its serializer emits the current representation.
  Use the 0.1.15 client application macro to register the conversions.
