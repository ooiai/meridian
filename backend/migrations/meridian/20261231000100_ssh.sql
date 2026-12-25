CREATE TABLE ssh_credentials (
    deployment text NOT NULL,
    id text NOT NULL,
    name text NOT NULL,
    username text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('password','key')),
    ciphertext bytea NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    PRIMARY KEY (deployment,id),
    UNIQUE (deployment,name)
);
CREATE TABLE agent_endpoints (
    deployment text PRIMARY KEY,
    origins jsonb NOT NULL
);
ALTER TABLE docker_hosts
    ADD COLUMN ssh_ip text,
    ADD COLUMN ssh_port integer CHECK (ssh_port BETWEEN 1 AND 65535),
    ADD COLUMN ssh_username text,
    ADD COLUMN ssh_credential text,
    ADD COLUMN ssh_pin text,
    ADD COLUMN ssh_revision bigint NOT NULL DEFAULT 0,
    ADD COLUMN ssh_checked_at timestamptz,
    ADD COLUMN ssh_task text,
    ADD COLUMN ssh_stage text,
    ADD COLUMN ssh_managed boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT ssh_reference FOREIGN KEY(deployment,ssh_credential) REFERENCES ssh_credentials(deployment,id),
    ADD CONSTRAINT ssh_endpoint UNIQUE(deployment,ssh_ip,ssh_port);
ALTER TABLE compose_agents ADD COLUMN agent_version text;
