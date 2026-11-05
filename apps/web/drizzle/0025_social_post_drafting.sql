CREATE TABLE social_post_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id), source_post_id uuid NOT NULL, source_revision_id uuid NOT NULL,
  source_analysis_id uuid, source_analysis_version integer, dataset_workspace_id uuid NOT NULL, binding_version integer NOT NULL CHECK(binding_version > 0),
  brand_version integer NOT NULL CHECK(brand_version >= 0), mode varchar(32) NOT NULL CHECK(mode='reference_adaptation'),
  state varchar(24) NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','accepted')), reference jsonb NOT NULL, context jsonb NOT NULL,
  brief jsonb NOT NULL, voice text NOT NULL, structure jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,id)
);
--> statement-breakpoint
CREATE INDEX social_post_drafts_workspace_created_idx ON social_post_drafts(workspace_id,created_at DESC,id);
--> statement-breakpoint
CREATE TABLE social_post_draft_slots (
  draft_id uuid NOT NULL REFERENCES social_post_drafts(id) ON DELETE CASCADE, slot integer NOT NULL CHECK(slot BETWEEN 1 AND 3),
  text text NOT NULL DEFAULT '', revision integer NOT NULL DEFAULT 1 CHECK(revision > 0), validation jsonb,
  accepted_at timestamptz, PRIMARY KEY(draft_id,slot)
);
--> statement-breakpoint
CREATE TABLE social_post_draft_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), draft_id uuid NOT NULL REFERENCES social_post_drafts(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE, created_by uuid NOT NULL REFERENCES users(id), operation varchar(16) NOT NULL CHECK(operation IN ('generate','refine')),
  slot integer CHECK(slot BETWEEN 1 AND 3), instructions text, state varchar(16) NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','succeeded','failed','unknown')),
  attempt integer NOT NULL DEFAULT 0, lease_token uuid, lease_expires_at timestamptz, error text, result jsonb, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX social_post_draft_jobs_pending_idx ON social_post_draft_jobs(state,created_at) WHERE state='pending';
--> statement-breakpoint
CREATE UNIQUE INDEX social_post_draft_jobs_one_active_per_draft_uq ON social_post_draft_jobs(draft_id) WHERE state IN ('pending','running');
--> statement-breakpoint
CREATE TABLE social_post_draft_allowance (workspace_id uuid PRIMARY KEY REFERENCES identity_workspaces(id) ON DELETE CASCADE, used integer NOT NULL DEFAULT 0 CHECK(used>=0), call_limit integer NOT NULL DEFAULT 0 CHECK(call_limit>=0));
--> statement-breakpoint
CREATE TABLE social_post_draft_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), draft_id uuid NOT NULL REFERENCES social_post_drafts(id) ON DELETE CASCADE,
  slot integer NOT NULL CHECK(slot BETWEEN 1 AND 3), revision integer NOT NULL, text text NOT NULL, actor_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(draft_id,slot,revision)
);
--> statement-breakpoint
CREATE TABLE social_post_draft_commands (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE, actor_id uuid NOT NULL REFERENCES users(id), command_key uuid NOT NULL, body_hash varchar(64) NOT NULL,
  response_status integer, response jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,actor_id,command_key), CHECK(body_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE INDEX social_post_draft_commands_created_idx ON social_post_draft_commands(created_at);
--> statement-breakpoint

-- Erase derived reference copies while preserving the company's original draft text.
CREATE FUNCTION social_post_erase_reference() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE social_post_draft_slots SET validation=NULL, accepted_at=NULL
    WHERE draft_id IN (SELECT id FROM social_post_drafts WHERE source_revision_id=OLD.id);
  UPDATE social_post_draft_jobs SET state='failed', error='Reference content was erased', result=NULL,
    lease_token=NULL, lease_expires_at=NULL, updated_at=clock_timestamp()
    WHERE draft_id IN (SELECT id FROM social_post_drafts WHERE source_revision_id=OLD.id) AND state IN ('pending','running');
  UPDATE social_post_drafts SET reference=(reference - 'body' - 'sections') || '{"body":"","sections":[],"revoked":true}'::jsonb,
    structure='[]'::jsonb, state='draft', updated_at=clock_timestamp()
    WHERE source_revision_id=OLD.id;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER social_post_reference_erasure AFTER DELETE ON dataset_revisions
  FOR EACH ROW EXECUTE FUNCTION social_post_erase_reference();
