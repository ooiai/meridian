CREATE TABLE deployment_inventory (
    cluster_id bigint PRIMARY KEY REFERENCES clusters,
    builds jsonb NOT NULL CHECK (jsonb_typeof(builds)='object' AND builds <> '{}'::jsonb),
    expires_at timestamptz NOT NULL,
    updated_by bigint NOT NULL REFERENCES operators
);
ALTER TABLE operator_sessions ADD COLUMN authenticated_at timestamptz NOT NULL DEFAULT now();
UPDATE operator_sessions SET revoked_at=now() WHERE revoked_at IS NULL;
CREATE INDEX audit_subject_time ON audit_events(actor,occurred_at DESC);
