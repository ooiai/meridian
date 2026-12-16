# meridian-config-protocol

Serde wire types for the [Meridian configuration service](https://github.com/ooiai/meridian).
Use `Request` for machine requests and reports, `Scope` and `Contract` for matching
an application deployment, and `Snapshot` for versioned configuration. Treat snapshot
contents as sensitive.

For fetching and watching configuration, use
[meridian-config-client](https://crates.io/crates/meridian-config-client).
The crate version, configuration contract version and snapshot revision are independent.
