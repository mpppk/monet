ALTER TABLE visualization_resources ADD COLUMN relation_sync TEXT;
--> statement-breakpoint
INSERT OR IGNORE INTO visualization_resources (
  id,
  wiki_id,
  source_key,
  revision,
  deleted,
  relation_sync,
  created_at,
  updated_at
)
SELECT
  g.id,
  (
    SELECT wp.wiki_id
    FROM json_each(json_extract(g.state, '$.sources')) AS s
    JOIN wiki_pages AS wp ON wp.id = json_extract(s.value, '$.noteId')
    LIMIT 1
  ) AS wiki_id,
  NULL,
  g.revision,
  0,
  json_object(
    'sources', json(COALESCE(json_extract(g.state, '$.sources'), '[]')),
    'baseline', json(COALESCE(json_extract(g.state, '$.baseline'), '[]')),
    'reviewedVersions', json(COALESCE(json_extract(g.state, '$.reviewedVersions'), '{}'))
  ),
  CAST(strftime('%s', 'now') AS INTEGER) * 1000,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM note_relation_graphs AS g
WHERE (
  SELECT wp.wiki_id
  FROM json_each(json_extract(g.state, '$.sources')) AS s
  JOIN wiki_pages AS wp ON wp.id = json_extract(s.value, '$.noteId')
  LIMIT 1
) IS NOT NULL
AND EXISTS (
  SELECT 1
  FROM json_each(json_extract(g.state, '$.items')) AS j
  WHERE json_extract(j.value, '$.kind') = 'node'
);
--> statement-breakpoint
INSERT OR IGNORE INTO visualization_revisions (
  resource_id,
  revision,
  schema_version,
  data,
  created_at
)
SELECT
  g.id,
  g.revision,
  1,
  json_object(
    'kind', 'relation',
    'title', g.title,
    'nodes', json((
      SELECT json_group_array(
        CASE
          WHEN json_extract(j.value, '$.x') IS NOT NULL AND json_extract(j.value, '$.y') IS NOT NULL THEN
            json_object(
              'id', json_extract(j.value, '$.id'),
              'label', json_extract(j.value, '$.label'),
              'x', json_extract(j.value, '$.x'),
              'y', json_extract(j.value, '$.y'),
              'evidence', json(COALESCE(json_extract(j.value, '$.evidence'), '[]')),
              'inferred', CASE WHEN json_extract(j.value, '$.inferred') THEN json('true') ELSE json('false') END
            )
          ELSE
            json_object(
              'id', json_extract(j.value, '$.id'),
              'label', json_extract(j.value, '$.label'),
              'evidence', json(COALESCE(json_extract(j.value, '$.evidence'), '[]')),
              'inferred', CASE WHEN json_extract(j.value, '$.inferred') THEN json('true') ELSE json('false') END
            )
        END
      )
      FROM json_each(json_extract(g.state, '$.items')) AS j
      WHERE json_extract(j.value, '$.kind') = 'node'
    )),
    'edges', json((
      SELECT json_group_array(
        json_object(
          'id', json_extract(j.value, '$.id'),
          'from', json_extract(j.value, '$.from'),
          'to', json_extract(j.value, '$.to'),
          'label', COALESCE(json_extract(j.value, '$.label'), ''),
          'evidence', json(COALESCE(json_extract(j.value, '$.evidence'), '[]')),
          'inferred', CASE WHEN json_extract(j.value, '$.inferred') THEN json('true') ELSE json('false') END
        )
      )
      FROM json_each(json_extract(g.state, '$.items')) AS j
      WHERE json_extract(j.value, '$.kind') = 'edge'
    ))
  ),
  CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM note_relation_graphs AS g
WHERE EXISTS (
  SELECT 1
  FROM visualization_resources AS vr
  WHERE vr.id = g.id
);
--> statement-breakpoint
DROP TABLE note_relation_graphs;
