CREATE TABLE cluster_notifications (
    cluster_id bigint PRIMARY KEY REFERENCES clusters,
    revision bigint NOT NULL CHECK (revision > 0),
    settings bytea NOT NULL,
    enabled boolean NOT NULL,
    next_check timestamptz NOT NULL DEFAULT now(),
    delivery_state jsonb NOT NULL DEFAULT '{}',
    history jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX notifications_due ON cluster_notifications(next_check) WHERE enabled;

CREATE VIEW credential_notices AS
  SELECT l.cluster_id,k.public_id,k.client_id,k.valid_from,k.expires_at,k.revoked_at,l.instance_id,
    CASE WHEN k.revoked_at IS NULL AND l.enabled THEN
      CASE WHEN k.expires_at<=now() THEN
        CASE WHEN NOT EXISTS (SELECT FROM client_credentials n WHERE n.client_id=k.client_id
          AND (n.valid_from,n.public_id)>(k.valid_from,k.public_id)) THEN 'expired' END
        WHEN k.expires_at<=now()+interval '24 hours' THEN 'urgent'
        WHEN k.expires_at<=now()+interval '7 days' THEN 'soon'
      END
    END AS notice
  FROM clients l JOIN client_credentials k ON k.client_id=l.id;
