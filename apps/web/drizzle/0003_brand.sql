-- Reserved Brand migration 0003. The coordinator must serialize the shared
-- Drizzle journal before integration. Identity owns identity_workspaces(id).
CREATE TABLE brand_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL UNIQUE,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  website jsonb,
  fields jsonb NOT NULL DEFAULT '{}'::jsonb,
  selling_mode varchar(16) NOT NULL DEFAULT 'products' CHECK (selling_mode IN ('products', 'service')),
  service_description jsonb,
  pronunciation jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_profiles_workspace_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT brand_profiles_identity_workspace_fk FOREIGN KEY (workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE
);

CREATE TABLE brand_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  kind varchar(8) NOT NULL CHECK (kind IN ('do', 'dont')),
  text varchar(500) NOT NULL,
  normalized_text varchar(500) NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_rules_profile_fk FOREIGN KEY (workspace_id, profile_id) REFERENCES brand_profiles(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT brand_rules_profile_kind_normalized_uq UNIQUE (profile_id, kind, normalized_text),
  CONSTRAINT brand_rules_profile_kind_ordinal_uq UNIQUE (profile_id, kind, ordinal)
);
CREATE INDEX brand_rules_workspace_profile_idx ON brand_rules(workspace_id, profile_id);

CREATE TABLE brand_promotions (
  workspace_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  text varchar(2000) NOT NULL,
  last_day date,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_promotions_profile_fk FOREIGN KEY (workspace_id, profile_id) REFERENCES brand_profiles(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT brand_promotions_profile_uq UNIQUE (profile_id)
);
CREATE INDEX brand_promotions_workspace_profile_idx ON brand_promotions(workspace_id, profile_id);

CREATE TABLE brand_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  name varchar(200) NOT NULL,
  description varchar(4000) NOT NULL DEFAULT '',
  price_display varchar(200) NOT NULL DEFAULT '',
  archived_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_products_profile_fk FOREIGN KEY (workspace_id, profile_id) REFERENCES brand_profiles(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT brand_products_workspace_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT brand_products_workspace_profile_id_uq UNIQUE (workspace_id, profile_id, id)
);
CREATE INDEX brand_products_workspace_profile_active_idx ON brand_products(workspace_id, profile_id, archived_at);

CREATE TABLE brand_command_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  operation varchar(80) NOT NULL,
  payload_hash varchar(64) NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_command_receipts_scope_key_uq UNIQUE (workspace_id, actor_id, idempotency_key),
  CONSTRAINT brand_command_receipts_identity_workspace_fk FOREIGN KEY (workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE
);
CREATE INDEX brand_command_receipts_created_idx ON brand_command_receipts(created_at);

CREATE TABLE brand_refresh_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  initiated_by uuid NOT NULL,
  website_snapshot varchar(2048) NOT NULL,
  base_knowledge_revision integer NOT NULL CHECK (base_knowledge_revision >= 0),
  job_revision integer NOT NULL DEFAULT 1 CHECK (job_revision > 0),
  status varchar(16) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'dismissed', 'applied')),
  suggestions jsonb NOT NULL DEFAULT '[]'::jsonb,
  adapter_version varchar(100),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 2),
  lease_expires_at timestamptz,
  claim_token uuid,
  error_code varchar(80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_refresh_jobs_profile_fk FOREIGN KEY (workspace_id, profile_id) REFERENCES brand_profiles(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX brand_refresh_jobs_workspace_profile_idx ON brand_refresh_jobs(workspace_id, profile_id, created_at);

CREATE TABLE brand_media_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  asset_version varchar(160) NOT NULL,
  usage varchar(32) NOT NULL CHECK (usage IN ('logo','product_image','general_photo','general_footage','past_ad','demo','pronunciation')),
  product_id uuid,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_media_links_profile_fk FOREIGN KEY (workspace_id, profile_id) REFERENCES brand_profiles(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT brand_media_links_product_fk FOREIGN KEY (workspace_id, profile_id, product_id) REFERENCES brand_products(workspace_id, profile_id, id) ON DELETE CASCADE,
  CONSTRAINT brand_media_links_collection_valid CHECK ((usage = 'product_image' AND product_id IS NOT NULL) OR (usage <> 'product_image' AND product_id IS NULL))
);
CREATE INDEX brand_media_links_workspace_profile_idx ON brand_media_links(workspace_id, profile_id);
CREATE INDEX brand_media_links_product_idx ON brand_media_links(workspace_id, profile_id, product_id, ordinal);
CREATE UNIQUE INDEX brand_media_links_collection_asset_no_product_uq ON brand_media_links(workspace_id, profile_id, usage, asset_id) WHERE product_id IS NULL;
CREATE UNIQUE INDEX brand_media_links_collection_asset_product_uq ON brand_media_links(workspace_id, profile_id, product_id, asset_id) WHERE product_id IS NOT NULL;
CREATE UNIQUE INDEX brand_media_links_collection_order_no_product_uq ON brand_media_links(workspace_id, profile_id, usage, ordinal) WHERE product_id IS NULL;
CREATE UNIQUE INDEX brand_media_links_collection_order_product_uq ON brand_media_links(workspace_id, profile_id, product_id, ordinal) WHERE product_id IS NOT NULL;
CREATE UNIQUE INDEX brand_media_links_pronunciation_one_uq ON brand_media_links(workspace_id, profile_id) WHERE usage = 'pronunciation';
