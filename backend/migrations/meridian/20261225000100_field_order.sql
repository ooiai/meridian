-- Display metadata stays outside immutable schemas and release manifests.
CREATE TABLE cluster_field_orders (
    cluster_id bigint PRIMARY KEY REFERENCES clusters(id),
    paths text[] NOT NULL DEFAULT '{}',
    pending_paths text[]
);

-- Historical JSON objects lost key order. Use first activated version, then
-- name within a version. Only seed paths still in the target schema.
WITH versions AS (
    SELECT r.cluster_id, r.schema_id, min(r.version) AS first_version
    FROM config_releases r JOIN release_events e ON e.release_id=r.id AND e.action='activated'
    GROUP BY r.cluster_id, r.schema_id
    UNION ALL
    SELECT id, target_schema_id, next_version FROM clusters
), fields AS (
    SELECT v.cluster_id, d.code::text AS grp, f.key, min(v.first_version) AS first_version
    FROM versions v
    JOIN config_schema_sets s ON s.schema_id=v.schema_id
    JOIN config_set_definitions d ON d.id=s.definition_id
    JOIN clusters c ON c.id=v.cluster_id
    JOIN config_schema_sets t ON t.schema_id=c.target_schema_id AND t.definition_id=s.definition_id
    CROSS JOIN LATERAL jsonb_object_keys(s.rules->'fields') f(key)
    WHERE (t.rules->'fields') ? f.key
    GROUP BY v.cluster_id, d.code, f.key
), paths AS (
    SELECT cluster_id, grp AS path, min(first_version) AS first_version FROM fields GROUP BY cluster_id, grp
    UNION ALL
    SELECT cluster_id, grp || '.' || key, first_version FROM fields
)
INSERT INTO cluster_field_orders(cluster_id, paths)
SELECT cluster_id, array_agg(path ORDER BY first_version, path COLLATE "C")
FROM paths GROUP BY cluster_id;
