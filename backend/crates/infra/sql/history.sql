SELECT
jsonb_build_object('id',r.id::text,'version',r.version::text,'contract',coalesce(original.version,s.version)::text,'plan',(SELECT jsonb_build_object('state',state,'instances',targets,'at',extract(epoch FROM run_at)::bigint)
 FROM release_plans WHERE release_id=r.id),'author',o.login,'rollback',r.rollback_of::text,'base',r.base_release_id::text,'reason',reason,'mode',mode,'time',r.created_at,'review',(SELECT jsonb_build_object('decision',q.decision,'reviewer',u.login,'comment',q.comment,'time',q.decided_at) FROM release_reviews q JOIN operators u ON u.id=q.reviewer WHERE q.release_id=r.id),'event',(SELECT
action
FROM release_events
WHERE release_id=r.id
ORDER BY id DESC LIMIT 1))
FROM config_releases r JOIN config_schemas s ON s.id=r.schema_id
LEFT JOIN config_schemas original ON original.id=s.protocol_schema_id
JOIN operators o ON o.id=r.created_by
WHERE cluster_id=$1 AND r.id<$2
ORDER BY r.id DESC LIMIT $3
