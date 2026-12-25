-- Old agents send a JSON array of names. Discovery agents send an object
-- keyed by project name with an opaque identity derived from the local paths.
ALTER TABLE compose_agents ADD COLUMN scan_requested boolean NOT NULL DEFAULT false;
ALTER TABLE compose_jobs
    ADD COLUMN project_key text NOT NULL DEFAULT '',
    ADD COLUMN released_at timestamptz;
CREATE INDEX compose_current ON compose_jobs(host_id,revision,project,project_key,id DESC)
    WHERE released_at IS NULL AND state='ok' AND action <> 'preview';
