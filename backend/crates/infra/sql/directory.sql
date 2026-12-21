-- Administrative metadata only. Reading a configuration still requires a cluster grant.
SELECT jsonb_build_object(
  'projects', ARRAY(
    SELECT jsonb_build_object('id',id::text,'name',code,'enabled',enabled,
      'epoch',auth_epoch::text,'created',created_at)
    FROM projects ORDER BY code
  ),
  'clusters', ARRAY(
    SELECT jsonb_build_object(
      'scope',jsonb_build_object('project',c.project_id::text,'environment',e.id::text,
        'application',a.id::text,'cluster',c.id::text),
      'project',p.code,'environment',e.code,'application',a.code,'cluster',c.code,
      'production',e.production,'enabled',p.enabled AND e.enabled AND a.enabled AND c.enabled,
      'epoch',p.auth_epoch::text,'version',r.version::text,'pending',c.pending_release_id IS NOT NULL)
    FROM clusters c JOIN projects p ON p.id=c.project_id
    JOIN environments e ON e.id=c.environment_id AND e.project_id=c.project_id
    JOIN applications a ON a.id=c.application_id AND a.project_id=c.project_id
    LEFT JOIN config_releases r ON r.id=c.current_release_id AND r.cluster_id=c.id
    ORDER BY p.code,e.code,a.code,c.code
  ),
  'members', ARRAY(
    SELECT jsonb_build_object('id',id::text,'login',login,'epoch',epoch::text,'admin',admin,'enabled',enabled,'created',created_at)
    FROM operators ORDER BY login
  ),
  'grants', ARRAY(
    SELECT jsonb_build_object('login',o.login,'cluster',g.cluster_id::text,
      'capabilities',array_agg(g.capability ORDER BY g.capability),
      'expires',g.expires_at,'expired',coalesce(g.expires_at<=now(),false))
    FROM project_grants g JOIN project_members m ON m.id=g.member_id AND m.project_id=g.project_id
    JOIN operators o ON o.id=m.operator_id
    WHERE g.cluster_id IS NOT NULL AND g.revoked_at IS NULL AND m.enabled
    GROUP BY o.login,g.cluster_id,g.expires_at ORDER BY o.login,g.cluster_id
  )
)
FROM operators WHERE id=$1 AND enabled AND admin
