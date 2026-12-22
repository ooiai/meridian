CREATE TABLE release_plans (
  release_id bigint PRIMARY KEY,
  cluster_id bigint NOT NULL,
  targets text[] NOT NULL,
  run_at timestamptz,
  state text NOT NULL CHECK(state IN ('review','scheduled','canary','failed','activated','cancelled')),
  managed boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((run_at IS NULL) = (cardinality(targets)>0)),
  FOREIGN KEY(cluster_id,release_id) REFERENCES config_releases(cluster_id,id)
);
CREATE UNIQUE INDEX one_live_plan ON release_plans(cluster_id)
 WHERE state IN ('review','scheduled','canary','failed');
CREATE INDEX scheduled_release_due ON release_plans(run_at) WHERE state='scheduled';

CREATE TABLE sso_attempts (
  state_hash text PRIMARY KEY, browser_hash text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX sso_expiry ON sso_attempts(expires_at);
CREATE TABLE backup_jobs (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor bigint REFERENCES operators, created_at timestamptz NOT NULL DEFAULT now(),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','verified','failed')),
 lease_until timestamptz, finished_at timestamptz, archive text, bytes bigint, restored_releases bigint
);
CREATE UNIQUE INDEX one_active_backup ON backup_jobs((true)) WHERE state IN ('queued','running');
CREATE TABLE backup_worker (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), heartbeat timestamptz NOT NULL
);
CREATE INDEX open_incidents ON incidents(cluster_id) WHERE resolved_at IS NULL;
CREATE INDEX active_clients ON clients(cluster_id, instance_id) WHERE enabled;
