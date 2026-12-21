-- Existing schemas remain immutable protocol roots. Field revisions share
-- the application's protocol version and retain their own integrity digest.
ALTER TABLE config_schemas
    ADD COLUMN protocol_schema_id bigint,
    ADD CONSTRAINT config_schemas_protocol_fk
        FOREIGN KEY (application_id, protocol_schema_id)
        REFERENCES config_schemas(application_id, id),
    DROP CONSTRAINT config_schemas_application_id_version_key;

CREATE UNIQUE INDEX config_protocol_version
    ON config_schemas(application_id, version) WHERE protocol_schema_id IS NULL;
CREATE UNIQUE INDEX config_field_revision
    ON config_schemas(protocol_schema_id, digest) WHERE protocol_schema_id IS NOT NULL;
