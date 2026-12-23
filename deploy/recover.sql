-- Run once against an isolated, restored database before starting any listener.
-- Verify the external high water mark per cluster before enabling any project.
BEGIN;
LOCK TABLE projects, operators, clients IN EXCLUSIVE MODE;
UPDATE projects SET enabled=false, auth_epoch=auth_epoch+1;
UPDATE cluster_notifications SET enabled=false, delivery_state='{}', revision=revision+1;
UPDATE operators SET epoch=epoch+1, enabled=false WHERE NOT admin;
UPDATE operators SET epoch=epoch+1 WHERE admin;
UPDATE operator_sessions SET revoked_at=now() WHERE revoked_at IS NULL;
UPDATE clusters SET renewal_actor=NULL,renewal_revision=renewal_revision+1;
UPDATE projects SET owner_id=NULL;
DELETE FROM sso_attempts;
DELETE FROM backup_worker;
UPDATE backup_jobs SET state='failed',finished_at=now() WHERE state IN ('queued','running');
UPDATE release_plans SET state='failed',updated_at=now() WHERE state IN ('scheduled','review','canary');
DELETE FROM client_rotations;
-- Archives made before enrollment do not have this table.
DO $$
BEGIN
    IF to_regclass('enrollment_tokens') IS NOT NULL THEN
        UPDATE enrollment_tokens SET revoked_at=now() WHERE revoked_at IS NULL;
    END IF;
END $$;
UPDATE client_credentials SET revoked_at=now() WHERE revoked_at IS NULL;
UPDATE project_grants SET revoked_at=now() WHERE revoked_at IS NULL;
UPDATE deployment_inventory SET expires_at=now();
INSERT INTO audit_events(actor,action,metadata) VALUES('recovery','freeze-all','{}');
COMMIT;
