-- Slowlane billing migration. No catalog prices, balances, or provider state are seeded.
CREATE TABLE billing_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_actor_id text NOT NULL,
  state varchar(24) NOT NULL DEFAULT 'active', financial_hold boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_workspace_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  workspace_id text NOT NULL, ownership_version text NOT NULL, state varchar(24) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX billing_workspace_active_unique ON billing_workspace_links(workspace_id) WHERE state='active';
CREATE UNIQUE INDEX billing_link_scope_unique ON billing_workspace_links(account_id,workspace_id,id);
CREATE TABLE billing_catalog_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), version varchar(80) NOT NULL UNIQUE,
  snapshot jsonb NOT NULL, source_hash varchar(128) NOT NULL, approved_by text, approved_at timestamptz,
  enabled_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  provider varchar(32) NOT NULL, provider_customer_id text, provider_subscription_id text,
  status varchar(32) NOT NULL, catalog_version varchar(80) NOT NULL, plan_key varchar(80) NOT NULL DEFAULT '', paid_period_start timestamptz,
  paid_period_end timestamptz, cancel_at_end boolean NOT NULL DEFAULT false, provider_revision text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX billing_subscription_provider_id_unique ON billing_subscriptions(provider,provider_subscription_id) WHERE provider_subscription_id IS NOT NULL;
CREATE UNIQUE INDEX billing_subscription_one_live_account ON billing_subscriptions(account_id) WHERE status IN ('pending','active','past_due','cancel_at_end','unknown');
CREATE TABLE billing_subscription_grant_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES billing_subscriptions(id),
  account_id uuid NOT NULL REFERENCES billing_accounts(id),
  provider_invoice_id text NOT NULL,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  grant_start timestamptz NOT NULL,
  units bigint NOT NULL CHECK(units>0),
  expires_at timestamptz,
  source_hash varchar(128) NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','issued')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(subscription_id,grant_start),
  CHECK(period_start<period_end AND grant_start>=period_start AND grant_start<period_end)
);
CREATE INDEX billing_subscription_grants_due_idx ON billing_subscription_grant_schedules(grant_start) WHERE state='pending';
CREATE TABLE billing_provider_reconciliation_leases (
  provider varchar(24) NOT NULL,
  resource_id text NOT NULL,
  lease_token uuid NOT NULL,
  lease_until timestamptz NOT NULL,
  PRIMARY KEY(provider,resource_id)
);
CREATE TABLE billing_checkout_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  workspace_id text NOT NULL, actor_id text NOT NULL, target_key varchar(80) NOT NULL, catalog_version varchar(80) NOT NULL,
  idempotency_key varchar(128) NOT NULL, state varchar(24) NOT NULL, provider_session_id text, checkout_url text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id,idempotency_key)
);
CREATE UNIQUE INDEX billing_checkout_unresolved_account_unique ON billing_checkout_intents(account_id) WHERE state IN ('pending','creating','open','unknown');
CREATE TABLE billing_credit_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  origin_kind varchar(32) NOT NULL, origin_key text NOT NULL, grant_period text NOT NULL,
  units bigint NOT NULL, available bigint NOT NULL, reserved bigint NOT NULL DEFAULT 0,
  captured bigint NOT NULL DEFAULT 0, expired bigint NOT NULL DEFAULT 0, revoked bigint NOT NULL DEFAULT 0,
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_lot_nonnegative_check CHECK (units>=0 AND available>=0 AND reserved>=0 AND captured>=0 AND expired>=0 AND revoked>=0),
  CONSTRAINT billing_lot_conservation_check CHECK (available+reserved+captured+expired+revoked=units),
  UNIQUE(account_id,origin_kind,origin_key,grant_period), UNIQUE(account_id,id)
);
CREATE TABLE billing_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id), workspace_id text NOT NULL, link_id uuid NOT NULL, actor_id text NOT NULL,
  action varchar(64) NOT NULL, input_hash varchar(128) NOT NULL, catalog_version varchar(80) NOT NULL,
  units bigint NOT NULL, expires_at timestamptz NOT NULL, accepted_operation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_quote_funding_link_fk FOREIGN KEY(account_id,workspace_id,link_id)
    REFERENCES billing_workspace_links(account_id,workspace_id,id)
);
CREATE TABLE billing_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  workspace_id text NOT NULL, actor_id text NOT NULL, action varchar(64) NOT NULL,
  idempotency_key varchar(128) NOT NULL, payload_hash varchar(128) NOT NULL, state varchar(32) NOT NULL,
  quote_id uuid REFERENCES billing_quotes(id), units bigint NOT NULL DEFAULT 0, evidence_version integer NOT NULL DEFAULT 0,
  reconciliation_reason text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id,action,idempotency_key), UNIQUE(account_id,workspace_id,id)
);
ALTER TABLE billing_quotes ADD CONSTRAINT billing_quotes_operation_fk FOREIGN KEY(accepted_operation_id) REFERENCES billing_operations(id);
CREATE TABLE billing_allocations (
  operation_id uuid NOT NULL REFERENCES billing_operations(id), lot_id uuid NOT NULL REFERENCES billing_credit_lots(id),
  account_id uuid NOT NULL REFERENCES billing_accounts(id), workspace_id text NOT NULL,
  units bigint NOT NULL CHECK(units>0), state varchar(24) NOT NULL, PRIMARY KEY(operation_id,lot_id),
  CONSTRAINT billing_allocation_scoped_operation_fk FOREIGN KEY(account_id,workspace_id,operation_id) REFERENCES billing_operations(account_id,workspace_id,id),
  CONSTRAINT billing_allocation_account_lot_fk FOREIGN KEY(account_id,lot_id) REFERENCES billing_credit_lots(account_id,id)
);
CREATE INDEX billing_alloc_account_idx ON billing_allocations(account_id);
CREATE TABLE billing_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  workspace_id text, operation_id uuid REFERENCES billing_operations(id), lot_id uuid REFERENCES billing_credit_lots(id),
  event_kind varchar(40) NOT NULL, source_key text NOT NULL, units bigint NOT NULL, metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(account_id,event_kind,source_key),
  CONSTRAINT billing_ledger_scoped_operation_fk FOREIGN KEY(account_id,workspace_id,operation_id) REFERENCES billing_operations(account_id,workspace_id,id),
  CONSTRAINT billing_ledger_account_lot_fk FOREIGN KEY(account_id,lot_id) REFERENCES billing_credit_lots(account_id,id),
  CONSTRAINT billing_ledger_operation_workspace_check CHECK(operation_id IS NULL OR workspace_id IS NOT NULL)
);
CREATE TABLE billing_usage_buckets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), scope_kind varchar(24) NOT NULL, scope_id text NOT NULL,
  meter varchar(48) NOT NULL, period_start timestamptz NOT NULL, period_end timestamptz NOT NULL,
  cap bigint NOT NULL CHECK(cap>=0), used bigint NOT NULL DEFAULT 0 CHECK(used>=0), reserved bigint NOT NULL DEFAULT 0 CHECK(reserved>=0),
  UNIQUE(scope_kind,scope_id,meter,period_start)
);
CREATE TABLE billing_occupancy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id text NOT NULL, account_id uuid REFERENCES billing_accounts(id),
  meter varchar(48) NOT NULL, used bigint NOT NULL DEFAULT 0 CHECK(used>=0), reserved bigint NOT NULL DEFAULT 0 CHECK(reserved>=0),
  version integer NOT NULL DEFAULT 1, UNIQUE(workspace_id,meter)
);
CREATE TABLE billing_resource_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), domain varchar(32) NOT NULL, resource_id text NOT NULL,
  workspace_id text NOT NULL, account_id uuid REFERENCES billing_accounts(id), funding_link_id uuid REFERENCES billing_workspace_links(id),
  meter varchar(48) NOT NULL, state varchar(24) NOT NULL, units bigint NOT NULL CHECK(units>=0),
  version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(domain,resource_id,meter),
  CONSTRAINT billing_resource_funding_link_fk FOREIGN KEY(account_id,workspace_id,funding_link_id) REFERENCES billing_workspace_links(account_id,workspace_id,id)
);
CREATE TABLE billing_provider_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider varchar(32) NOT NULL, provider_event_id text NOT NULL,
  payload_hash varchar(128) NOT NULL, event_type text NOT NULL, payload jsonb NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz, attempts integer NOT NULL DEFAULT 0, UNIQUE(provider,provider_event_id)
);
CREATE TABLE billing_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id text NOT NULL,
  account_id uuid NOT NULL REFERENCES billing_accounts(id), actor_id text NOT NULL,
  category varchar(32) NOT NULL CHECK(category IN ('too_expensive','not_ready','missing_feature','other')),
  message text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_feedback_scope_idx ON billing_feedback(workspace_id,created_at DESC);
-- Reservation records reference the existing billing_occupancy storage_bytes meter.
CREATE TABLE billing_media_quota_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id text NOT NULL,
  upload_id text NOT NULL,
  reservation_key varchar(128) NOT NULL,
  account_id uuid NOT NULL REFERENCES billing_accounts(id),
  requested_bytes bigint NOT NULL CHECK (requested_bytes > 0 AND requested_bytes <= 9000000000000000),
  actual_bytes bigint CHECK (actual_bytes IS NULL OR (actual_bytes >= 0 AND actual_bytes <= 9000000000000000)),
  state varchar(16) NOT NULL CHECK (state IN ('held', 'committed', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, reservation_key),
  UNIQUE (workspace_id, upload_id),
  UNIQUE (workspace_id, id),
  CHECK ((state = 'committed' AND actual_bytes IS NOT NULL) OR (state <> 'committed' AND actual_bytes IS NULL))
);
CREATE INDEX billing_media_quota_reservations_actor_idx
  ON billing_media_quota_reservations(workspace_id, actor_id, created_at);
CREATE TABLE billing_media_quota_deletions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  evidence_id text NOT NULL,
  deleted_bytes bigint NOT NULL CHECK (deleted_bytes >= 0 AND deleted_bytes <= 9000000000000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, reservation_id),
  UNIQUE (workspace_id, evidence_id),
  FOREIGN KEY (workspace_id, reservation_id)
    REFERENCES billing_media_quota_reservations(workspace_id, id)
);
CREATE TABLE billing_provider_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid REFERENCES billing_accounts(id), kind varchar(48) NOT NULL,
  effect_key text NOT NULL UNIQUE, payload jsonb NOT NULL, state varchar(24) NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0, lease_token uuid, lease_until timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_outbox_claim_idx ON billing_provider_outbox(available_at,created_at) WHERE state IN ('pending','retry');
CREATE TABLE billing_purchase_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), operation_id uuid NOT NULL UNIQUE,
  workspace_id text NOT NULL, initiator_user_id uuid NOT NULL, order_id uuid NOT NULL UNIQUE, amount_minor bigint NOT NULL CHECK(amount_minor>0),
  currency varchar(3) NOT NULL, state varchar(32) NOT NULL DEFAULT 'pending', paid_minor bigint NOT NULL DEFAULT 0 CHECK(paid_minor>=0),
  authorized_minor bigint NOT NULL DEFAULT 0 CHECK(authorized_minor>=0), authorization_expires_at timestamptz,
  refunded_minor bigint NOT NULL DEFAULT 0 CHECK(refunded_minor>=0), pending_refund_minor bigint NOT NULL DEFAULT 0 CHECK(pending_refund_minor>=0),
  evidence_version integer NOT NULL DEFAULT 1, provider varchar(32), provider_payment_id text,
  checkout_url text, checkout_session_id text,
  checkout_intent_key text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(pending_refund_minor<=greatest(paid_minor-refunded_minor,0))
);
CREATE INDEX billing_purchase_workspace_idx ON billing_purchase_payments(workspace_id);
CREATE TABLE billing_purchase_effects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), operation_id uuid NOT NULL REFERENCES billing_purchase_payments(operation_id),
  request_id text NOT NULL, initiator_user_id uuid NOT NULL, kind varchar(24) NOT NULL, amount_minor bigint NOT NULL DEFAULT 0,
  expected_version integer, supplier_evidence_id text, supplier_evidence_revision integer, supplier_evidence_hash varchar(64),
  state varchar(24) NOT NULL, provider_effect_id text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(operation_id,request_id)
);
CREATE UNIQUE INDEX billing_purchase_capture_once ON billing_purchase_effects(operation_id) WHERE kind='capture';
CREATE TABLE billing_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  origin_reversal_key text NOT NULL UNIQUE, credit_debt_units bigint NOT NULL DEFAULT 0,
  amount_minor bigint NOT NULL DEFAULT 0, currency varchar(3), resolution varchar(24) NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_referral_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_actor_id text NOT NULL,
  code_hash varchar(128) NOT NULL UNIQUE, state varchar(24) NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_referral_attributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code_id uuid NOT NULL REFERENCES billing_referral_codes(id),
  referrer_actor_id text NOT NULL, referred_customer_id text NOT NULL UNIQUE,
  attributed_at timestamptz NOT NULL, qualifies_until timestamptz NOT NULL,
  service_start timestamptz, service_end timestamptz, state varchar(24) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_referral_commissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), attribution_id uuid NOT NULL REFERENCES billing_referral_attributions(id),
  provider_invoice_id text NOT NULL, invoice_line_id text NOT NULL, currency varchar(3) NOT NULL,
  net_minor bigint NOT NULL, commission_minor bigint NOT NULL, reversed_minor bigint NOT NULL DEFAULT 0,
  rate_basis_points integer NOT NULL, source_hash varchar(128) NOT NULL, state varchar(24) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(attribution_id,provider_invoice_id,invoice_line_id),
  CHECK(net_minor>=0 AND commission_minor>=0 AND reversed_minor>=0 AND reversed_minor<=commission_minor AND rate_basis_points>=0)
);

-- Defense in depth: the financial event journal is append-only for application roles.
CREATE OR REPLACE FUNCTION billing_reject_ledger_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'billing ledger rows are immutable'; END $$;
CREATE TRIGGER billing_ledger_append_only BEFORE UPDATE OR DELETE ON billing_ledger
FOR EACH ROW EXECUTE FUNCTION billing_reject_ledger_mutation();
