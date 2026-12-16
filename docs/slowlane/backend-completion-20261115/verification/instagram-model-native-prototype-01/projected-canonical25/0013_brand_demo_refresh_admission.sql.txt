-- Brand Kit additive migration. Keep product demos distinct from the general
-- demo collection and serialize refresh admission to one active job/workspace.

-- The old collection check permitted only product images to have product_id.
-- Demos may be either general (NULL product_id) or attached to one product.
ALTER TABLE brand_media_links
  DROP CONSTRAINT brand_media_links_collection_valid;
--> statement-breakpoint
ALTER TABLE brand_media_links
  ADD CONSTRAINT brand_media_links_collection_valid
  CHECK (
    (usage = 'product_image' AND product_id IS NOT NULL)
    OR usage = 'demo'
    OR (usage NOT IN ('product_image', 'demo') AND product_id IS NULL)
  );
--> statement-breakpoint
DROP INDEX brand_media_links_product_idx;
--> statement-breakpoint
CREATE INDEX brand_media_links_product_idx
  ON brand_media_links(workspace_id, profile_id, product_id, usage, ordinal);
--> statement-breakpoint

-- Make product asset identity and order scoped by both product and usage so a
-- product photo and its demo occupy independent collections.
DROP INDEX brand_media_links_collection_asset_product_uq;
--> statement-breakpoint
CREATE UNIQUE INDEX brand_media_links_collection_asset_product_uq
  ON brand_media_links(workspace_id, profile_id, product_id, usage, asset_id)
  WHERE product_id IS NOT NULL;
--> statement-breakpoint
DROP INDEX brand_media_links_collection_order_product_uq;
--> statement-breakpoint
CREATE UNIQUE INDEX brand_media_links_collection_order_product_uq
  ON brand_media_links(workspace_id, profile_id, product_id, usage, ordinal)
  WHERE product_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX brand_media_links_product_demo_one_uq
  ON brand_media_links(workspace_id, profile_id, product_id)
  WHERE usage = 'demo' AND product_id IS NOT NULL;
--> statement-breakpoint

-- Retain the oldest queued/running job for each workspace. Terminalize and
-- fence any later active duplicates before creating the partial unique index.
-- Hold the lock through commit so claims/admissions cannot race the repair.
LOCK TABLE brand_refresh_jobs IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
WITH ranked_active_jobs AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY workspace_id
           ORDER BY created_at ASC, id ASC
         ) AS active_ordinal
  FROM brand_refresh_jobs
  WHERE status IN ('queued', 'running')
)
UPDATE brand_refresh_jobs AS jobs
SET status = 'failed',
    error_code = 'SUPERSEDED',
    job_revision = jobs.job_revision + 1,
    claim_token = CASE
      WHEN jobs.status = 'running' THEN gen_random_uuid()
      ELSE jobs.claim_token
    END,
    lease_expires_at = NULL,
    updated_at = now()
FROM ranked_active_jobs AS ranked
WHERE jobs.id = ranked.id
  AND ranked.active_ordinal > 1;
--> statement-breakpoint
CREATE INDEX brand_refresh_jobs_workspace_created_idx
  ON brand_refresh_jobs(workspace_id, created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX brand_refresh_jobs_one_active_workspace_uq
  ON brand_refresh_jobs(workspace_id)
  WHERE status IN ('queued', 'running');
--> statement-breakpoint

-- Planning keeps a captured Brand snapshot with each persisted consumer
-- preparation, request, and attempt. Legacy rows remain NULL in all fields.
ALTER TABLE planning_briefs
  ADD COLUMN brand_snapshot jsonb,
  ADD COLUMN brand_snapshot_hash varchar(64),
  ADD COLUMN brand_knowledge_revision integer;
--> statement-breakpoint
ALTER TABLE planning_briefs
  ADD CONSTRAINT planning_briefs_brand_snapshot_identity CHECK (
    (brand_snapshot IS NULL AND brand_snapshot_hash IS NULL AND brand_knowledge_revision IS NULL)
    OR (
      brand_snapshot IS NOT NULL
      AND brand_snapshot_hash IS NOT NULL
      AND brand_snapshot_hash ~ '^[0-9a-f]{64}$'
      AND brand_knowledge_revision IS NOT NULL
      AND brand_knowledge_revision >= 0
    )
  ),
  ADD CONSTRAINT planning_briefs_brand_snapshot_size CHECK (
    brand_snapshot IS NULL
    OR octet_length(planning_canonical_jsonb(brand_snapshot)) <= 2097152
  );
--> statement-breakpoint
ALTER TABLE planning_requests
  ADD COLUMN brand_snapshot jsonb,
  ADD COLUMN brand_snapshot_hash varchar(64),
  ADD COLUMN brand_knowledge_revision integer;
--> statement-breakpoint
ALTER TABLE planning_requests
  ADD CONSTRAINT planning_requests_brand_snapshot_identity CHECK (
    (brand_snapshot IS NULL AND brand_snapshot_hash IS NULL AND brand_knowledge_revision IS NULL)
    OR (
      brand_snapshot IS NOT NULL
      AND brand_snapshot_hash IS NOT NULL
      AND brand_snapshot_hash ~ '^[0-9a-f]{64}$'
      AND brand_knowledge_revision IS NOT NULL
      AND brand_knowledge_revision >= 0
    )
  ),
  ADD CONSTRAINT planning_requests_brand_snapshot_size CHECK (
    brand_snapshot IS NULL
    OR octet_length(planning_canonical_jsonb(brand_snapshot)) <= 2097152
  );
--> statement-breakpoint
ALTER TABLE planning_request_attempts
  ADD COLUMN brand_snapshot jsonb,
  ADD COLUMN brand_snapshot_hash varchar(64),
  ADD COLUMN brand_knowledge_revision integer;
--> statement-breakpoint
ALTER TABLE planning_request_attempts
  ADD CONSTRAINT planning_attempt_brand_snapshot_identity CHECK (
    (brand_snapshot IS NULL AND brand_snapshot_hash IS NULL AND brand_knowledge_revision IS NULL)
    OR (
      brand_snapshot IS NOT NULL
      AND brand_snapshot_hash IS NOT NULL
      AND brand_snapshot_hash ~ '^[0-9a-f]{64}$'
      AND brand_knowledge_revision IS NOT NULL
      AND brand_knowledge_revision >= 0
    )
  ),
  ADD CONSTRAINT planning_attempt_brand_snapshot_size CHECK (
    brand_snapshot IS NULL
    OR octet_length(planning_canonical_jsonb(brand_snapshot)) <= 2097152
  );
--> statement-breakpoint

-- Creative persists Brand capture before the external Billing quote call; a
-- quote's optional composite reference binds it to its exact preparation.
CREATE TABLE creative_brand_preparations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  idempotency_key varchar(200) NOT NULL,
  request_hash varchar(64) NOT NULL,
  operation varchar(40) NOT NULL,
  input_snapshot jsonb NOT NULL,
  input_hash varchar(64) NOT NULL,
  capability_version text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'prepared',
  expires_at timestamptz NOT NULL,
  error_code varchar(80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT creative_brand_preparations_workspace_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT creative_brand_preparations_idempotency_uq UNIQUE (workspace_id, actor_id, idempotency_key),
  CONSTRAINT creative_brand_preparations_status_check CHECK (status IN ('prepared','quoted','failed','expired')),
  CONSTRAINT creative_brand_preparations_error_check CHECK (error_code IS NULL OR error_code IN ('billing_quote_failed','preparation_expired','quote_expired')),
  CONSTRAINT creative_brand_preparations_request_hash_check CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT creative_brand_preparations_input_hash_check CHECK (input_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE creative_quotes
  ADD COLUMN brand_preparation_id uuid;
--> statement-breakpoint
ALTER TABLE creative_quotes
  ADD CONSTRAINT creative_quotes_brand_preparation_uq UNIQUE (workspace_id, brand_preparation_id),
  ADD CONSTRAINT creative_quotes_brand_preparation_fk
    FOREIGN KEY (workspace_id, brand_preparation_id)
    REFERENCES creative_brand_preparations(workspace_id, id);
