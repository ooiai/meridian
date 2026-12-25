-- One short-lived encrypted exchange under the docker_hosts operation lease.
-- Browsing directories must not create versions or displace a deploy preview.
ALTER TABLE compose_agents
    ADD COLUMN directory_request bytea,
    ADD COLUMN directory_reply bytea;
