-- One outbound agent per Docker host. Editing the host invalidates its binding.
CREATE TABLE compose_agents (
    host_id bigint PRIMARY KEY REFERENCES docker_hosts(id) ON DELETE CASCADE,
    revision bigint NOT NULL,
    token_digest text UNIQUE NOT NULL,
    projects jsonb NOT NULL DEFAULT '[]',
    seen_at timestamptz
);

-- Successful imports and applies double as immutable versions. Keep history
-- after a host is removed. Identity values are never reused.
CREATE TABLE compose_jobs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    host_id bigint NOT NULL,
    revision bigint NOT NULL,
    project text NOT NULL,
    actor bigint NOT NULL,
    action text NOT NULL CHECK (action IN ('import','preview','deploy','rollback')),
    base_id bigint,
    target_id bigint,
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','ok','failed','expired')),
    detail text,
    services jsonb NOT NULL DEFAULT '[]',
    fingerprint text,
    document bytea,
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);
CREATE UNIQUE INDEX compose_one_active ON compose_jobs(host_id) WHERE state IN ('queued','running');
CREATE INDEX compose_history ON compose_jobs(host_id, revision, project, id DESC);
