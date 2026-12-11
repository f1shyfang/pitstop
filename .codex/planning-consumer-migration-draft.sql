-- NONCANONICAL staging draft only. No Drizzle number or journal entry assigned.
-- Source contract: .codex/planning-billing-schema-shape-2026-11-05.md
-- This additive draft intentionally leaves every pre-existing attempt/outbox
-- at protocol/fence zero and does not infer or backfill Billing proof.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE planning_request_attempts
  ADD COLUMN IF NOT EXISTS protocol_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attempt_fence integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS billing_quote_id varchar(200),
  ADD COLUMN IF NOT EXISTS billing_action varchar(64),
  ADD COLUMN IF NOT EXISTS billing_catalog_version varchar(120),
  ADD COLUMN IF NOT EXISTS billing_units bigint,
  ADD COLUMN IF NOT EXISTS billing_input jsonb,
  ADD COLUMN IF NOT EXISTS billing_input_hash varchar(64),
  ADD COLUMN IF NOT EXISTS request_input_hash varchar(64),
  ADD COLUMN IF NOT EXISTS billing_idempotency_key varchar(200),
  ADD COLUMN IF NOT EXISTS dispatch_lease_token uuid,
  ADD COLUMN IF NOT EXISTS settlement_state varchar(24) NOT NULL DEFAULT 'not_reserved';

ALTER TABLE planning_request_attempts
  ADD CONSTRAINT planning_attempt_protocol_version_check CHECK (protocol_version IN (0,1)),
  ADD CONSTRAINT planning_attempt_fence_check CHECK (attempt_fence >= 0 AND (protocol_version=0 OR (attempt_fence>0 AND attempt_fence=ordinal))),
  ADD CONSTRAINT planning_attempt_settlement_check CHECK (settlement_state IN ('not_reserved','reserved','capture_pending','captured','release_pending','released','unknown')),
  ADD CONSTRAINT planning_attempt_billing_binding_check CHECK (
    (protocol_version=0 AND billing_quote_id IS NULL AND billing_action IS NULL AND billing_catalog_version IS NULL AND billing_units IS NULL AND billing_input IS NULL AND billing_input_hash IS NULL AND request_input_hash IS NULL AND billing_idempotency_key IS NULL)
    OR (protocol_version=1 AND (
      (billing_reservation_id IS NULL AND settlement_state='not_reserved' AND billing_quote_id IS NULL AND billing_action IS NULL AND billing_catalog_version IS NULL AND billing_units IS NULL AND billing_input IS NULL AND billing_input_hash IS NULL AND request_input_hash IS NULL AND billing_idempotency_key IS NULL)
      OR (billing_reservation_id IS NOT NULL AND settlement_state<>'not_reserved' AND billing_quote_id IS NOT NULL AND billing_action IS NOT NULL AND billing_action='planning.relay' AND billing_catalog_version IS NOT NULL AND billing_units IS NOT NULL AND billing_units BETWEEN 1 AND 9000000000000000 AND billing_input IS NOT NULL AND jsonb_typeof(billing_input)='object' AND octet_length(planning_canonical_jsonb(billing_input))<=32768 AND billing_input_hash IS NOT NULL AND billing_input_hash ~ '^[0-9a-f]{64}$' AND request_input_hash IS NOT NULL AND request_input_hash ~ '^[0-9a-f]{64}$' AND billing_idempotency_key IS NOT NULL)
    ))
  );
CREATE UNIQUE INDEX planning_attempt_fenced_identity_unique ON planning_request_attempts(id,workspace_id,request_id,attempt_fence);

CREATE TABLE planning_relay_receipts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  request_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  attempt_fence integer NOT NULL CHECK (attempt_fence > 0),
  receipt_sequence bigint NOT NULL CHECK (receipt_sequence > 0),
  kind varchar(32) NOT NULL CHECK (kind IN ('dispatch_intent','dispatch_exclusion','provider_observation','validated_delivery','terminal_no_delivery','unknown')),
  dispatch_lease_token uuid,
  client_operation_id varchar(200), provider_operation_id varchar(200),
  provider_id varchar(120), provider_version varchar(120), model_version varchar(120), model_id varchar(120), provider_status varchar(32),
  authenticated_identity_hash varchar(64), request_input_hash varchar(64), billing_input_hash varchar(64),
  validation_outcome varchar(32), output_reference varchar(200), output_hash varchar(64),
  causal_receipt_count integer NOT NULL CHECK (causal_receipt_count >= 0),
  causal_set_hash varchar(64) NOT NULL CHECK (causal_set_hash ~ '^[0-9a-f]{64}$'),
  previous_receipt_hash varchar(64), receipt_hash varchar(64) NOT NULL CHECK (receipt_hash ~ '^[0-9a-f]{64}$'),
  evidence_hash varchar(64) NOT NULL CHECK (evidence_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(id,workspace_id),
  UNIQUE(id,workspace_id,request_id,attempt_id,attempt_fence),
  UNIQUE(workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence),
  FOREIGN KEY(attempt_id,workspace_id,request_id,attempt_fence) REFERENCES planning_request_attempts(id,workspace_id,request_id,attempt_fence),
  FOREIGN KEY(request_id,workspace_id) REFERENCES planning_requests(id,workspace_id),
  CHECK (previous_receipt_hash IS NULL OR previous_receipt_hash ~ '^[0-9a-f]{64}$'),
  CHECK (authenticated_identity_hash IS NULL OR authenticated_identity_hash ~ '^[0-9a-f]{64}$'),
  CHECK (request_input_hash IS NULL OR request_input_hash ~ '^[0-9a-f]{64}$'),
  CHECK (billing_input_hash IS NULL OR billing_input_hash ~ '^[0-9a-f]{64}$'),
  CHECK (output_hash IS NULL OR output_hash ~ '^[0-9a-f]{64}$'),
  CHECK (kind <> 'dispatch_intent' OR (dispatch_lease_token IS NOT NULL AND request_input_hash IS NOT NULL AND client_operation_id IS NOT NULL)),
  CHECK (kind NOT IN ('provider_observation','validated_delivery','terminal_no_delivery') OR (provider_id IS NOT NULL AND provider_version IS NOT NULL AND model_version IS NOT NULL AND model_id IS NOT NULL AND provider_status IS NOT NULL AND authenticated_identity_hash IS NOT NULL)),
  CHECK (kind <> 'validated_delivery' OR (validation_outcome IS NOT NULL AND validation_outcome='accepted' AND provider_operation_id IS NOT NULL AND output_hash IS NOT NULL))
);
CREATE UNIQUE INDEX planning_relay_dispatch_decision_once_unique ON planning_relay_receipts(workspace_id,request_id,attempt_id,attempt_fence) WHERE kind IN ('dispatch_intent','dispatch_exclusion');

CREATE TABLE planning_relay_receipt_links (
  workspace_id uuid NOT NULL, request_id uuid NOT NULL, attempt_id uuid NOT NULL, attempt_fence integer NOT NULL,
  receipt_id uuid NOT NULL, causal_receipt_id uuid NOT NULL,
  PRIMARY KEY(workspace_id,request_id,attempt_id,attempt_fence,receipt_id,causal_receipt_id),
  CHECK (receipt_id <> causal_receipt_id),
  FOREIGN KEY(receipt_id,workspace_id,request_id,attempt_id,attempt_fence) REFERENCES planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence),
  FOREIGN KEY(causal_receipt_id,workspace_id,request_id,attempt_id,attempt_fence) REFERENCES planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence)
);

CREATE FUNCTION planning_relay_receipt_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Planning relay receipts and causal links are append-only'; END $$;
CREATE TRIGGER planning_relay_receipts_no_mutation BEFORE UPDATE OR DELETE ON planning_relay_receipts FOR EACH ROW EXECUTE FUNCTION planning_relay_receipt_immutable();
CREATE TRIGGER planning_relay_receipts_no_truncate BEFORE TRUNCATE ON planning_relay_receipts FOR EACH STATEMENT EXECUTE FUNCTION planning_relay_receipt_immutable();
CREATE TRIGGER planning_relay_receipt_links_no_mutation BEFORE UPDATE OR DELETE ON planning_relay_receipt_links FOR EACH ROW EXECUTE FUNCTION planning_relay_receipt_immutable();
CREATE TRIGGER planning_relay_receipt_links_no_truncate BEFORE TRUNCATE ON planning_relay_receipt_links FOR EACH STATEMENT EXECUTE FUNCTION planning_relay_receipt_immutable();

CREATE FUNCTION planning_relay_check_causal_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source_seq bigint; cause_seq bigint; source_kind varchar(32); cause_kind varchar(32);
BEGIN
  SELECT receipt_sequence,kind INTO source_seq,source_kind FROM planning_relay_receipts WHERE id=NEW.receipt_id AND workspace_id=NEW.workspace_id AND request_id=NEW.request_id AND attempt_id=NEW.attempt_id AND attempt_fence=NEW.attempt_fence;
  SELECT receipt_sequence,kind INTO cause_seq,cause_kind FROM planning_relay_receipts WHERE id=NEW.causal_receipt_id AND workspace_id=NEW.workspace_id AND request_id=NEW.request_id AND attempt_id=NEW.attempt_id AND attempt_fence=NEW.attempt_fence;
  IF source_seq IS NULL OR cause_seq IS NULL OR cause_seq >= source_seq THEN RAISE EXCEPTION 'Causal receipt must precede source receipt in the same fenced attempt'; END IF;
  IF NOT ((source_kind='validated_delivery' AND cause_kind='provider_observation') OR (source_kind='provider_observation' AND cause_kind='dispatch_intent') OR (source_kind='terminal_no_delivery' AND cause_kind='provider_observation') OR (source_kind='unknown' AND cause_kind IN ('dispatch_intent','provider_observation'))) THEN RAISE EXCEPTION 'Causal receipt edge is not allowlisted'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER planning_relay_receipt_link_sequence BEFORE INSERT ON planning_relay_receipt_links FOR EACH ROW EXECUTE FUNCTION planning_relay_check_causal_link();

CREATE FUNCTION planning_relay_receipt_v1_gate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a planning_request_attempts%ROWTYPE;
BEGIN
  SELECT * INTO a FROM planning_request_attempts WHERE id=NEW.attempt_id AND workspace_id=NEW.workspace_id AND request_id=NEW.request_id AND attempt_fence=NEW.attempt_fence FOR UPDATE;
  IF NOT FOUND OR a.protocol_version<>1 OR a.billing_reservation_id IS NULL OR a.billing_action<>'planning.relay' THEN RAISE EXCEPTION 'Receipts require a fully bound v1 Planning attempt'; END IF;
  IF NEW.kind='dispatch_intent' AND (NEW.dispatch_lease_token IS DISTINCT FROM a.dispatch_lease_token OR NEW.client_operation_id IS DISTINCT FROM (NEW.request_id::text || ':' || a.ordinal::text)) THEN RAISE EXCEPTION 'Dispatch intent must use the immutable attempt token and client operation identity'; END IF;
  IF NEW.kind='dispatch_intent' AND EXISTS (SELECT 1 FROM planning_relay_receipts WHERE workspace_id=NEW.workspace_id AND request_id=NEW.request_id AND attempt_id=NEW.attempt_id AND attempt_fence=NEW.attempt_fence AND kind='dispatch_exclusion') THEN RAISE EXCEPTION 'Dispatch intent is excluded by an existing dispatch-exclusion receipt'; END IF;
  IF NEW.kind='dispatch_exclusion' AND EXISTS (SELECT 1 FROM planning_relay_receipts WHERE workspace_id=NEW.workspace_id AND request_id=NEW.request_id AND attempt_id=NEW.attempt_id AND attempt_fence=NEW.attempt_fence AND kind='dispatch_intent') THEN RAISE EXCEPTION 'Dispatch exclusion cannot coexist with dispatch intent'; END IF;
  IF NEW.request_input_hash IS NOT NULL AND NEW.request_input_hash IS DISTINCT FROM a.request_input_hash THEN RAISE EXCEPTION 'Receipt request hash differs from attempt'; END IF;
  IF NEW.billing_input_hash IS NOT NULL AND NEW.billing_input_hash IS DISTINCT FROM a.billing_input_hash THEN RAISE EXCEPTION 'Receipt billing hash differs from attempt'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER planning_relay_receipt_v1_gate BEFORE INSERT ON planning_relay_receipts FOR EACH ROW EXECUTE FUNCTION planning_relay_receipt_v1_gate();

CREATE FUNCTION planning_relay_check_causal_closure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt_row planning_relay_receipts%ROWTYPE; target_id uuid; target_workspace uuid; target_request uuid; target_attempt uuid; target_fence integer; actual_count integer; actual_hash text;
BEGIN
  IF TG_TABLE_NAME='planning_relay_receipts' THEN
    target_id := NEW.id; target_workspace := NEW.workspace_id; target_request := NEW.request_id; target_attempt := NEW.attempt_id; target_fence := NEW.attempt_fence;
  ELSE
    target_id := NEW.receipt_id; target_workspace := NEW.workspace_id; target_request := NEW.request_id; target_attempt := NEW.attempt_id; target_fence := NEW.attempt_fence;
  END IF;
  SELECT * INTO receipt_row FROM planning_relay_receipts WHERE id=target_id AND workspace_id=target_workspace AND request_id=target_request AND attempt_id=target_attempt AND attempt_fence=target_fence;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*)::integer, encode(digest(convert_to(planning_canonical_jsonb(coalesce(jsonb_agg(causal_receipt_id::text ORDER BY causal_receipt_id), '[]'::jsonb)), 'UTF8'),'sha256'),'hex')
    INTO actual_count, actual_hash FROM planning_relay_receipt_links
    WHERE workspace_id=receipt_row.workspace_id AND request_id=receipt_row.request_id AND attempt_id=receipt_row.attempt_id AND attempt_fence=receipt_row.attempt_fence AND receipt_id=receipt_row.id;
  IF actual_count <> receipt_row.causal_receipt_count OR actual_hash <> receipt_row.causal_set_hash THEN RAISE EXCEPTION 'Receipt causal closure count/hash mismatch'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER planning_relay_receipt_closure_receipt AFTER INSERT ON planning_relay_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION planning_relay_check_causal_closure();
CREATE CONSTRAINT TRIGGER planning_relay_receipt_closure_link AFTER INSERT ON planning_relay_receipt_links DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION planning_relay_check_causal_closure();

ALTER TABLE planning_billing_settlement_outbox
  ADD COLUMN IF NOT EXISTS attempt_fence integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS outbox_fence bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS proof_receipt_id uuid;
ALTER TABLE planning_billing_settlement_outbox
  ADD CONSTRAINT planning_settlement_fence_check CHECK (attempt_fence>=0 AND outbox_fence>=0 AND ((lease_token IS NULL AND lease_expires_at IS NULL) OR (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)));
ALTER TABLE planning_billing_settlement_outbox
  ADD CONSTRAINT planning_settlement_fenced_attempt_fk FOREIGN KEY(attempt_id,workspace_id,request_id,attempt_fence) REFERENCES planning_request_attempts(id,workspace_id,request_id,attempt_fence),
  ADD CONSTRAINT planning_settlement_proof_receipt_fk FOREIGN KEY(proof_receipt_id,workspace_id,request_id,attempt_id,attempt_fence) REFERENCES planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence);

CREATE FUNCTION planning_settlement_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE attempt_row planning_request_attempts%ROWTYPE;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT * INTO attempt_row FROM planning_request_attempts WHERE id=NEW.attempt_id AND workspace_id=NEW.workspace_id AND request_id=NEW.request_id AND attempt_fence=NEW.attempt_fence;
    IF NOT FOUND OR attempt_row.protocol_version<>1 OR attempt_row.billing_reservation_id IS NULL OR attempt_row.billing_reservation_id<>NEW.reservation_id OR attempt_row.billing_action<>'planning.relay' OR NEW.outbox_fence<>0 OR NEW.lease_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL THEN RAISE EXCEPTION 'New settlement outbox rows require a bound v1 operation and start unclaimed'; END IF;
    IF NEW.action IN ('capture','release') THEN
      IF NEW.state<>'pending' OR NEW.proof_receipt_id IS NULL THEN RAISE EXCEPTION 'Capture/release enqueue requires pending state and persisted proof'; END IF;
      IF NOT EXISTS (SELECT 1 FROM planning_relay_receipts r WHERE r.id=NEW.proof_receipt_id AND r.workspace_id=NEW.workspace_id AND r.request_id=NEW.request_id AND r.attempt_id=NEW.attempt_id AND r.attempt_fence=NEW.attempt_fence AND ((NEW.action='capture' AND r.kind='validated_delivery') OR (NEW.action='release' AND r.kind IN ('dispatch_exclusion','terminal_no_delivery')))) THEN RAISE EXCEPTION 'Settlement proof kind does not match action'; END IF;
    ELSIF NEW.action='retain' THEN
      IF NEW.state<>'unknown' OR NEW.proof_receipt_id IS NOT NULL THEN RAISE EXCEPTION 'Retain remains unknown and has no settlement authority'; END IF;
    ELSE RAISE EXCEPTION 'Unsupported settlement action'; END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id,NEW.workspace_id,NEW.request_id,NEW.attempt_id,NEW.attempt_fence,NEW.reservation_id,NEW.action,NEW.idempotency_key) IS DISTINCT FROM ROW(OLD.id,OLD.workspace_id,OLD.request_id,OLD.attempt_id,OLD.attempt_fence,OLD.reservation_id,OLD.action,OLD.idempotency_key) THEN RAISE EXCEPTION 'Settlement outbox identity is immutable'; END IF;
  SELECT * INTO attempt_row FROM planning_request_attempts WHERE id=OLD.attempt_id AND workspace_id=OLD.workspace_id AND request_id=OLD.request_id;
  IF attempt_row.protocol_version=0 AND ROW(NEW.state,NEW.proof_receipt_id,NEW.reservation_id) IS DISTINCT FROM ROW(OLD.state,OLD.proof_receipt_id,OLD.reservation_id) THEN RAISE EXCEPTION 'Legacy settlement commands remain unreconciled'; END IF;
  IF OLD.proof_receipt_id IS NOT NULL AND NEW.proof_receipt_id IS DISTINCT FROM OLD.proof_receipt_id THEN RAISE EXCEPTION 'Settlement proof receipt is immutable once bound'; END IF;
  IF NEW.state='running' THEN
    IF OLD.state='pending' OR (OLD.state='running' AND OLD.lease_expires_at<=clock_timestamp()) THEN
      IF NEW.outbox_fence<>OLD.outbox_fence+1 OR NEW.lease_token IS NULL OR NEW.lease_token IS NOT DISTINCT FROM OLD.lease_token OR NEW.lease_expires_at IS NULL OR NEW.lease_expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'New settlement claim requires expired/claimable state, new token, next fence and live lease'; END IF;
    ELSIF OLD.state='running' AND OLD.lease_expires_at>clock_timestamp() THEN
      IF NEW.outbox_fence<>OLD.outbox_fence OR NEW.lease_token IS DISTINCT FROM OLD.lease_token OR NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at THEN RAISE EXCEPTION 'A live settlement claim cannot rotate token or fence'; END IF;
    ELSE RAISE EXCEPTION 'Settlement state cannot return to running'; END IF;
  ELSIF NEW.state IN ('succeeded','unknown') THEN
    IF OLD.state<>'running' OR OLD.lease_token IS NULL OR OLD.lease_expires_at IS NULL OR OLD.lease_expires_at<=clock_timestamp() OR NEW.outbox_fence<>OLD.outbox_fence OR (NEW.lease_token IS NOT NULL AND NEW.lease_token IS DISTINCT FROM OLD.lease_token) OR (NEW.lease_expires_at IS NOT NULL AND NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at) THEN RAISE EXCEPTION 'Settlement completion requires the current live claim'; END IF;
  ELSIF NEW.state IS DISTINCT FROM OLD.state THEN RAISE EXCEPTION 'Settlement state transition is not allowed';
  END IF;
  IF NEW.state='succeeded' AND NEW.action IN ('capture','release') AND NEW.proof_receipt_id IS NULL THEN RAISE EXCEPTION 'Capture/release requires a persisted proof receipt'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER planning_settlement_claim_guard BEFORE INSERT OR UPDATE ON planning_billing_settlement_outbox FOR EACH ROW EXECUTE FUNCTION planning_settlement_claim_guard();

CREATE FUNCTION planning_relay_attempt_binding_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF OLD.protocol_version=0 AND NEW.protocol_version<>0 THEN RAISE EXCEPTION 'Legacy Planning attempts cannot be promoted'; END IF;
    IF OLD.protocol_version=0 AND NEW.attempt_fence IS DISTINCT FROM OLD.attempt_fence THEN RAISE EXCEPTION 'Legacy attempt fence is immutable'; END IF;
    IF OLD.protocol_version=0 AND ROW(NEW.settlement_state,NEW.billing_reservation_id,NEW.delivery_reference,NEW.billable_units) IS DISTINCT FROM ROW(OLD.settlement_state,OLD.billing_reservation_id,OLD.delivery_reference,OLD.billable_units) THEN RAISE EXCEPTION 'Legacy Billing holds remain unreconciled'; END IF;
    IF OLD.protocol_version=1 AND ROW(NEW.protocol_version,NEW.attempt_fence,NEW.request_id,NEW.workspace_id,NEW.ordinal,NEW.brand_snapshot,NEW.brand_snapshot_hash,NEW.brand_knowledge_revision) IS DISTINCT FROM ROW(OLD.protocol_version,OLD.attempt_fence,OLD.request_id,OLD.workspace_id,OLD.ordinal,OLD.brand_snapshot,OLD.brand_snapshot_hash,OLD.brand_knowledge_revision) THEN RAISE EXCEPTION 'Bound Planning attempt identity is immutable'; END IF;
    IF OLD.dispatch_lease_token IS NOT NULL AND NEW.dispatch_lease_token IS DISTINCT FROM OLD.dispatch_lease_token THEN RAISE EXCEPTION 'Attempt dispatch token is immutable once set'; END IF;
    IF OLD.dispatch_lease_token IS NULL AND NEW.dispatch_lease_token IS NOT NULL AND (OLD.phase<>'prepared' OR NEW.phase<>'dispatch_possible' OR NEW.dispatch_lease_token IS DISTINCT FROM OLD.lease_token) THEN RAISE EXCEPTION 'Dispatch token is set only on the prepared-to-dispatch transition'; END IF;
    IF OLD.protocol_version=1 AND OLD.billing_reservation_id IS NOT NULL AND ROW(NEW.billing_reservation_id,NEW.billing_quote_id,NEW.billing_action,NEW.billing_catalog_version,NEW.billing_units,NEW.billing_input,NEW.billing_input_hash,NEW.request_input_hash,NEW.billing_idempotency_key) IS DISTINCT FROM ROW(OLD.billing_reservation_id,OLD.billing_quote_id,OLD.billing_action,OLD.billing_catalog_version,OLD.billing_units,OLD.billing_input,OLD.billing_input_hash,OLD.request_input_hash,OLD.billing_idempotency_key) THEN RAISE EXCEPTION 'Bound Planning Billing facts are immutable'; END IF;
  END IF;
  IF NEW.protocol_version=1 AND NEW.billing_reservation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM planning_requests r WHERE r.id=NEW.request_id AND r.workspace_id=NEW.workspace_id
      AND r.actor_id IS NOT NULL
      AND r.input_hash=NEW.request_input_hash
      AND r.brand_snapshot_hash IS NOT DISTINCT FROM NEW.brand_snapshot_hash
      AND r.brand_knowledge_revision IS NOT DISTINCT FROM NEW.brand_knowledge_revision
      AND r.brand_snapshot IS NOT DISTINCT FROM NEW.brand_snapshot
  ) THEN RAISE EXCEPTION 'Bound attempt must match persisted request actor/input/Brand snapshot'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER planning_attempt_binding_immutable BEFORE INSERT OR UPDATE ON planning_request_attempts FOR EACH ROW EXECUTE FUNCTION planning_relay_attempt_binding_immutable();

CREATE FUNCTION planning_relay_request_binding_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.actor_id,NEW.input_hash,NEW.brand_snapshot,NEW.brand_snapshot_hash,NEW.brand_knowledge_revision) IS DISTINCT FROM ROW(OLD.actor_id,OLD.input_hash,OLD.brand_snapshot,OLD.brand_snapshot_hash,OLD.brand_knowledge_revision)
    AND EXISTS (SELECT 1 FROM planning_request_attempts a WHERE a.request_id=OLD.id AND a.workspace_id=OLD.workspace_id AND a.protocol_version=1 AND a.billing_reservation_id IS NOT NULL)
  THEN RAISE EXCEPTION 'Planning request billing identity and input are immutable after v1 reservation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER planning_request_binding_immutable BEFORE UPDATE ON planning_requests FOR EACH ROW EXECUTE FUNCTION planning_relay_request_binding_immutable();

COMMIT;
