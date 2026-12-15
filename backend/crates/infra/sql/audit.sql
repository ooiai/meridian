SELECT
jsonb_build_object('id',id::text,'actor',actor,'action',action,'metadata',metadata,'time',occurred_at)
FROM audit_events
WHERE cluster_id=$1 AND id<$2
ORDER BY id DESC LIMIT 50
