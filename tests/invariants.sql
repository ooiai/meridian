-- Execute on a disposable test database after the integration suite.
BEGIN;
DO $$
DECLARE
    a clusters%ROWTYPE;
    b clusters%ROWTYPE;
    previous_count bigint;
BEGIN
    SELECT * INTO STRICT a FROM clusters WHERE current_release_id IS NOT NULL ORDER BY id LIMIT 1;
    SELECT * INTO STRICT b FROM clusters WHERE current_release_id IS NOT NULL AND project_id<>a.project_id ORDER BY id LIMIT 1;
    BEGIN
        UPDATE clusters SET current_release_id=b.current_release_id WHERE id=a.id;
        RAISE EXCEPTION 'foreign release accepted';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    BEGIN
        UPDATE clusters SET target_schema_id=b.target_schema_id WHERE id=a.id;
        RAISE EXCEPTION 'foreign contract accepted';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    BEGIN
        UPDATE clusters SET pending_release_id=a.current_release_id WHERE id=a.id;
        RAISE EXCEPTION 'duplicate pointer accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        UPDATE config_releases SET reason='overwrite' WHERE id=a.current_release_id;
        RAISE EXCEPTION 'mutable release';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM<>'immutable history' THEN RAISE; END IF;
    END;
    SELECT count(*) INTO previous_count FROM config_releases;
    BEGIN
        INSERT INTO config_releases(cluster_id,application_id,schema_id,version,manifest_mac,mode,reason,created_by)
        SELECT cluster_id,application_id,schema_id,a.next_version,manifest_mac,mode,'interrupted',created_by
        FROM config_releases WHERE id=a.current_release_id;
        RAISE EXCEPTION 'abort transaction';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM<>'abort transaction' THEN RAISE; END IF;
    END;
    IF previous_count<>(SELECT count(*) FROM config_releases) THEN
        RAISE EXCEPTION 'partial release';
    END IF;
END $$;
ROLLBACK;
