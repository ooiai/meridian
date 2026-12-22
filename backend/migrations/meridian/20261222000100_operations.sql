-- Keep resource codes, application protocols and published snapshots immutable.
ALTER TABLE projects ADD COLUMN display_name text NOT NULL DEFAULT '',
 ADD COLUMN description text NOT NULL DEFAULT '',
 ADD COLUMN owner_id bigint REFERENCES operators, ADD COLUMN archived boolean NOT NULL DEFAULT false;
ALTER TABLE environments ADD COLUMN display_name text NOT NULL DEFAULT '',
 ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE applications ADD COLUMN display_name text NOT NULL DEFAULT '',
 ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE clusters ADD COLUMN display_name text NOT NULL DEFAULT '',
 ADD COLUMN description text NOT NULL DEFAULT '', ADD COLUMN archived boolean NOT NULL DEFAULT false,
 ADD COLUMN require_review boolean NOT NULL DEFAULT false,
 ADD COLUMN renewal_actor bigint REFERENCES operators,
 ADD COLUMN renewal_lead integer NOT NULL DEFAULT 24,
 ADD COLUMN renewal_hours integer NOT NULL DEFAULT 720,
 ADD CONSTRAINT valid_renewal CHECK(renewal_lead BETWEEN 1 AND 359 AND renewal_hours BETWEEN 2*renewal_lead AND 720);

CREATE TABLE access_templates (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text UNIQUE NOT NULL,
 capabilities text[] NOT NULL, revision bigint NOT NULL DEFAULT 1
);
CREATE TABLE release_reviews (
 release_id bigint PRIMARY KEY REFERENCES config_releases,
 reviewer bigint NOT NULL REFERENCES operators, decision text NOT NULL CHECK(decision IN ('approved','rejected','withdrawn')),
 comment text NOT NULL, decided_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER no_rewrite BEFORE UPDATE OR DELETE ON release_reviews FOR EACH ROW EXECUTE FUNCTION immutable_history();

CREATE TABLE incidents (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 cluster_id bigint NOT NULL REFERENCES clusters, instance text NOT NULL, subject text NOT NULL,
 event text NOT NULL, started_at timestamptz NOT NULL DEFAULT now(), changed_at timestamptz NOT NULL DEFAULT now(),
 acknowledged_by bigint REFERENCES operators, acknowledged_at timestamptz, muted_until timestamptz,
 resolved_at timestamptz
);
CREATE UNIQUE INDEX active_incident ON incidents(cluster_id,subject) WHERE resolved_at IS NULL;
CREATE INDEX incident_timeline ON incidents(cluster_id,id DESC);
CREATE TABLE cluster_checks (
 cluster_id bigint PRIMARY KEY REFERENCES clusters, due timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX due_check ON cluster_checks(due);
ALTER TABLE clusters ADD COLUMN renewal_revision bigint NOT NULL DEFAULT 1;
ALTER TABLE client_credentials ADD COLUMN renewal_paused boolean NOT NULL DEFAULT false;
