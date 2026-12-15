CREATE DOMAIN resource_code AS TEXT CHECK (VALUE ~ '^[a-z][a-z0-9-]{0,62}$');
CREATE TABLE operators (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 login text NOT NULL UNIQUE, password_hash text NOT NULL,
 admin boolean NOT NULL DEFAULT false, enabled boolean NOT NULL DEFAULT true,
 epoch bigint NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE operator_sessions (
 digest text PRIMARY KEY, operator_id bigint NOT NULL REFERENCES operators,
 epoch bigint NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE INDEX session_expiry ON operator_sessions(expires_at);
CREATE TABLE projects (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, code resource_code UNIQUE NOT NULL,
 enabled boolean NOT NULL DEFAULT true, auth_epoch bigint NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE environments (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project_id bigint NOT NULL REFERENCES projects,
 code resource_code NOT NULL, production boolean NOT NULL, enabled boolean NOT NULL DEFAULT true,
 UNIQUE(project_id,code), UNIQUE(project_id,id)
);
CREATE TABLE applications (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project_id bigint NOT NULL REFERENCES projects,
 code resource_code NOT NULL, enabled boolean NOT NULL DEFAULT true,
 UNIQUE(project_id,code), UNIQUE(project_id,id)
);
CREATE TABLE config_set_definitions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, application_id bigint NOT NULL REFERENCES applications,
 code resource_code NOT NULL, UNIQUE(application_id,code), UNIQUE(application_id,id)
);
CREATE TABLE config_schemas (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, application_id bigint NOT NULL REFERENCES applications,
 version bigint NOT NULL CHECK(version>0), digest text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(application_id,version), UNIQUE(application_id,id)
);
CREATE TABLE config_schema_sets (
 application_id bigint NOT NULL, schema_id bigint NOT NULL, definition_id bigint NOT NULL,
 rules jsonb NOT NULL CHECK(jsonb_typeof(rules)='object'),
 PRIMARY KEY(schema_id,definition_id),
 FOREIGN KEY(application_id,schema_id) REFERENCES config_schemas(application_id,id),
 FOREIGN KEY(application_id,definition_id) REFERENCES config_set_definitions(application_id,id)
);
CREATE TABLE clusters (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project_id bigint NOT NULL, environment_id bigint NOT NULL,
 application_id bigint NOT NULL, code resource_code NOT NULL, enabled boolean NOT NULL DEFAULT true,
 target_schema_id bigint NOT NULL, current_release_id bigint, pending_release_id bigint,
 next_version bigint NOT NULL DEFAULT 1 CHECK(next_version>0),
 CHECK(current_release_id<>pending_release_id),
 UNIQUE(project_id,environment_id,application_id,code), UNIQUE(project_id,id), UNIQUE(application_id,id),
 FOREIGN KEY(project_id,environment_id) REFERENCES environments(project_id,id),
 FOREIGN KEY(project_id,application_id) REFERENCES applications(project_id,id),
 FOREIGN KEY(application_id,target_schema_id) REFERENCES config_schemas(application_id,id)
);
CREATE TABLE project_members (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project_id bigint NOT NULL REFERENCES projects,
 operator_id bigint NOT NULL REFERENCES operators, enabled boolean NOT NULL DEFAULT true,
 UNIQUE(project_id,operator_id), UNIQUE(project_id,id)
);
CREATE TABLE project_grants (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, member_id bigint NOT NULL, project_id bigint NOT NULL,
 cluster_id bigint, capability text NOT NULL, expires_at timestamptz, revoked_at timestamptz,
 CHECK((cluster_id IS NULL AND capability='metadata') OR
 (cluster_id IS NOT NULL AND capability IN ('read','publish','activate','rollback','audit','issue','import'))),
 FOREIGN KEY(project_id,member_id) REFERENCES project_members(project_id,id),
 FOREIGN KEY(project_id,cluster_id) REFERENCES clusters(project_id,id)
);
CREATE UNIQUE INDEX grant_project ON project_grants(member_id,capability) WHERE cluster_id IS NULL AND revoked_at IS NULL;
CREATE UNIQUE INDEX grant_cluster ON project_grants(member_id,cluster_id,capability) WHERE cluster_id IS NOT NULL AND revoked_at IS NULL;
CREATE TABLE project_keys (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project_id bigint NOT NULL REFERENCES projects,
 version bigint NOT NULL CHECK(version>0), wrapped_key bytea NOT NULL,
 active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(project_id,version), UNIQUE(project_id,id)
);
CREATE UNIQUE INDEX one_writer ON project_keys(project_id) WHERE active;
CREATE TABLE config_sets (
 cluster_id bigint NOT NULL, application_id bigint NOT NULL, definition_id bigint NOT NULL,
 PRIMARY KEY(cluster_id,definition_id),
 FOREIGN KEY(application_id,cluster_id) REFERENCES clusters(application_id,id),
 FOREIGN KEY(application_id,definition_id) REFERENCES config_set_definitions(application_id,id)
);
CREATE TABLE config_revisions (
 id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, project_id bigint NOT NULL,
 cluster_id bigint NOT NULL, definition_id bigint NOT NULL, schema_id bigint NOT NULL, revision_no bigint NOT NULL CHECK(revision_no>0),
 ciphertext bytea NOT NULL, content_mac text NOT NULL, key_id bigint NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), created_by bigint NOT NULL REFERENCES operators,
 FOREIGN KEY(project_id,key_id) REFERENCES project_keys(project_id,id),
 FOREIGN KEY(project_id,cluster_id) REFERENCES clusters(project_id,id),
 FOREIGN KEY(cluster_id,definition_id) REFERENCES config_sets,
 FOREIGN KEY(schema_id,definition_id) REFERENCES config_schema_sets,
 UNIQUE(cluster_id,definition_id,revision_no), UNIQUE(cluster_id,definition_id,id)
);
CREATE TABLE config_releases (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, cluster_id bigint NOT NULL, application_id bigint NOT NULL,
 schema_id bigint NOT NULL, version bigint NOT NULL CHECK(version>0),
 base_release_id bigint, rollback_of bigint, manifest_mac text NOT NULL,
 mode text NOT NULL CHECK(mode IN ('hot','restart','coordinated')), reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 240),
 created_at timestamptz NOT NULL DEFAULT now(), created_by bigint NOT NULL REFERENCES operators,
 UNIQUE(cluster_id,id), UNIQUE(cluster_id,version), UNIQUE(cluster_id,id,schema_id),
 FOREIGN KEY(application_id,cluster_id) REFERENCES clusters(application_id,id),
 FOREIGN KEY(application_id,schema_id) REFERENCES config_schemas(application_id,id),
 FOREIGN KEY(cluster_id,base_release_id) REFERENCES config_releases(cluster_id,id),
 FOREIGN KEY(cluster_id,rollback_of) REFERENCES config_releases(cluster_id,id)
);
ALTER TABLE clusters ADD FOREIGN KEY(id,current_release_id) REFERENCES config_releases(cluster_id,id),
 ADD FOREIGN KEY(id,pending_release_id) REFERENCES config_releases(cluster_id,id);
CREATE TABLE config_release_items (
 cluster_id bigint NOT NULL, release_id bigint NOT NULL, definition_id bigint NOT NULL,
 revision_id bigint NOT NULL, schema_id bigint NOT NULL, PRIMARY KEY(release_id,definition_id),
 FOREIGN KEY(cluster_id,release_id,schema_id) REFERENCES config_releases(cluster_id,id,schema_id),
 FOREIGN KEY(schema_id,definition_id) REFERENCES config_schema_sets,
 FOREIGN KEY(cluster_id,definition_id,revision_id) REFERENCES config_revisions(cluster_id,definition_id,id)
);
CREATE TABLE release_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, release_id bigint NOT NULL REFERENCES config_releases,
 action text NOT NULL CHECK(action IN ('prepared','activated','cancelled')),
 operator_id bigint NOT NULL REFERENCES operators, occurred_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(release_id,action)
);
CREATE UNIQUE INDEX one_terminal_event ON release_events(release_id) WHERE action IN ('activated','cancelled');
CREATE TABLE clients (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, cluster_id bigint NOT NULL REFERENCES clusters,
 instance_id resource_code NOT NULL, enabled boolean NOT NULL DEFAULT true,
 UNIQUE(cluster_id,instance_id)
);
CREATE TABLE client_credentials (
 public_id text PRIMARY KEY, client_id bigint NOT NULL REFERENCES clients,
 digest text NOT NULL UNIQUE, valid_from timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL, revoked_at timestamptz, CHECK(expires_at>valid_from)
);
CREATE INDEX client_rotation ON client_credentials(client_id);
CREATE TABLE audit_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 project_id bigint REFERENCES projects, cluster_id bigint, actor text NOT NULL,
 action text NOT NULL, metadata jsonb NOT NULL CHECK(jsonb_typeof(metadata)='object'),
 occurred_at timestamptz NOT NULL DEFAULT now(),
 CHECK(cluster_id IS NULL OR project_id IS NOT NULL),
 FOREIGN KEY(project_id,cluster_id) REFERENCES clusters(project_id,id)
);
CREATE INDEX audit_project ON audit_events(project_id,occurred_at DESC,id DESC);
CREATE INDEX audit_cluster ON audit_events(cluster_id,id DESC);
CREATE TABLE idempotency_records (
 operator_id bigint NOT NULL REFERENCES operators, cluster_id bigint NOT NULL REFERENCES clusters,
 operation text NOT NULL, request_id text NOT NULL, mac text NOT NULL, result jsonb NOT NULL,
 PRIMARY KEY(operator_id,cluster_id,operation,request_id)
);
CREATE FUNCTION immutable_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable history'; END $$;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['config_schemas','config_set_definitions','config_schema_sets','config_revisions','config_releases','config_release_items','release_events','audit_events','idempotency_records']
 LOOP
  EXECUTE format('CREATE TRIGGER no_rewrite BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION immutable_history()', t);
 END LOOP;
END $$;
