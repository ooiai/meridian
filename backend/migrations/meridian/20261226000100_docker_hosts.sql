-- Only profile names are stored here. Client keys stay on the API host.
CREATE TABLE docker_hosts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    deployment text NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
    address text NOT NULL,
    profile text NOT NULL CHECK (profile ~ '^[a-z][a-z0-9-]{0,62}$'),
    revision bigint NOT NULL DEFAULT 1,
    operation text,
    busy_until timestamptz,
    UNIQUE (deployment, name),
    UNIQUE (deployment, address)
);
