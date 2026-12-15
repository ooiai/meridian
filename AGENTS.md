# Meridian

Independent configuration service. Read the relevant backend or frontend skill before changing behavior. Keep business-specific mappings in the application that owns them. Never place credentials in examples, logs, browser state or Git.

- Use explicit deployment, project, environment, application and cluster IDs. Test access allowed and denied for equal names in different projects.
- Domain owns rules. Infra owns SQL and atomic transactions. HTTP validates the caller. The binary wires dependencies. The Rust SDK may depend on protocol only among server crates.
- Only add migrations. Verify forward migration, repeated execution, concurrent publication and rollback on isolated PostgreSQL. Never point tests at shared data.
- Keep console code under frontend/apps/console. Imports flow from routes to features to shared. Keep machine, credential issuance and secret import routes out of the browser proxy.
- Run focused checks and make check. Document missing live coverage. Never commit, push or deploy without authorization.
