CREATE SCHEMA IF NOT EXISTS lyra_import;
CREATE TABLE IF NOT EXISTS lyra_import.imports (
  commit_sha text PRIMARY KEY CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  repository text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lyra_import.files (
  commit_sha text NOT NULL REFERENCES lyra_import.imports(commit_sha),
  path text NOT NULL,
  company text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('posts', 'comments')),
  variant text NOT NULL,
  git_blob_sha text NOT NULL,
  sha256 text NOT NULL,
  headers jsonb NOT NULL,
  row_count integer NOT NULL CHECK (row_count >= 0),
  original_csv text NOT NULL,
  PRIMARY KEY (commit_sha, path)
);
CREATE TABLE IF NOT EXISTS lyra_import.source_rows (
  commit_sha text NOT NULL,
  path text NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  data jsonb NOT NULL,
  PRIMARY KEY (commit_sha, path, row_number),
  FOREIGN KEY (commit_sha, path) REFERENCES lyra_import.files(commit_sha, path)
);
CREATE INDEX IF NOT EXISTS lyra_source_post_url
  ON lyra_import.source_rows ((data->>'post_url'));
-- Keep the original CSV fields as strings. Dates have no supplied timezone,
-- and blank numeric fields must not silently turn into zero.
CREATE OR REPLACE VIEW lyra_import.posts WITH (security_invoker = true) AS
SELECT r.commit_sha, f.company, r.data->>'post_url' AS post_url,
       r.data->>'post_text' AS post_text, r.data->>'posted_at' AS posted_at_raw,
       r.data->>'likes' AS likes_raw, r.data AS source_data,
       r.path AS source_file, r.row_number
FROM lyra_import.source_rows r
JOIN lyra_import.files f USING (commit_sha,path)
WHERE f.kind='posts';
-- Collapse identical enriched rows across CSV versions while retaining every
-- source location. Different enrichments of one comment remain distinct.
CREATE OR REPLACE VIEW lyra_import.comments WITH (security_invoker = true) AS
SELECT r.commit_sha, p.company, r.data->>'post_url' AS post_url,
       r.data->>'comment_text' AS comment_text,
       r.data->>'author_name' AS author_name, r.data AS source_data,
       jsonb_agg(jsonb_build_object('file',r.path,'row',r.row_number,
                                   'sourceCompany',f.company)
                 ORDER BY r.path,r.row_number) AS sources
FROM lyra_import.source_rows r
JOIN lyra_import.files f USING (commit_sha,path)
JOIN lyra_import.posts p ON p.commit_sha=r.commit_sha
                       AND p.post_url=r.data->>'post_url'
WHERE f.kind='comments'
GROUP BY r.commit_sha, p.company, r.data;

-- Server-side access only; the application retains its Clerk workspace guards.
ALTER TABLE lyra_import.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE lyra_import.files ENABLE ROW LEVEL SECURITY;
ALTER TABLE lyra_import.source_rows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON SCHEMA lyra_import FROM PUBLIC;
DO $private$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=api_role) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA lyra_import FROM %I',api_role);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA lyra_import FROM %I',api_role);
    END IF;
  END LOOP;
END $private$;

DO $backend$
DECLARE item text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='slowlane_owner') THEN
    GRANT USAGE ON SCHEMA lyra_import TO slowlane_owner;
    GRANT SELECT ON ALL TABLES IN SCHEMA lyra_import TO slowlane_owner;
    FOREACH item IN ARRAY ARRAY['imports','files','source_rows'] LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='lyra_import' AND tablename=item AND policyname='lyra_backend_read') THEN
        EXECUTE format('CREATE POLICY lyra_backend_read ON lyra_import.%I FOR SELECT TO slowlane_owner USING (true)',item);
      END IF;
    END LOOP;
  END IF;
END $backend$;
