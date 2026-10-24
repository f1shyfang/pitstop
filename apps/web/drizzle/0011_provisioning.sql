CREATE TYPE provisioning_platform AS ENUM ('tiktok', 'instagram');
CREATE TYPE provisioning_fulfillment_state AS ENUM ('pending', 'submitted', 'accepted', 'fulfilled', 'cancelled', 'rejected', 'expired');
CREATE TYPE provisioning_payment_state AS ENUM ('pending', 'confirmed', 'failed', 'refund_pending', 'refunded');
CREATE TYPE provisioning_recovery_state AS ENUM ('clear', 'confirmation_pending', 'reconciliation_required');

CREATE TABLE provisioning_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id varchar(64) NOT NULL,
  external_offer_id varchar(160) NOT NULL,
  platform provisioning_platform NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  price_minor integer NOT NULL CHECK (price_minor >= 0),
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  available_count integer NOT NULL DEFAULT 0 CHECK (available_count >= 0),
  verified_at timestamptz NOT NULL,
  valid_until timestamptz NOT NULL CHECK (valid_until > verified_at),
  active boolean NOT NULL DEFAULT true,
  source_evidence_ref varchar(256) NOT NULL,
  availability_mode varchar(16) NOT NULL CHECK (availability_mode IN ('local', 'indicative')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_offers_supplier_external_uq UNIQUE (supplier_id, external_offer_id)
);
CREATE INDEX provisioning_offers_catalog_idx ON provisioning_offers (platform, active, valid_until);

CREATE TABLE provisioning_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  creator_actor_id varchar(128) NOT NULL,
  offer_id uuid NOT NULL REFERENCES provisioning_offers(id) ON DELETE RESTRICT,
  offer_version integer NOT NULL CHECK (offer_version > 0),
  quote_price_minor integer NOT NULL CHECK (quote_price_minor >= 0),
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  quote_snapshot jsonb NOT NULL,
  billing_authorization_ref varchar(256),
  fulfillment_state provisioning_fulfillment_state NOT NULL DEFAULT 'pending',
  payment_state provisioning_payment_state NOT NULL DEFAULT 'pending',
  recovery_state provisioning_recovery_state NOT NULL DEFAULT 'clear',
  cancel_requested_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_orders_workspace_id_uq UNIQUE (workspace_id, id)
);
CREATE INDEX provisioning_orders_workspace_created_idx ON provisioning_orders (workspace_id, created_at DESC);

CREATE TABLE provisioning_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id varchar(64) NOT NULL,
  external_unit_id varchar(160) NOT NULL,
  offer_id uuid NOT NULL REFERENCES provisioning_offers(id) ON DELETE RESTRICT,
  platform provisioning_platform NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'available' CHECK (state IN ('available', 'reserved', 'delivered', 'quarantined', 'retired')),
  source_evidence_ref varchar(256) NOT NULL,
  secret_ref varchar(256),
  origin_workspace_id uuid,
  origin_order_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_units_supplier_external_uq UNIQUE (supplier_id, external_unit_id),
  CONSTRAINT provisioning_units_origin_identity_uq UNIQUE (id, origin_workspace_id, origin_order_id),
  CONSTRAINT provisioning_units_origin_order_fk FOREIGN KEY (origin_order_id, origin_workspace_id)
    REFERENCES provisioning_orders(id, workspace_id) ON DELETE RESTRICT
);
CREATE INDEX provisioning_units_available_idx ON provisioning_units (platform, state);

CREATE TABLE provisioning_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  order_id uuid NOT NULL,
  unit_id uuid NOT NULL REFERENCES provisioning_units(id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL,
  released_at timestamptz,
  release_evidence_ref varchar(256),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_reservations_order_workspace_fk FOREIGN KEY (order_id, workspace_id)
    REFERENCES provisioning_orders(id, workspace_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX provisioning_reservations_active_unit_uq ON provisioning_reservations (unit_id) WHERE released_at IS NULL;
CREATE UNIQUE INDEX provisioning_reservations_active_order_uq ON provisioning_reservations (order_id) WHERE released_at IS NULL;
CREATE INDEX provisioning_reservations_expiry_idx ON provisioning_reservations (expires_at) WHERE released_at IS NULL;

CREATE TABLE provisioning_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  order_id uuid NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('checkout', 'submit', 'cancel', 'refund', 'lookup', 'handoff')),
  operation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  provider_namespace varchar(64) NOT NULL,
  external_reference varchar(256),
  request_hash varchar(128) NOT NULL,
  dispatch_status varchar(16) NOT NULL DEFAULT 'queued' CHECK (dispatch_status IN ('queued', 'dispatching', 'unknown', 'confirmed', 'failed')),
  lease_owner varchar(128),
  lease_until timestamptz,
  fence_version integer NOT NULL DEFAULT 1 CHECK (fence_version > 0),
  evidence_ref varchar(256),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_operations_order_workspace_fk FOREIGN KEY (order_id, workspace_id)
    REFERENCES provisioning_orders(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT provisioning_operations_semantic_uq UNIQUE (order_id, kind, generation),
  CONSTRAINT provisioning_operations_operation_id_uq UNIQUE (operation_id)
);
CREATE INDEX provisioning_operations_recovery_idx ON provisioning_operations (dispatch_status, next_attempt_at);

CREATE TABLE provisioning_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_namespace varchar(64) NOT NULL,
  event_id varchar(256) NOT NULL,
  payload_digest varchar(128) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  sanitized_payload jsonb NOT NULL,
  evidence_ref varchar(256),
  authentication_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  operation_id uuid,
  source_version varchar(128),
  processing_status varchar(24) NOT NULL DEFAULT 'pending'
    CHECK (processing_status IN ('pending', 'processing', 'processed', 'awaiting_prerequisite', 'quarantined')),
  processing_reason varchar(256),
  CONSTRAINT provisioning_events_provider_event_uq UNIQUE (provider_namespace, event_id)
);
CREATE INDEX provisioning_events_replay_idx ON provisioning_events (processing_status, received_at);

CREATE TABLE provisioning_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  order_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  activated_by_actor_id varchar(128) NOT NULL,
  activated_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  released_by_actor_id varchar(128),
  release_reason varchar(256),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CONSTRAINT provisioning_assignments_order_workspace_fk FOREIGN KEY (order_id, workspace_id)
    REFERENCES provisioning_orders(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT provisioning_assignments_unit_origin_fk FOREIGN KEY (unit_id, workspace_id, order_id)
    REFERENCES provisioning_units(id, origin_workspace_id, origin_order_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX provisioning_assignments_active_unit_uq ON provisioning_assignments (unit_id) WHERE released_at IS NULL;
CREATE UNIQUE INDEX provisioning_assignments_active_order_uq ON provisioning_assignments (order_id) WHERE released_at IS NULL;

CREATE TABLE provisioning_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id varchar(128) NOT NULL,
  action varchar(32) NOT NULL,
  client_key varchar(128) NOT NULL,
  input_hash varchar(128) NOT NULL,
  resource_id uuid,
  result jsonb,
  status varchar(16) NOT NULL DEFAULT 'started' CHECK (status IN ('started', 'completed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_requests_dedupe_uq UNIQUE (workspace_id, actor_id, action, client_key)
);
CREATE INDEX provisioning_requests_resource_idx ON provisioning_requests (workspace_id, resource_id);

CREATE TABLE provisioning_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  order_id uuid NOT NULL,
  actor_id varchar(128),
  action varchar(64) NOT NULL,
  old_state jsonb,
  new_state jsonb,
  evidence_ref varchar(256),
  reason varchar(256),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_audit_order_workspace_fk FOREIGN KEY (order_id, workspace_id)
    REFERENCES provisioning_orders(id, workspace_id) ON DELETE RESTRICT
);
CREATE INDEX provisioning_audit_order_created_idx ON provisioning_audit (workspace_id, order_id, created_at);

CREATE TABLE provisioning_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  order_id uuid,
  topic varchar(96) NOT NULL,
  idempotency_key varchar(192) NOT NULL,
  payload jsonb NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'delivered', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_owner varchar(128),
  lease_until timestamptz,
  next_attempt_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_outbox_event_id_uq UNIQUE (event_id),
  CONSTRAINT provisioning_outbox_idempotency_uq UNIQUE (idempotency_key)
);
CREATE INDEX provisioning_outbox_pending_idx ON provisioning_outbox (status, next_attempt_at, created_at);
