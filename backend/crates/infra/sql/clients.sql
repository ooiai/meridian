SELECT
jsonb_build_object('instance',l.instance_id,'key',k.public_id,'expires',k.expires_at,'revoked',k.revoked_at)
FROM clients l
JOIN client_credentials k ON k.client_id=l.id
WHERE l.cluster_id=$1
ORDER BY l.id DESC LIMIT 100
