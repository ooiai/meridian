-- Project owners see only their own resources and existing project members.
WITH actor AS (SELECT id,admin FROM operators WHERE id=$1 AND enabled),
visible AS (SELECT p.* FROM projects p,actor o WHERE o.admin OR (p.owner_id=o.id AND p.enabled))
SELECT jsonb_build_object(
  'projects', ARRAY(
    SELECT jsonb_build_object('id',id::text,'name',code,'enabled',enabled,'archived',archived,
      'display_name',display_name,'description',description,'owner',owner_id::text,
      'epoch',auth_epoch::text,'created',created_at)
    FROM visible ORDER BY code
  ),
  'environments',ARRAY(SELECT jsonb_build_object('id',id::text,'name',code,'project',project_id::text,
    'production',production,'enabled',enabled,'display_name',display_name,'description',description)
    FROM environments WHERE project_id IN (SELECT id FROM visible) ORDER BY code),
  'applications',ARRAY(SELECT jsonb_build_object('id',id::text,'name',code,'project',project_id::text,
    'enabled',enabled,'display_name',display_name,'description',description)
    FROM applications WHERE project_id IN (SELECT id FROM visible) ORDER BY code),
  'templates',ARRAY(SELECT jsonb_build_object('id',id::text,'name',name,'revision',revision::text,'capabilities',capabilities)
    FROM access_templates WHERE (SELECT admin FROM actor) ORDER BY name),
  'clusters', ARRAY(
    SELECT jsonb_build_object(
      'scope',jsonb_build_object('project',c.project_id::text,'environment',e.id::text,
        'application',a.id::text,'cluster',c.id::text),
      'project',p.code,'environment',e.code,'application',a.code,'cluster',c.code,
      'production',e.production,'enabled',p.enabled AND e.enabled AND a.enabled AND c.enabled,
      'active',c.enabled,'archived',c.archived,'display_name',c.display_name,'description',c.description,
      'review',c.require_review,'credentials',coalesce(k.n,0),
      'epoch',p.auth_epoch::text,'version',r.version::text,'pending',c.pending_release_id IS NOT NULL)
    FROM clusters c JOIN visible p ON p.id=c.project_id
    JOIN environments e ON e.id=c.environment_id AND e.project_id=c.project_id
    JOIN applications a ON a.id=c.application_id AND a.project_id=c.project_id
    LEFT JOIN config_releases r ON r.id=c.current_release_id AND r.cluster_id=c.id
    LEFT JOIN (SELECT cluster_id,count(*) n FROM clients l JOIN client_credentials k ON k.client_id=l.id
      WHERE l.enabled AND k.revoked_at IS NULL AND k.expires_at>now() GROUP BY cluster_id) k ON k.cluster_id=c.id
    ORDER BY p.code,e.code,a.code,c.code
  ),
  'members', ARRAY(
    SELECT jsonb_build_object('id',id::text,'login',login,'epoch',epoch::text,'admin',admin,'enabled',enabled,'created',created_at)
    FROM operators WHERE (SELECT admin FROM actor) OR id=$1 OR id IN (
      SELECT operator_id FROM project_members WHERE project_id IN (SELECT id FROM visible))
    ORDER BY login
  ),
  'grants', ARRAY(
    SELECT jsonb_build_object('login',o.login,'cluster',g.cluster_id::text,
      'capabilities',array_agg(g.capability ORDER BY g.capability),
      'expires',g.expires_at,'expired',coalesce(g.expires_at<=now(),false))
    FROM project_grants g JOIN project_members m ON m.id=g.member_id AND m.project_id=g.project_id
    JOIN operators o ON o.id=m.operator_id
    WHERE g.cluster_id IS NOT NULL AND g.revoked_at IS NULL AND m.enabled AND g.project_id IN (SELECT id FROM visible)
    GROUP BY o.login,g.cluster_id,g.expires_at ORDER BY o.login,g.cluster_id
  )
)
FROM actor WHERE admin OR EXISTS(SELECT FROM visible)
