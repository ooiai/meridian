SELECT
jsonb_build_object('id',r.id::text,'version',r.version::text,'contract',coalesce(original.version,s.version)::text,'author',o.login,'rollback',r.rollback_of::text,'base',r.base_release_id::text,'reason',reason,'mode',mode,'time',r.created_at,'event',(SELECT
action
FROM release_events
WHERE release_id=r.id
ORDER BY id DESC LIMIT 1))
FROM config_releases r JOIN config_schemas s ON s.id=r.schema_id
LEFT JOIN config_schemas original ON original.id=s.protocol_schema_id
JOIN operators o ON o.id=r.created_by
WHERE cluster_id=$1 AND r.id<$2
ORDER BY r.id DESC LIMIT 51
