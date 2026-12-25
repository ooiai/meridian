-- TLS engine hosts keep their original endpoint. Outbound agents need neither field.
ALTER TABLE docker_hosts
    ALTER COLUMN address DROP NOT NULL,
    ALTER COLUMN profile DROP NOT NULL,
    ADD CONSTRAINT docker_endpoint_pair CHECK ((address IS NULL) = (profile IS NULL)),
    ADD COLUMN join_digest text UNIQUE,
    ADD COLUMN join_until timestamptz,
    ADD CONSTRAINT agent_ticket_pair CHECK ((join_digest IS NULL) = (join_until IS NULL));
ALTER TABLE compose_jobs ADD COLUMN service_changes jsonb;
