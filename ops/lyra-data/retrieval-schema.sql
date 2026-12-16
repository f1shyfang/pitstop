-- Private, immutable staging retained with the original CSV archives.
CREATE TABLE IF NOT EXISTS lyra_import.file_chunks (
  commit_sha text NOT NULL,
  path text NOT NULL,
  chunk_number integer NOT NULL,
  content text NOT NULL,
  PRIMARY KEY(commit_sha,path,chunk_number),
  FOREIGN KEY(commit_sha,path) REFERENCES lyra_import.files(commit_sha,path)
);
CREATE TABLE IF NOT EXISTS lyra_import.corpus_rows (
  corpus_key text NOT NULL,
  post_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  record jsonb NOT NULL,
  PRIMARY KEY(corpus_key,post_id)
);
ALTER TABLE lyra_import.file_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE lyra_import.corpus_rows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON lyra_import.file_chunks,lyra_import.corpus_rows FROM PUBLIC,anon,authenticated;
GRANT SELECT ON lyra_import.corpus_rows TO slowlane_owner;
DO $policy$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='lyra_import' AND tablename='corpus_rows' AND policyname='lyra_backend_corpus_read') THEN
    CREATE POLICY lyra_backend_corpus_read ON lyra_import.corpus_rows FOR SELECT TO slowlane_owner
      USING(EXISTS(SELECT 1 FROM public.dataset_recordings s WHERE s.metadata->>'key'=corpus_rows.corpus_key
        AND s.metadata->>'sourceStorage'='database' AND s.deleted_at IS NULL
        AND s.upload_state='ready' AND s.permissions->>'internalReview'='allowed'));
  END IF;
END $policy$;
