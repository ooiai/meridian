SELECT
jsonb_build_object('id',r.id::text,'version',r.version::text,'contract',s.version::text,'reason',reason,'mode',mode,'time',r.created_at,'event',(SELECT
action
FROM release_events
WHERE release_id=r.id
ORDER BY id DESC LIMIT 1))
FROM config_releases r JOIN config_schemas s ON s.id=r.schema_id
WHERE cluster_id=$1 AND r.id<$2
ORDER BY r.id DESC LIMIT 50
