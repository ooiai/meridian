WITH keys AS (
  SELECT * FROM credential_notices WHERE cluster_id=$1
)
SELECT ARRAY(
SELECT jsonb_build_object('instance',k.instance_id,'key',k.public_id,'issued',k.valid_from,
  'expires',k.expires_at,'revoked',k.revoked_at,'notice',k.notice,
  'next',r.new_key,'pickup_until',CASE WHEN NOT r.staged THEN r.requested_at+interval '10 minutes' END,
  'pending',CASE WHEN r.old_key=k.public_id THEN 'switching' WHEN r.new_key=k.public_id THEN 'confirming' END,
  'overlap',EXISTS(SELECT FROM client_credentials other WHERE other.client_id=k.client_id
    AND other.public_id<>k.public_id AND other.revoked_at IS NULL AND other.expires_at>now()))
FROM keys k
LEFT JOIN client_rotations r ON (r.old_key=k.public_id OR r.new_key=k.public_id)
  AND ((NOT r.staged AND r.requested_at>now()-interval '10 minutes')
    OR (r.staged AND EXISTS(SELECT FROM client_credentials n WHERE n.public_id=r.new_key
         AND n.revoked_at IS NULL AND n.expires_at>now())))
WHERE NOT $4 AND (NOT $3 OR k.notice IS NOT NULL) AND ($2::text IS NULL OR (k.valid_from,k.public_id) < (
  SELECT prev.valid_from,prev.public_id FROM client_credentials prev
  JOIN clients owner ON owner.id=prev.client_id
  WHERE owner.cluster_id=$1 AND prev.public_id=$2
))
ORDER BY k.valid_from DESC,k.public_id DESC LIMIT 101
), count(notice), count(*) FILTER (WHERE notice IN ('urgent','expired'))
FROM keys
