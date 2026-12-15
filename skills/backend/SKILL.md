---
name: meridian-backend
description: Review or implement Meridian Rust, SQL, protocol, release, identity and recovery changes.
---
Trace the request from backend/crates/api-http through infra to domain and database constraints. Inspect sdk/rust separately. Preserve immutable releases, scope-bound credentials, redaction and monotonic versions. Exercise tests/integration.py only against a dedicated local-test deployment. Include real migration, race and recovery evidence for storage changes.
