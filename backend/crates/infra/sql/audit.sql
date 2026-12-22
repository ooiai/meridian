SELECT jsonb_build_object('id',e.id::text,'actor',e.actor,'login',o.login,
  'action',e.action,'metadata',e.metadata,'time',e.occurred_at)
FROM audit_events e LEFT JOIN operators o ON o.id::text=e.actor
WHERE (e.cluster_id=$1 OR (e.cluster_id IS NULL AND e.action IN ('freeze','unfreeze','resource')
  AND e.project_id=(SELECT project_id FROM clusters WHERE id=$1)))
  AND e.id<$2
  AND ($3::text IS NULL OR e.action=$3)
  AND ($4::text IS NULL OR e.actor=$4 OR strpos(lower(o.login),lower($4))>0)
  AND ($5::bigint IS NULL OR e.occurred_at>=to_timestamp($5/1000.0))
  AND ($6::bigint IS NULL OR e.occurred_at<to_timestamp($6/1000.0))
  AND ($7::text IS NULL OR strpos(lower(e.metadata::text),lower($7))>0)
ORDER BY e.id DESC LIMIT 51
