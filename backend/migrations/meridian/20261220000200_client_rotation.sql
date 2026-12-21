-- Only public identifiers and operator approval live here. The SDK owns the secret.
CREATE TABLE client_rotations (
    old_key text PRIMARY KEY REFERENCES client_credentials(public_id),
    new_key text NOT NULL UNIQUE CHECK (new_key <> old_key),
    actor bigint NOT NULL REFERENCES operators(id),
    hours integer NOT NULL CHECK (hours BETWEEN 1 AND 720),
    run_id text NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(),
    staged boolean NOT NULL DEFAULT false
);
