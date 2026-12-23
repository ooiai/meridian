CREATE TABLE enrollment_tokens (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    cluster_id bigint NOT NULL REFERENCES clusters,
    issuer bigint NOT NULL REFERENCES operators,
    digest text NOT NULL UNIQUE,
    capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 1000),
    used integer NOT NULL DEFAULT 0 CHECK (used BETWEEN 0 AND capacity),
    credential_hours integer NOT NULL CHECK (credential_hours BETWEEN 1 AND 720),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz
);
CREATE INDEX enrollment_by_cluster ON enrollment_tokens(cluster_id, id DESC);
ALTER TABLE client_credentials ADD COLUMN enrollment_id bigint REFERENCES enrollment_tokens;
