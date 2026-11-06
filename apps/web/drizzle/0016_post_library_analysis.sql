CREATE UNIQUE INDEX dataset_revisions_post_identity_uq ON dataset_revisions(workspace_id,post_id,id);
--> statement-breakpoint
CREATE TABLE dataset_post_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, post_id uuid NOT NULL, revision_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0), payload jsonb NOT NULL, origin text NOT NULL CHECK (origin IN ('model','human')),
  actor_id text, model text, prompt_version text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,id),
  UNIQUE(workspace_id,post_id,revision_id,version),
  FOREIGN KEY(workspace_id,post_id) REFERENCES dataset_posts(workspace_id,id),
  FOREIGN KEY(workspace_id,post_id,revision_id) REFERENCES dataset_revisions(workspace_id,post_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX dataset_post_analyses_current_idx ON dataset_post_analyses(workspace_id,post_id,revision_id,version DESC);
--> statement-breakpoint
CREATE TABLE dataset_analysis_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, post_id uuid NOT NULL, revision_id uuid NOT NULL,
  requester_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','succeeded','failed','uncertain','cancelled')),
  attempt integer NOT NULL DEFAULT 0, lease_token uuid, lease_expires_at timestamptz, error jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(workspace_id,post_id,revision_id),
  FOREIGN KEY(workspace_id,post_id) REFERENCES dataset_posts(workspace_id,id), FOREIGN KEY(workspace_id,post_id,revision_id) REFERENCES dataset_revisions(workspace_id,post_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX dataset_analysis_jobs_claim_idx ON dataset_analysis_jobs(status,created_at,id);
--> statement-breakpoint
CREATE TABLE dataset_analysis_allowance (workspace_id uuid PRIMARY KEY REFERENCES dataset_workspaces(id), used integer NOT NULL DEFAULT 0 CHECK(used>=0), limit_calls integer NOT NULL DEFAULT 0 CHECK(limit_calls>=0));
--> statement-breakpoint
CREATE TABLE dataset_analysis_embeddings (
  workspace_id uuid NOT NULL, analysis_id uuid NOT NULL, model text NOT NULL, content_hash text NOT NULL, vector vector NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,analysis_id,model,content_hash),
  FOREIGN KEY(workspace_id,analysis_id) REFERENCES dataset_post_analyses(workspace_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE dataset_analysis_index_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, analysis_id uuid NOT NULL, model text NOT NULL, content_hash text NOT NULL, requester_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','succeeded','failed','uncertain','cancelled')),
  attempt integer NOT NULL DEFAULT 0, lease_token uuid, lease_expires_at timestamptz, error jsonb, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,analysis_id,model,content_hash), FOREIGN KEY(workspace_id,analysis_id) REFERENCES dataset_post_analyses(workspace_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX dataset_analysis_index_jobs_claim_idx ON dataset_analysis_index_jobs(status,created_at,id);
