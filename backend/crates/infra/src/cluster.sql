SELECT c.*,e.production,p.auth_epoch,(p.enabled AND e.enabled AND a.enabled AND c.enabled) AS project_enabled
FROM clusters c
JOIN projects p ON p.id=c.project_id
JOIN environments e ON e.id=c.environment_id
JOIN applications a ON a.id=c.application_id
WHERE c.id=$1
