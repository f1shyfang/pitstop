-- NONCANONICAL REVIEW DRAFT. Proposed allocator slot0026; not registered/applied.
-- Existing five-slot billing_pilot_usage remains the sole allowance.
ALTER TABLE publishing_accounts ADD COLUMN revision bigint NOT NULL DEFAULT 1
  CHECK (revision BETWEEN 1 AND 9000000000000000);
ALTER TABLE publishing_connections_oauth
  ADD COLUMN revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9000000000000000),
  ADD COLUMN pilot_protocol varchar(40),
  ADD COLUMN pilot_mode varchar(16),
  ADD COLUMN pilot_operation_id uuid,
  ADD COLUMN pilot_grant_id uuid,
  ADD COLUMN pilot_allocation_id uuid,
  ADD COLUMN pilot_generation bigint,
  ADD COLUMN pilot_reservation_id uuid,
  ADD COLUMN pilot_policy_hash varchar(64),
  ADD COLUMN pilot_session_hash varchar(64),
  ADD COLUMN pilot_session_key_id varchar(64),
  ADD COLUMN pilot_account_revision_at_start bigint,
  ADD COLUMN pilot_request_key varchar(128),
  ADD COLUMN pilot_request_digest varchar(64),
  ADD COLUMN pilot_start_response bytea,
  ADD COLUMN pilot_start_response_key_id varchar(64),
  ADD COLUMN pilot_exchange_revision bigint,
  ADD COLUMN pilot_exchange_fence uuid,
  ADD COLUMN pilot_exchange_expires_at timestamptz,
  ADD COLUMN pilot_discovery_hash varchar(64),
  ADD COLUMN pilot_terminal_result_id uuid,
  ADD CONSTRAINT publishing_pilot_flow_scope_fk FOREIGN KEY(pilot_grant_id,workspace_id)
    REFERENCES billing_pilot_grants(id,workspace_id) ON DELETE RESTRICT,
  ADD CONSTRAINT publishing_pilot_flow_generation_fk FOREIGN KEY(pilot_allocation_id,pilot_generation)
    REFERENCES billing_pilot_allocation_generations(allocation_id,generation) ON DELETE RESTRICT,
  ADD CONSTRAINT publishing_pilot_flow_reservation_fk FOREIGN KEY(pilot_reservation_id,workspace_id)
    REFERENCES billing_pilot_reservations(id,workspace_id) ON DELETE RESTRICT,
  ADD CONSTRAINT publishing_pilot_flow_binding_ck CHECK ((
    (pilot_protocol IS NULL AND pilot_mode IS NULL AND pilot_operation_id IS NULL AND pilot_grant_id IS NULL
      AND pilot_allocation_id IS NULL AND pilot_generation IS NULL AND pilot_reservation_id IS NULL
      AND pilot_policy_hash IS NULL AND pilot_session_hash IS NULL AND pilot_session_key_id IS NULL
      AND pilot_account_revision_at_start IS NULL AND pilot_request_key IS NULL AND pilot_request_digest IS NULL
      AND pilot_start_response IS NULL AND pilot_start_response_key_id IS NULL
      AND pilot_exchange_revision IS NULL AND pilot_exchange_fence IS NULL AND pilot_exchange_expires_at IS NULL
      AND pilot_discovery_hash IS NULL
      AND pilot_terminal_result_id IS NULL)
    OR (pilot_protocol='pilot_publishing_connection_v1' AND pilot_mode IN ('connect','refresh','restore')
      AND pilot_operation_id IS NOT NULL AND pilot_grant_id IS NOT NULL AND pilot_allocation_id IS NOT NULL
      AND pilot_generation BETWEEN 1 AND 9000000000000000 AND pilot_policy_hash ~ '^[0-9a-f]{64}$'
      AND pilot_session_hash ~ '^[0-9a-f]{64}$' AND length(pilot_session_key_id) BETWEEN 1 AND 64
      AND length(pilot_request_key) BETWEEN 16 AND 128 AND pilot_request_key !~ '[^!-~]'
      AND pilot_request_digest ~ '^[0-9a-f]{64}$' AND octet_length(pilot_start_response) BETWEEN 29 AND 65536
      AND length(pilot_start_response_key_id) BETWEEN 1 AND 64
      AND (pilot_discovery_hash IS NULL OR pilot_discovery_hash ~ '^[0-9a-f]{64}$')
      AND ((pilot_mode='connect' AND pilot_account_revision_at_start IS NULL)
        OR (pilot_mode IN ('refresh','restore') AND pilot_account_revision_at_start BETWEEN 1 AND 9000000000000000))
      AND ((pilot_exchange_revision IS NULL AND pilot_exchange_fence IS NULL AND pilot_exchange_expires_at IS NULL)
        OR (pilot_exchange_revision BETWEEN 2 AND 9000000000000000 AND pilot_exchange_fence IS NOT NULL AND pilot_exchange_expires_at IS NOT NULL)))
  ) IS TRUE);
CREATE UNIQUE INDEX publishing_pilot_flow_operation_uq ON publishing_connections_oauth(workspace_id,pilot_operation_id)
  WHERE pilot_protocol IS NOT NULL;
CREATE UNIQUE INDEX publishing_pilot_flow_request_uq ON publishing_connections_oauth(workspace_id,actor_user_id,pilot_request_key)
  WHERE pilot_protocol IS NOT NULL;
CREATE UNIQUE INDEX publishing_pilot_exchange_fence_uq ON publishing_connections_oauth(workspace_id,pilot_exchange_fence)
  WHERE pilot_exchange_fence IS NOT NULL;

-- Closed producer semantics, shared by the row CHECK and the persisted-state
-- validator. A started exchange is never a never-submitted cleanup merely
-- because its lease expired or the original owner/grant was revoked.
CREATE FUNCTION public.publishing_pilot_terminal_semantics(
  result_kind text, result_reason text, source_status text,
  exchange_fence uuid, observed_outcome_hash text
) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(CASE
    WHEN result_kind IN ('attach','restore','refresh') THEN
      source_status='selecting' AND exchange_fence IS NOT NULL AND observed_outcome_hash IS NOT NULL
      AND result_reason=CASE result_kind WHEN 'attach' THEN 'connected' WHEN 'restore' THEN 'restored' ELSE 'refreshed' END
    WHEN result_kind='disconnect' THEN
      source_status IS NULL AND exchange_fence IS NULL AND observed_outcome_hash IS NULL
      AND result_reason IN ('local_disconnected','known_cleanup')
    WHEN result_kind IN ('fail','refresh_failed') THEN
      (source_status='pending' AND exchange_fence IS NULL AND observed_outcome_hash IS NULL
        AND result_reason IN ('user_denied','pending_expired','known_cleanup'))
      OR (source_status IN ('exchanging','exchange_unknown') AND exchange_fence IS NOT NULL AND observed_outcome_hash IS NOT NULL
        AND result_reason IN ('provider_rejected','no_accounts','known_cleanup'))
      OR (source_status='selecting' AND exchange_fence IS NOT NULL AND observed_outcome_hash IS NOT NULL
        AND result_reason IN ('selection_expired','known_cleanup'))
    ELSE false END,false)
$$;

CREATE TABLE publishing_pilot_connection_results (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE RESTRICT,
  operation_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  flow_id uuid REFERENCES publishing_connections_oauth(id) ON DELETE RESTRICT,
  grant_id uuid NOT NULL,
  allocation_id uuid NOT NULL,
  generation bigint NOT NULL,
  reservation_id uuid,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  authority varchar(16) NOT NULL CHECK(authority IN ('owner','terminal')),
  session_hash varchar(64) NOT NULL CHECK(session_hash ~ '^[0-9a-f]{64}$'),
  session_key_id varchar(64),
  CONSTRAINT publishing_pilot_result_session_key_ck CHECK (((kind='disconnect' AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$') OR (kind<>'disconnect' AND session_key_id IS NULL)) IS TRUE),
  kind varchar(24) NOT NULL CHECK(kind IN ('attach','restore','refresh','fail','disconnect','refresh_failed')),
  reason varchar(32) NOT NULL CHECK(reason IN ('connected','restored','refreshed','provider_rejected','no_accounts','user_denied','pending_expired','selection_expired','local_disconnected','known_cleanup')),
  source_flow_revision bigint,
  flow_revision bigint,
  source_flow_status varchar(24),
  exchange_fence uuid,
  provider_outcome_hash varchar(64) CHECK(provider_outcome_hash IS NULL OR provider_outcome_hash ~ '^[0-9a-f]{64}$'),
  previous_account_revision bigint,
  account_revision bigint,
  provider_subject_hash varchar(64),
  credential_id uuid REFERENCES publishing_credential_vault(id) ON DELETE RESTRICT,
  candidate_credential_id uuid REFERENCES publishing_credential_vault(id) ON DELETE RESTRICT,
  previous_credential_id uuid REFERENCES publishing_credential_vault(id) ON DELETE RESTRICT,
  request_key varchar(128) NOT NULL CHECK(length(request_key) BETWEEN 16 AND 128 AND request_key !~ '[^!-~]'),
  request_digest varchar(64) NOT NULL CHECK(request_digest ~ '^[0-9a-f]{64}$'),
  intent_hash varchar(64) NOT NULL CHECK(intent_hash ~ '^[0-9a-f]{64}$'),
  audit_id uuid NOT NULL UNIQUE REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  effect_id uuid UNIQUE,
  result_hash varchar(64) NOT NULL CHECK(result_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT publishing_pilot_result_operation_uq UNIQUE(workspace_id,operation_id),
  CONSTRAINT publishing_pilot_result_flow_uq UNIQUE(workspace_id,flow_id),
  CONSTRAINT publishing_pilot_result_semantics_ck CHECK(public.publishing_pilot_terminal_semantics(kind,reason,source_flow_status,exchange_fence,provider_outcome_hash)),
  CONSTRAINT publishing_pilot_result_scope_fk FOREIGN KEY(grant_id,workspace_id)
    REFERENCES billing_pilot_grants(id,workspace_id) ON DELETE RESTRICT,
  CONSTRAINT publishing_pilot_result_generation_fk FOREIGN KEY(allocation_id,generation)
    REFERENCES billing_pilot_allocation_generations(allocation_id,generation) ON DELETE RESTRICT,
  CONSTRAINT publishing_pilot_result_reservation_fk FOREIGN KEY(reservation_id,workspace_id)
    REFERENCES billing_pilot_reservations(id,workspace_id) ON DELETE RESTRICT,
  CONSTRAINT publishing_pilot_result_effect_fk FOREIGN KEY(effect_id)
    REFERENCES billing_pilot_capacity_effects(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT publishing_pilot_result_revisions_ck CHECK ((
    generation BETWEEN 1 AND 9000000000000000
    AND (account_revision IS NULL OR account_revision BETWEEN 1 AND 9000000000000000)
    AND (previous_account_revision IS NULL OR previous_account_revision BETWEEN 1 AND 9000000000000000)
    AND (provider_subject_hash IS NULL OR provider_subject_hash ~ '^[0-9a-f]{64}$')
    AND ((kind='disconnect' AND flow_id IS NULL AND source_flow_revision IS NULL AND flow_revision IS NULL AND source_flow_status IS NULL AND exchange_fence IS NULL)
      OR (kind<>'disconnect' AND flow_id IS NOT NULL AND source_flow_revision BETWEEN 1 AND 9000000000000000
        AND flow_revision=source_flow_revision+1 AND source_flow_status IS NOT NULL))
    AND ((kind='refresh_failed' AND effect_id IS NULL) OR (kind<>'refresh_failed' AND effect_id IS NOT NULL))
    AND (authority='owner' OR kind IN ('fail','disconnect','refresh_failed'))
  ) IS TRUE)
);
ALTER TABLE publishing_connections_oauth ADD CONSTRAINT publishing_pilot_flow_result_fk
  FOREIGN KEY(pilot_terminal_result_id) REFERENCES publishing_pilot_connection_results(id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION public.publishing_pilot_result_hash(r publishing_pilot_connection_results)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(digest((to_jsonb(r)-ARRAY['result_hash','created_at'])::text,'sha256'),'hex')
$$;

CREATE FUNCTION public.publishing_pilot_guard_account_revision()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.provider IS DISTINCT FROM OLD.provider OR NEW.provider_subject IS DISTINCT FROM OLD.provider_subject
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.revision<>OLD.revision+1 THEN
    RAISE EXCEPTION 'Publishing identity and numeric revision require an exact successor' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER publishing_pilot_account_revision_guard BEFORE UPDATE ON publishing_accounts
FOR EACH ROW EXECUTE FUNCTION public.publishing_pilot_guard_account_revision();

CREATE FUNCTION public.publishing_pilot_guard_flow()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a publishing_accounts%ROWTYPE;
  g billing_pilot_grants%ROWTYPE;
  allocation billing_pilot_resource_allocations%ROWTYPE;
  generation_row billing_pilot_allocation_generations%ROWTYPE;
  result_row publishing_pilot_connection_results%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.pilot_protocol IS NOT NULL THEN RAISE EXCEPTION 'pilot OAuth identity is permanent' USING ERRCODE='55000'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.pilot_protocol IS NULL THEN RETURN NEW; END IF;
    SELECT * INTO g FROM billing_pilot_grants WHERE id=NEW.pilot_grant_id AND workspace_id=NEW.workspace_id;
    SELECT * INTO allocation FROM billing_pilot_resource_allocations WHERE id=NEW.pilot_allocation_id;
    SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.pilot_allocation_id AND generation=NEW.pilot_generation;
    IF NEW.revision<>1 OR NEW.status<>'pending' OR NEW.pilot_terminal_result_id IS NOT NULL OR NEW.pilot_exchange_fence IS NOT NULL
       OR g.state IS DISTINCT FROM 'active' OR g.policy_hash IS DISTINCT FROM NEW.pilot_policy_hash
       OR NOT EXISTS(SELECT 1 FROM identity_workspaces w JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id WHERE w.id=NEW.workspace_id AND w.owner_user_id=NEW.actor_user_id)
       OR allocation.workspace_id IS DISTINCT FROM NEW.workspace_id OR allocation.grant_id IS DISTINCT FROM NEW.pilot_grant_id
       OR allocation.meter IS DISTINCT FROM 'publishing.connections' OR allocation.producer IS DISTINCT FROM 'publishing'
       OR allocation.resource_id IS DISTINCT FROM NEW.reservation_key OR allocation.current_generation IS DISTINCT FROM NEW.pilot_generation
       OR generation_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR generation_row.grant_id IS DISTINCT FROM NEW.pilot_grant_id
       OR generation_row.reservation_id IS DISTINCT FROM NEW.pilot_reservation_id
       OR generation_row.state IS DISTINCT FROM (CASE WHEN NEW.pilot_mode='refresh' THEN 'used' ELSE 'held' END) THEN
      RAISE EXCEPTION 'pilot OAuth start lacks its current owner and original five-slot backing' USING ERRCODE='23514';
    END IF;
    SELECT * INTO a FROM publishing_accounts WHERE workspace_id=NEW.workspace_id AND id=NEW.reservation_key;
    IF (NEW.pilot_mode='connect' AND a.id IS NOT NULL)
       OR (NEW.pilot_mode IN ('refresh','restore') AND (a.id IS NULL OR a.revision IS DISTINCT FROM NEW.pilot_account_revision_at_start OR a.provider IS DISTINCT FROM NEW.provider))
       OR (NEW.pilot_mode='refresh' AND a.status='disabled') OR (NEW.pilot_mode='restore' AND a.status<>'disabled') THEN
      RAISE EXCEPTION 'pilot OAuth reconnect target is stale or belongs to another lifecycle' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.pilot_protocol IS NULL AND NEW.pilot_protocol IS NULL THEN RETURN NEW; END IF;
  IF OLD.pilot_protocol IS NULL OR
     (to_jsonb(NEW)-ARRAY['revision','status','lease_until','candidate_metadata','pilot_exchange_revision','pilot_exchange_fence','pilot_exchange_expires_at','pilot_discovery_hash','pilot_terminal_result_id'])
       IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['revision','status','lease_until','candidate_metadata','pilot_exchange_revision','pilot_exchange_fence','pilot_exchange_expires_at','pilot_discovery_hash','pilot_terminal_result_id'])
     OR NEW.revision<>OLD.revision+1 OR OLD.pilot_terminal_result_id IS NOT NULL
     OR (OLD.pilot_exchange_fence IS NOT NULL AND ROW(NEW.pilot_exchange_revision,NEW.pilot_exchange_fence,NEW.pilot_exchange_expires_at)
       IS DISTINCT FROM ROW(OLD.pilot_exchange_revision,OLD.pilot_exchange_fence,OLD.pilot_exchange_expires_at)) THEN
    RAISE EXCEPTION 'pilot OAuth original binding and terminal result are immutable' USING ERRCODE='55000';
  END IF;
  IF OLD.pilot_discovery_hash IS NOT NULL AND (NEW.pilot_discovery_hash IS DISTINCT FROM OLD.pilot_discovery_hash OR NEW.candidate_metadata IS DISTINCT FROM OLD.candidate_metadata) THEN
    RAISE EXCEPTION 'known OAuth candidate discovery is immutable' USING ERRCODE='55000';
  END IF;
  IF NEW.status='selecting' AND (NEW.pilot_discovery_hash IS NULL OR NEW.pilot_exchange_fence IS NULL) THEN
    RAISE EXCEPTION 'OAuth selection requires its actual known discovery binding' USING ERRCODE='23514';
  END IF;
  IF NOT ((OLD.status='pending' AND NEW.status IN ('exchanging','abandoned'))
      OR (OLD.status='exchanging' AND NEW.status IN ('selecting','exchange_unknown','abandoned'))
      OR (OLD.status='selecting' AND NEW.status IN ('complete','abandoned'))
      OR (OLD.status='exchange_unknown' AND NEW.status='abandoned')) THEN
    RAISE EXCEPTION 'invalid pilot OAuth transition' USING ERRCODE='23514';
  END IF;
  IF OLD.status='pending' AND NEW.status='exchanging' THEN
    IF NEW.pilot_exchange_fence IS NULL OR NEW.pilot_exchange_revision<>NEW.revision
       OR NEW.pilot_exchange_expires_at<=clock_timestamp() OR NEW.pilot_exchange_expires_at>clock_timestamp()+interval '30 seconds'
       OR NEW.expires_at<=clock_timestamp() OR NEW.lease_until IS DISTINCT FROM NEW.pilot_exchange_expires_at
       OR NOT EXISTS(SELECT 1 FROM identity_workspaces w JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id WHERE w.id=NEW.workspace_id AND w.owner_user_id=NEW.actor_user_id)
       OR NOT EXISTS(SELECT 1 FROM billing_pilot_grants WHERE id=NEW.pilot_grant_id AND workspace_id=NEW.workspace_id AND state='active') THEN
      RAISE EXCEPTION 'pilot OAuth exchange lacks current authority and an exact live claim' USING ERRCODE='23514';
    END IF;
  ELSIF OLD.pilot_exchange_fence IS NULL AND NEW.pilot_exchange_fence IS NOT NULL THEN
    RAISE EXCEPTION 'only an unclaimed OAuth flow can acquire its one exchange fence' USING ERRCODE='23514';
  END IF;
  IF NEW.status IN ('complete','abandoned') THEN
    IF NEW.status='complete' AND NEW.expires_at<=clock_timestamp() THEN
      RAISE EXCEPTION 'expired OAuth selection cannot attach local access' USING ERRCODE='23514';
    END IF;
    SELECT * INTO result_row FROM publishing_pilot_connection_results WHERE id=NEW.pilot_terminal_result_id;
    IF result_row.flow_id IS DISTINCT FROM NEW.id OR result_row.workspace_id IS DISTINCT FROM NEW.workspace_id
       OR result_row.source_flow_revision IS DISTINCT FROM OLD.revision OR result_row.flow_revision IS DISTINCT FROM NEW.revision
       OR result_row.source_flow_status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'terminal OAuth transition lacks its exact immutable result' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.pilot_terminal_result_id IS NOT NULL THEN
    RAISE EXCEPTION 'nonterminal OAuth flow cannot claim a result' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER publishing_pilot_flow_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_connections_oauth
FOR EACH ROW EXECUTE FUNCTION public.publishing_pilot_guard_flow();

CREATE FUNCTION public.publishing_pilot_validate_result()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  f publishing_connections_oauth%ROWTYPE;
  a publishing_accounts%ROWTYPE;
  v publishing_credential_vault%ROWTYPE;
  g billing_pilot_grants%ROWTYPE;
  allocation billing_pilot_resource_allocations%ROWTYPE;
  generation_row billing_pilot_allocation_generations%ROWTYPE;
  reservation_row billing_pilot_reservations%ROWTYPE;
  audit_row identity_audit_events%ROWTYPE;
  expected_state text;
  disabled_refresh_cleanup boolean := false;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'pilot Publishing results are permanent' USING ERRCODE='55000'; END IF;
  SELECT * INTO g FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id;
  SELECT * INTO allocation FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id;
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation;
  SELECT * INTO a FROM publishing_accounts WHERE id=NEW.connection_id AND workspace_id=NEW.workspace_id;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
  IF g.id IS NULL OR allocation.workspace_id IS DISTINCT FROM NEW.workspace_id OR allocation.grant_id IS DISTINCT FROM NEW.grant_id
     OR allocation.meter IS DISTINCT FROM 'publishing.connections' OR allocation.producer IS DISTINCT FROM 'publishing'
     OR allocation.resource_kind IS DISTINCT FROM 'publishing_connection' OR allocation.resource_id IS DISTINCT FROM NEW.connection_id
     OR (allocation.current_generation IS DISTINCT FROM NEW.generation AND NOT (NEW.authority='terminal' AND NEW.kind='refresh_failed' AND allocation.current_generation>NEW.generation))
     OR generation_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR generation_row.grant_id IS DISTINCT FROM NEW.grant_id
     OR generation_row.reservation_id IS DISTINCT FROM NEW.reservation_id
     OR public.publishing_pilot_result_hash(NEW) IS DISTINCT FROM NEW.result_hash THEN
    RAISE EXCEPTION 'pilot Publishing result does not bind its original allocation and canonical facts' USING ERRCODE='23514';
  END IF;
  IF NEW.reservation_id IS NOT NULL THEN
    SELECT * INTO reservation_row FROM billing_pilot_reservations WHERE id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
    IF reservation_row.producer IS DISTINCT FROM 'publishing' OR reservation_row.job_or_resource_id IS DISTINCT FROM NEW.connection_id::text OR reservation_row.intent_hash IS DISTINCT FROM NEW.intent_hash THEN
      RAISE EXCEPTION 'pilot Publishing result changed its reservation intent' USING ERRCODE='23514';
    END IF;
  ELSIF generation_row.backing<>'opening_capacity' OR NEW.intent_hash IS DISTINCT FROM encode(digest('opening:'||generation_row.opening_header_id::text||':'||generation_row.opening_entry_ordinal::text,'sha256'),'hex') THEN
    RAISE EXCEPTION 'pilot Publishing opening result has no exact inventory provenance' USING ERRCODE='23514';
  END IF;
  IF NEW.kind='refresh_failed' AND NEW.authority='terminal' AND NEW.effect_id IS NULL
     AND a.status='disabled' AND allocation.current_generation=NEW.generation
     AND generation_row.state='released' AND generation_row.quantity=1 THEN
    SELECT EXISTS (
      SELECT 1 FROM billing_pilot_capacity_effects e
      JOIN publishing_pilot_connection_results d ON d.effect_id=e.id
      JOIN publishing_credential_vault revoked ON revoked.id=d.previous_credential_id
      WHERE e.id=generation_row.current_effect_id
        AND e.workspace_id=NEW.workspace_id AND e.grant_id=NEW.grant_id
        AND e.allocation_id=NEW.allocation_id AND e.generation=NEW.generation
        AND e.meter='publishing.connections' AND e.producer='publishing'
        AND e.effect='archive' AND e.domain_operation='publishing.connection.disconnect'
        AND e.before_state='used' AND e.after_state='released' AND e.units=1
        AND d.kind='disconnect' AND d.workspace_id=NEW.workspace_id AND d.grant_id=NEW.grant_id
        AND d.allocation_id=NEW.allocation_id AND d.generation=NEW.generation
        AND d.connection_id=NEW.connection_id AND d.reservation_id IS NOT DISTINCT FROM NEW.reservation_id
        AND d.operation_id=e.operation_id AND e.evidence_revision=d.id::text AND e.audit_id=d.audit_id
        AND d.result_hash=public.publishing_pilot_result_hash(d) AND e.result_hash=d.result_hash
        AND e.previous_resource_version=d.previous_account_revision
        AND e.current_resource_version=d.account_revision AND d.account_revision=a.revision
        AND d.previous_credential_id=a.credential_id AND NEW.credential_id=a.credential_id
        AND revoked.workspace_id=NEW.workspace_id AND revoked.provider=a.provider
        AND revoked.purpose='publishing' AND revoked.subject_ref=NEW.connection_id::text
        AND revoked.revoked_at IS NOT NULL
    ) INTO disabled_refresh_cleanup;
  END IF;
  expected_state := CASE WHEN disabled_refresh_cleanup THEN 'disabled' WHEN NEW.kind IN ('attach','restore','refresh','refresh_failed') THEN 'connected' WHEN NEW.kind='disconnect' THEN 'disabled' ELSE 'reconnect_required' END;
  IF audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.action IS DISTINCT FROM 'publishing.connection.changed'
     OR audit_row.target_type IS DISTINCT FROM 'account' OR audit_row.target_id IS DISTINCT FROM NEW.connection_id::text
     OR audit_row.metadata IS DISTINCT FROM jsonb_build_object('state',expected_state)
     OR (NEW.authority='owner' AND (audit_row.actor_kind IS DISTINCT FROM 'user' OR audit_row.actor_user_id IS DISTINCT FROM NEW.actor_id
       OR NOT EXISTS(SELECT 1 FROM identity_workspaces w JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id WHERE w.id=NEW.workspace_id AND w.owner_user_id=NEW.actor_id)))
     OR (NEW.authority='terminal' AND (NEW.kind NOT IN ('fail','disconnect','refresh_failed') OR audit_row.actor_kind IS DISTINCT FROM 'system' OR audit_row.actor_user_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'pilot Publishing result lacks its actual authorized tenant audit' USING ERRCODE='23514';
  END IF;
  IF NEW.kind IN ('attach','restore','refresh') THEN
    SELECT * INTO v FROM publishing_credential_vault WHERE id=NEW.credential_id;
    IF NEW.authority<>'owner' OR g.state<>'active' OR a.id IS NULL OR a.status<>'connected'
       OR a.revision IS DISTINCT FROM NEW.account_revision OR a.credential_id IS DISTINCT FROM NEW.credential_id
       OR encode(digest(a.provider_subject,'sha256'),'hex') IS DISTINCT FROM NEW.provider_subject_hash
       OR v.workspace_id IS DISTINCT FROM NEW.workspace_id OR v.provider IS DISTINCT FROM a.provider
       OR v.purpose IS DISTINCT FROM 'publishing' OR v.subject_ref IS DISTINCT FROM NEW.connection_id::text
       OR v.revoked_at IS NOT NULL OR (v.expires_at IS NOT NULL AND v.expires_at<=clock_timestamp())
       OR (NEW.kind='attach' AND (NEW.previous_account_revision IS NOT NULL OR NEW.account_revision<>1))
       OR (NEW.kind IN ('restore','refresh') AND (NEW.previous_account_revision IS NULL OR NEW.account_revision<>NEW.previous_account_revision+1))
       OR (NEW.previous_credential_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM publishing_credential_vault WHERE id=NEW.previous_credential_id AND workspace_id=NEW.workspace_id AND purpose='publishing' AND subject_ref=NEW.connection_id::text AND revoked_at IS NOT NULL)) THEN
      RAISE EXCEPTION 'pilot Publishing attachment lacks exact subject, vault and numeric account proof' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.kind='disconnect' THEN
    IF a.id IS NULL OR a.status<>'disabled' OR a.revision IS DISTINCT FROM NEW.account_revision
       OR NEW.previous_account_revision IS NULL OR NEW.account_revision<>NEW.previous_account_revision+1
       OR NEW.credential_id IS NOT NULL OR a.credential_id IS DISTINCT FROM NEW.previous_credential_id
       OR (a.credential_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM publishing_credential_vault WHERE id=a.credential_id AND workspace_id=NEW.workspace_id AND subject_ref=NEW.connection_id::text AND purpose='publishing' AND revoked_at IS NOT NULL)) THEN
      RAISE EXCEPTION 'pilot Publishing disconnect has not revoked exact local access' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.kind='fail' THEN
    IF NEW.credential_id IS NOT NULL OR (a.id IS NOT NULL AND (a.status<>'disabled' OR a.revision IS DISTINCT FROM NEW.account_revision
      OR (a.credential_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM publishing_credential_vault WHERE id=a.credential_id AND workspace_id=NEW.workspace_id AND revoked_at IS NOT NULL)))) THEN
      RAISE EXCEPTION 'pilot Publishing failure still has an active local connection' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.kind='refresh_failed' THEN
    IF a.id IS NULL OR (a.status='disabled' AND NOT disabled_refresh_cleanup) OR a.revision IS DISTINCT FROM NEW.previous_account_revision
       OR NEW.account_revision IS DISTINCT FROM NEW.previous_account_revision OR a.credential_id IS DISTINCT FROM NEW.credential_id THEN
      RAISE EXCEPTION 'failed refresh must preserve its original account and allowance' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.flow_id IS NOT NULL THEN
    SELECT * INTO f FROM publishing_connections_oauth WHERE id=NEW.flow_id;
    IF f.workspace_id IS DISTINCT FROM NEW.workspace_id OR f.reservation_key IS DISTINCT FROM NEW.connection_id
       OR f.pilot_protocol IS DISTINCT FROM 'pilot_publishing_connection_v1'
       OR f.pilot_operation_id IS DISTINCT FROM NEW.operation_id OR f.pilot_grant_id IS DISTINCT FROM NEW.grant_id
       OR f.pilot_allocation_id IS DISTINCT FROM NEW.allocation_id OR f.pilot_generation IS DISTINCT FROM NEW.generation
       OR f.pilot_reservation_id IS DISTINCT FROM NEW.reservation_id OR f.pilot_session_hash IS DISTINCT FROM NEW.session_hash
       OR f.actor_user_id IS DISTINCT FROM NEW.actor_id OR f.pilot_terminal_result_id IS DISTINCT FROM NEW.id
       OR f.revision IS DISTINCT FROM NEW.flow_revision OR f.pilot_exchange_fence IS DISTINCT FROM NEW.exchange_fence
       OR f.pilot_discovery_hash IS DISTINCT FROM NEW.provider_outcome_hash
       OR f.pilot_request_key IS DISTINCT FROM NEW.request_key OR f.pilot_request_digest IS DISTINCT FROM NEW.request_digest
       OR f.status IS DISTINCT FROM (CASE WHEN NEW.kind IN ('attach','restore','refresh') THEN 'complete' ELSE 'abandoned' END)
       OR (NEW.kind IN ('attach','restore','refresh') AND NEW.exchange_fence IS NULL)
       OR (NEW.kind IN ('attach','restore','refresh') AND NEW.provider_outcome_hash IS NULL)
       OR (NEW.kind IN ('attach','restore','refresh') AND a.provider IS DISTINCT FROM f.provider)
       OR (NEW.kind IN ('restore','refresh') AND NEW.previous_account_revision IS DISTINCT FROM f.pilot_account_revision_at_start)
       OR (NEW.kind='attach' AND f.pilot_mode<>'connect') OR (NEW.kind='restore' AND f.pilot_mode<>'restore')
       OR (NEW.kind IN ('refresh','refresh_failed') AND f.pilot_mode<>'refresh') THEN
      RAISE EXCEPTION 'pilot Publishing terminal result changed its original OAuth outcome tuple' USING ERRCODE='23514';
    END IF;
    IF NOT public.publishing_pilot_terminal_semantics(NEW.kind,NEW.reason,NEW.source_flow_status,NEW.exchange_fence,NEW.provider_outcome_hash)
       OR (NEW.reason='pending_expired' AND f.expires_at>clock_timestamp())
       OR (NEW.reason='selection_expired' AND f.expires_at>clock_timestamp()) THEN
      RAISE EXCEPTION 'OAuth expiry/denial is not proof of an unknown exchange outcome' USING ERRCODE='23514';
    END IF;
    IF NEW.kind IN ('fail','refresh_failed','attach','restore','refresh') AND EXISTS(
      SELECT 1 FROM jsonb_array_elements(coalesce(f.candidate_metadata,'[]'::jsonb)) candidate
      WHERE NOT EXISTS(SELECT 1 FROM publishing_credential_vault candidate_vault WHERE candidate_vault.id=(candidate->>'credentialRef')::uuid AND candidate_vault.workspace_id=f.workspace_id AND candidate_vault.purpose='publishing' AND candidate_vault.revoked_at IS NOT NULL)
    ) THEN
      RAISE EXCEPTION 'abandoned OAuth flow retains local candidate credentials' USING ERRCODE='23514';
    END IF;
    IF NEW.kind IN ('attach','restore','refresh') AND NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(coalesce(f.candidate_metadata,'[]'::jsonb)) c
      JOIN publishing_credential_vault candidate_vault ON candidate_vault.id=(c->>'credentialRef')::uuid
      WHERE encode(digest(c->>'providerSubject','sha256'),'hex')=NEW.provider_subject_hash
        AND candidate_vault.id=NEW.candidate_credential_id AND candidate_vault.workspace_id=NEW.workspace_id AND candidate_vault.provider=f.provider
        AND candidate_vault.purpose='publishing' AND candidate_vault.subject_ref=c->>'credentialSubjectRef' AND candidate_vault.revoked_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'selected Publishing subject was not its exact offered candidate' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.kind<>'refresh_failed' AND NOT EXISTS(SELECT 1 FROM billing_pilot_capacity_effects e WHERE e.id=NEW.effect_id AND e.workspace_id=NEW.workspace_id AND e.operation_id=NEW.operation_id AND e.evidence_revision=NEW.id::text AND e.result_hash=NEW.result_hash) THEN
    RAISE EXCEPTION 'pilot Publishing result lacks its once-only capacity effect' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER publishing_pilot_result_complete AFTER INSERT ON publishing_pilot_connection_results
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.publishing_pilot_validate_result();
CREATE TRIGGER publishing_pilot_result_immutable BEFORE UPDATE OR DELETE ON publishing_pilot_connection_results
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_reject_append_only_mutation();
CREATE TRIGGER publishing_pilot_result_no_truncate BEFORE TRUNCATE ON publishing_pilot_connection_results
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

-- Closed additions preserve the old domains' exact declaration sets.
ALTER TABLE billing_pilot_capacity_effects DROP CONSTRAINT billing_pilot_capacity_effects_effect_check;
ALTER TABLE billing_pilot_capacity_effects ADD CONSTRAINT billing_pilot_capacity_effects_effect_check CHECK (
  (effect='create' AND before_state='held' AND after_state='used' AND previous_resource_version IS NULL)
  OR (effect='restore' AND before_state='held' AND after_state='used' AND previous_resource_version IS NOT NULL AND current_resource_version>previous_resource_version)
  OR (effect='archive' AND before_state='used' AND after_state='released' AND previous_resource_version IS NOT NULL AND current_resource_version>previous_resource_version)
  OR (meter='publishing.connections' AND producer='publishing' AND effect='fail' AND before_state='held' AND after_state='released' AND previous_resource_version IS NULL)
  OR (meter='publishing.connections' AND producer='publishing' AND effect='refresh' AND before_state='used' AND after_state='used' AND previous_resource_version IS NOT NULL AND current_resource_version>previous_resource_version)
);
ALTER TABLE billing_pilot_capacity_effects DROP CONSTRAINT billing_pilot_capacity_effects_kind_check;
ALTER TABLE billing_pilot_capacity_effects ADD CONSTRAINT billing_pilot_capacity_effects_kind_check CHECK (
  (meter='intelligence.competitors' AND producer='intelligence' AND domain_operation IN ('intelligence.competitor.create','intelligence.competitor.archive','intelligence.competitor.restore'))
  OR (meter='planning.campaigns' AND producer='planning' AND domain_operation IN ('planning.campaign.create','planning.campaign.archive','planning.campaign.restore'))
  OR (meter='advertising.campaigns' AND producer='advertising' AND domain_operation IN ('advertising.campaign.create','advertising.campaign.archive','advertising.campaign.restore'))
  OR (meter='publishing.connections' AND producer='publishing' AND domain_operation IN ('publishing.connection.attach','publishing.connection.restore','publishing.connection.fail','publishing.connection.refresh','publishing.connection.disconnect'))
);
ALTER TABLE billing_pilot_capacity_effects DROP CONSTRAINT billing_pilot_capacity_effects_domain_effect_check;
ALTER TABLE billing_pilot_capacity_effects ADD CONSTRAINT billing_pilot_capacity_effects_domain_effect_check CHECK (
  (effect='create' AND domain_operation IN ('intelligence.competitor.create','planning.campaign.create','advertising.campaign.create','publishing.connection.attach'))
  OR (effect='restore' AND domain_operation IN ('intelligence.competitor.restore','planning.campaign.restore','advertising.campaign.restore','publishing.connection.restore'))
  OR (effect='archive' AND domain_operation IN ('intelligence.competitor.archive','planning.campaign.archive','advertising.campaign.archive','publishing.connection.disconnect'))
  OR (effect='fail' AND domain_operation='publishing.connection.fail') OR (effect='refresh' AND domain_operation='publishing.connection.refresh')
);
ALTER TABLE billing_pilot_capacity_effects DROP CONSTRAINT billing_pilot_capacity_effects_generation_effect_unique;
CREATE UNIQUE INDEX billing_pilot_capacity_terminal_effect_uq ON billing_pilot_capacity_effects(allocation_id,generation,effect) WHERE effect<>'refresh';
ALTER TABLE billing_pilot_capacity_request_bindings DROP CONSTRAINT billing_pilot_capacity_request_bindings_domain_check;
ALTER TABLE billing_pilot_capacity_request_bindings ADD CONSTRAINT billing_pilot_capacity_request_bindings_domain_check CHECK (
  domain_operation IN ('intelligence.competitor.create','intelligence.competitor.archive','intelligence.competitor.restore','planning.campaign.create','planning.campaign.archive','planning.campaign.restore','advertising.campaign.create','advertising.campaign.archive','advertising.campaign.restore','publishing.connection.attach','publishing.connection.restore','publishing.connection.fail','publishing.connection.refresh','publishing.connection.disconnect')
);

CREATE FUNCTION public.billing_pilot_validate_publishing_effect()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r publishing_pilot_connection_results%ROWTYPE;
  allocation billing_pilot_resource_allocations%ROWTYPE;
  generation_row billing_pilot_allocation_generations%ROWTYPE;
  prior billing_pilot_capacity_effects%ROWTYPE;
BEGIN
  -- The executable factory acquires this prefix before producer writes. Schema
  -- validation rechecks exact persisted facts, never an asserted authority tag.
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  PERFORM id FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  PERFORM meter FROM billing_pilot_usage WHERE grant_id=NEW.grant_id AND workspace_id=NEW.workspace_id ORDER BY meter FOR UPDATE;
  SELECT * INTO allocation FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id FOR UPDATE;
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation FOR UPDATE;
  SELECT * INTO r FROM publishing_pilot_connection_results WHERE id::text=NEW.evidence_revision;
  IF NEW.meter<>'publishing.connections' OR NEW.producer<>'publishing'
    OR allocation.workspace_id IS DISTINCT FROM NEW.workspace_id OR allocation.grant_id IS DISTINCT FROM NEW.grant_id
    OR allocation.meter IS DISTINCT FROM NEW.meter OR allocation.producer IS DISTINCT FROM NEW.producer
    OR allocation.resource_kind IS DISTINCT FROM 'publishing_connection' OR allocation.current_generation IS DISTINCT FROM NEW.generation
    OR generation_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR generation_row.grant_id IS DISTINCT FROM NEW.grant_id
    OR generation_row.meter IS DISTINCT FROM NEW.meter OR generation_row.quantity IS DISTINCT FROM 1::bigint
    OR generation_row.state IS DISTINCT FROM NEW.before_state
    OR r.id IS NULL OR r.effect_id IS DISTINCT FROM NEW.id OR r.kind='refresh_failed'
    OR r.workspace_id IS DISTINCT FROM NEW.workspace_id OR r.grant_id IS DISTINCT FROM NEW.grant_id
    OR r.allocation_id IS DISTINCT FROM NEW.allocation_id OR r.generation IS DISTINCT FROM NEW.generation
    OR r.connection_id IS DISTINCT FROM allocation.resource_id OR r.operation_id IS DISTINCT FROM NEW.operation_id
    OR r.actor_id IS DISTINCT FROM NEW.actor_id OR r.audit_id IS DISTINCT FROM NEW.audit_id
    OR r.request_key IS DISTINCT FROM NEW.request_key OR r.request_digest IS DISTINCT FROM NEW.request_digest
    OR r.intent_hash IS DISTINCT FROM NEW.intent_hash OR r.result_hash IS DISTINCT FROM NEW.result_hash
    OR public.publishing_pilot_result_hash(r) IS DISTINCT FROM NEW.result_hash
    OR NEW.current_resource_version IS DISTINCT FROM coalesce(r.account_revision,r.flow_revision)
    OR NEW.domain_operation IS DISTINCT FROM 'publishing.connection.'||r.kind THEN
    RAISE EXCEPTION 'Publishing capacity effect lacks exact original producer proof' USING ERRCODE='23514';
  END IF;
  IF (r.kind='attach' AND (NEW.effect<>'create' OR NEW.previous_resource_version IS NOT NULL OR generation_row.current_effect_id IS NOT NULL))
    OR (r.kind='restore' AND (NEW.effect<>'restore' OR NEW.previous_resource_version IS DISTINCT FROM r.previous_account_revision OR generation_row.current_effect_id IS NOT NULL OR NEW.generation<2))
    OR (r.kind='fail' AND (NEW.effect<>'fail' OR NEW.previous_resource_version IS NOT NULL OR generation_row.current_effect_id IS NOT NULL))
    OR (r.kind='refresh' AND (NEW.effect<>'refresh' OR NEW.previous_resource_version IS DISTINCT FROM r.previous_account_revision))
    OR (r.kind='disconnect' AND (NEW.effect<>'archive' OR NEW.previous_resource_version IS DISTINCT FROM r.previous_account_revision)) THEN
    RAISE EXCEPTION 'Publishing capacity effect does not represent its closed transition' USING ERRCODE='23514';
  END IF;
  IF generation_row.current_effect_id IS NOT NULL THEN
    SELECT * INTO prior FROM billing_pilot_capacity_effects WHERE id=generation_row.current_effect_id;
    IF prior.allocation_id IS DISTINCT FROM NEW.allocation_id OR prior.generation IS DISTINCT FROM NEW.generation
       OR prior.workspace_id IS DISTINCT FROM NEW.workspace_id OR prior.grant_id IS DISTINCT FROM NEW.grant_id
       OR prior.meter IS DISTINCT FROM NEW.meter OR prior.after_state IS DISTINCT FROM 'used'
       OR prior.current_resource_version>NEW.previous_resource_version THEN
      RAISE EXCEPTION 'Publishing capacity transition changed its immutable predecessor' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.before_state='used' AND generation_row.backing<>'opening_capacity' THEN
    RAISE EXCEPTION 'Publishing used slot has no original attachment or opening provenance' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER billing_pilot_capacity_effects_insert_guard ON billing_pilot_capacity_effects;
CREATE TRIGGER billing_pilot_capacity_effects_insert_guard BEFORE INSERT ON billing_pilot_capacity_effects
FOR EACH ROW WHEN (NEW.meter<>'publishing.connections') EXECUTE FUNCTION public.billing_pilot_validate_capacity_effect();
CREATE TRIGGER billing_pilot_publishing_effect_guard BEFORE INSERT ON billing_pilot_capacity_effects
FOR EACH ROW WHEN (NEW.meter='publishing.connections') EXECUTE FUNCTION public.billing_pilot_validate_publishing_effect();

CREATE FUNCTION public.billing_pilot_guard_publishing_generation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e billing_pilot_capacity_effects%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Publishing pilot generations are permanent' USING ERRCODE='55000'; END IF;
  IF (to_jsonb(NEW)-ARRAY['state','row_version','current_effect_id']) IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['state','row_version','current_effect_id'])
     OR NEW.row_version<>OLD.row_version+1 OR NEW.current_effect_id IS NULL THEN
    RAISE EXCEPTION 'Publishing generation provenance requires one exact successor' USING ERRCODE='55000';
  END IF;
  SELECT * INTO e FROM billing_pilot_capacity_effects WHERE id=NEW.current_effect_id;
  IF e.allocation_id IS DISTINCT FROM NEW.allocation_id OR e.generation IS DISTINCT FROM NEW.generation
     OR e.workspace_id IS DISTINCT FROM NEW.workspace_id OR e.grant_id IS DISTINCT FROM NEW.grant_id
     OR e.meter IS DISTINCT FROM NEW.meter OR e.before_state IS DISTINCT FROM OLD.state OR e.after_state IS DISTINCT FROM NEW.state
     OR NOT ((OLD.state='held' AND NEW.state IN ('used','released')) OR (OLD.state='used' AND NEW.state IN ('used','released')))
     OR (NEW.state=OLD.state AND e.effect<>'refresh') THEN
    RAISE EXCEPTION 'Publishing generation transition lacks its exact effect' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER billing_pilot_allocation_generations_guard ON billing_pilot_allocation_generations;
CREATE TRIGGER billing_pilot_allocation_generations_guard BEFORE UPDATE OR DELETE ON billing_pilot_allocation_generations
FOR EACH ROW WHEN (OLD.meter<>'publishing.connections') EXECUTE FUNCTION public.billing_pilot_guard_allocation_generation();
CREATE TRIGGER billing_pilot_publishing_generation_guard BEFORE UPDATE OR DELETE ON billing_pilot_allocation_generations
FOR EACH ROW WHEN (OLD.meter='publishing.connections') EXECUTE FUNCTION public.billing_pilot_guard_publishing_generation();

CREATE FUNCTION public.billing_pilot_validate_publishing_binding()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e billing_pilot_capacity_effects%ROWTYPE; r publishing_pilot_connection_results%ROWTYPE;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Publishing pilot request bindings are permanent' USING ERRCODE='55000'; END IF;
  SELECT * INTO e FROM billing_pilot_capacity_effects WHERE id=NEW.effect_id;
  SELECT * INTO r FROM publishing_pilot_connection_results WHERE effect_id=e.id;
  IF NEW.state<>'committed' OR e.meter IS DISTINCT FROM 'publishing.connections'
     OR e.workspace_id IS DISTINCT FROM NEW.workspace_id OR e.grant_id IS DISTINCT FROM NEW.grant_id
     OR e.actor_id IS DISTINCT FROM NEW.actor_id OR e.domain_operation IS DISTINCT FROM NEW.domain_operation
     OR e.request_key IS DISTINCT FROM NEW.request_key OR e.request_digest IS DISTINCT FROM NEW.request_digest
     OR e.operation_id IS DISTINCT FROM NEW.operation_id OR e.audit_id IS DISTINCT FROM NEW.audit_id
     OR e.allocation_id IS DISTINCT FROM NEW.allocation_id OR e.generation IS DISTINCT FROM NEW.generation
     OR r.connection_id IS DISTINCT FROM NEW.resource_id OR r.id IS NULL THEN
    RAISE EXCEPTION 'Publishing request binding does not match its permanent producer result' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER billing_pilot_capacity_request_bindings_guard ON billing_pilot_capacity_request_bindings;
CREATE TRIGGER billing_pilot_capacity_request_bindings_guard BEFORE INSERT OR UPDATE ON billing_pilot_capacity_request_bindings
FOR EACH ROW WHEN (NEW.domain_operation NOT LIKE 'publishing.connection.%') EXECUTE FUNCTION public.billing_pilot_validate_request_binding();
CREATE TRIGGER billing_pilot_capacity_request_binding_delete BEFORE DELETE ON billing_pilot_capacity_request_bindings
FOR EACH ROW WHEN (OLD.domain_operation NOT LIKE 'publishing.connection.%') EXECUTE FUNCTION public.billing_pilot_validate_request_binding();
CREATE TRIGGER billing_pilot_publishing_request_guard BEFORE INSERT OR UPDATE ON billing_pilot_capacity_request_bindings
FOR EACH ROW WHEN (NEW.domain_operation LIKE 'publishing.connection.%') EXECUTE FUNCTION public.billing_pilot_validate_publishing_binding();
CREATE TRIGGER billing_pilot_publishing_request_delete BEFORE DELETE ON billing_pilot_capacity_request_bindings
FOR EACH ROW WHEN (OLD.domain_operation LIKE 'publishing.connection.%') EXECUTE FUNCTION public.billing_pilot_validate_publishing_binding();

CREATE UNIQUE INDEX billing_pilot_publishing_recovery_operation_uq ON billing_pilot_opening_headers(workspace_id,(provenance->>'operation_id'))
  WHERE provenance->>'protocol'='mvp-current-publishing-connections-v1';

CREATE FUNCTION public.billing_pilot_is_publishing_opening(header_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT provenance->>'protocol'='mvp-current-publishing-connections-v1' FROM billing_pilot_opening_headers WHERE id=header_id),false)
$$;

CREATE FUNCTION public.billing_pilot_publishing_observation(source_kind text,source_id uuid,workspace uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE s jsonb; result_id uuid; account_exists boolean; classification text; used_lower text := '0'; held_lower text := '0'; resource_id uuid;
BEGIN
  IF source_kind='publishing_account' THEN
    SELECT to_jsonb(a) INTO s FROM publishing_accounts a WHERE a.workspace_id=workspace AND a.id=source_id;
    resource_id:=source_id;
    IF s->>'status' IN ('connected','reconnect_required') THEN classification:='used'; used_lower:='1';
    ELSE
      SELECT r.id INTO result_id FROM publishing_pilot_connection_results r LEFT JOIN publishing_credential_vault v ON v.id=r.previous_credential_id AND v.workspace_id=r.workspace_id
      WHERE r.workspace_id=workspace AND r.connection_id=source_id AND r.kind='disconnect' AND r.account_revision=(s->>'revision')::bigint AND (r.previous_credential_id IS NULL OR v.revoked_at IS NOT NULL) AND r.result_hash=public.publishing_pilot_result_hash(r);
      classification:=CASE WHEN result_id IS NULL THEN 'unresolved' ELSE 'released' END;
    END IF;
  ELSIF source_kind='publishing_oauth_flow' THEN
    SELECT to_jsonb(f) INTO s FROM publishing_connections_oauth f WHERE f.workspace_id=workspace AND f.id=source_id;
    resource_id:=(s->>'reservation_key')::uuid;
    SELECT EXISTS(SELECT 1 FROM publishing_accounts a WHERE a.workspace_id=workspace AND a.id=resource_id AND a.status IN ('connected','reconnect_required')) INTO account_exists;
    IF s->>'status' IN ('pending','exchanging','exchange_unknown','selecting') THEN
      IF s->>'pilot_mode'='refresh' THEN
        classification:=CASE WHEN account_exists THEN 'represented' ELSE 'unresolved' END;
        IF NOT account_exists THEN held_lower:='1'; END IF;
      ELSE classification:='held'; held_lower:='1'; END IF;
    ELSIF s->>'status'='complete' THEN
      SELECT EXISTS(SELECT 1 FROM publishing_accounts a WHERE a.workspace_id=workspace AND a.id=resource_id) INTO account_exists;
      classification:=CASE WHEN account_exists THEN 'represented' ELSE 'unresolved' END;
    ELSE
      SELECT r.id INTO result_id FROM publishing_pilot_connection_results r WHERE r.workspace_id=workspace AND r.id=(s->>'pilot_terminal_result_id')::uuid AND r.flow_id=source_id AND r.kind IN ('fail','refresh_failed') AND r.flow_revision=(s->>'revision')::bigint AND r.result_hash=public.publishing_pilot_result_hash(r);
      classification:=CASE WHEN result_id IS NULL THEN 'unresolved' ELSE 'released' END;
      IF result_id IS NULL THEN held_lower:='1'; END IF;
    END IF;
  ELSE RAISE EXCEPTION 'Publishing opening source stage is invalid' USING ERRCODE='23514'; END IF;
  IF s IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('source_fingerprint',encode(digest(convert_to(s::text,'UTF8'),'sha256'),'hex'),'source_version',coalesce(s->>'revision','1'),'resource_id',resource_id,'classification',classification,'used_lower',used_lower,'held_lower',held_lower,'closure_result_id',result_id);
END; $$;

CREATE FUNCTION public.billing_pilot_validate_publishing_opening_header()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE g billing_pilot_grants%ROWTYPE; prior billing_pilot_opening_headers%ROWTYPE; u billing_pilot_usage%ROWTYPE; a identity_audit_events%ROWTYPE;
BEGIN
  IF NEW.creation_transaction_id IS DISTINCT FROM txid_current() OR NEW.captured_at<NEW.cutover_at OR NEW.captured_at>clock_timestamp() THEN
    RAISE EXCEPTION 'Publishing recovery capture or transaction provenance is invalid' USING ERRCODE='23514';
  END IF;
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id AND owner_user_id=NEW.issuer_actor_id FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=NEW.workspace_id AND user_id=NEW.issuer_actor_id) THEN
    RAISE EXCEPTION 'Publishing recovery requires the current workspace owner' USING ERRCODE='23514';
  END IF;
  SELECT * INTO g FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO prior FROM billing_pilot_opening_headers WHERE grant_id=NEW.grant_id ORDER BY sequence DESC LIMIT 1;
  SELECT * INTO u FROM billing_pilot_usage WHERE grant_id=NEW.grant_id AND workspace_id=NEW.workspace_id AND meter='publishing.connections' FOR UPDATE;
  SELECT * INTO a FROM identity_audit_events WHERE id=NEW.audit_id;
  IF g.id IS NULL OR g.state<>'active' OR g.policy_version IS DISTINCT FROM NEW.policy_version OR g.policy_hash IS DISTINCT FROM NEW.policy_hash
    OR prior.id IS NULL OR NEW.predecessor_id IS DISTINCT FROM prior.id OR NEW.sequence IS DISTINCT FROM prior.sequence+1
    OR NEW.cutover_at IS DISTINCT FROM g.created_at OR NEW.cutover_at IS DISTINCT FROM prior.cutover_at OR NEW.source_kind<>'reconciliation'
    OR NEW.recovery_operation_id IS NOT NULL OR u.totals_state IS DISTINCT FROM 'unavailable'
    OR NEW.collector_version IS DISTINCT FROM 'publishing.connections.current.v1'
    OR jsonb_typeof(NEW.provenance) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(NEW.provenance))<>9
    OR NOT(NEW.provenance ?& ARRAY['protocol','operation_id','disclosure_version','expected_snapshot_sequence','session_hash','session_key_id','collector_id','collector_source_hash','stage_manifests'])
    OR NEW.provenance->>'protocol' IS DISTINCT FROM 'mvp-current-publishing-connections-v1'
    OR (NEW.provenance->>'operation_id') IS NULL OR (NEW.provenance->>'operation_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    OR NEW.provenance->>'disclosure_version' IS DISTINCT FROM 'current-publishing-connections-v1'
    OR NEW.provenance->>'expected_snapshot_sequence' IS DISTINCT FROM u.opening_meter_sequence::text
    OR (NEW.provenance->>'session_hash') IS NULL OR (NEW.provenance->>'session_key_id') IS NULL OR (NEW.provenance->>'session_hash') !~ '^[0-9a-f]{64}$' OR (NEW.provenance->>'session_key_id') !~ '^[A-Za-z0-9._-]{1,64}$'
    OR NEW.provenance->>'collector_id' IS DISTINCT FROM NEW.collector_version OR NEW.provenance->>'collector_source_hash' IS DISTINCT FROM NEW.collector_source_hash
    OR jsonb_typeof(NEW.provenance->'stage_manifests') IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.provenance->'stage_manifests')<>2
    OR a.id IS NULL OR a.workspace_id IS DISTINCT FROM NEW.workspace_id OR a.actor_user_id IS DISTINCT FROM NEW.issuer_actor_id OR a.actor_kind<>'user'
    OR a.action IS DISTINCT FROM 'billing.pilot.opening_recorded' OR a.target_type IS DISTINCT FROM 'pilot_grant' OR a.target_id IS DISTINCT FROM NEW.grant_id::text
    OR a.metadata IS DISTINCT FROM jsonb_build_object('sequence',NEW.sequence,'opening_id',NEW.id) THEN
    RAISE EXCEPTION 'Publishing recovery header lacks exact owner, policy, predecessor, disclosure or audit' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER billing_pilot_opening_headers_insert_guard ON billing_pilot_opening_headers;
CREATE TRIGGER billing_pilot_opening_headers_insert_guard BEFORE INSERT ON billing_pilot_opening_headers FOR EACH ROW
  WHEN (NEW.provenance->>'protocol' IS DISTINCT FROM 'mvp-current-publishing-connections-v1') EXECUTE FUNCTION public.billing_pilot_validate_opening_header();
CREATE TRIGGER billing_pilot_publishing_opening_header_guard BEFORE INSERT ON billing_pilot_opening_headers FOR EACH ROW
  WHEN (NEW.provenance->>'protocol'='mvp-current-publishing-connections-v1') EXECUTE FUNCTION public.billing_pilot_validate_publishing_opening_header();

CREATE FUNCTION public.billing_pilot_validate_publishing_opening_entry()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE observed jsonb; expected_backing jsonb; expected_class text;
BEGIN
  SELECT public.billing_pilot_publishing_observation(NEW.source_kind,NEW.source_id,NEW.workspace_id) INTO observed;
  expected_class:=CASE WHEN observed->>'classification'='represented' THEN 'released' ELSE observed->>'classification' END;
  expected_backing:=jsonb_build_object('protocol','mvp-opening-backing-v1','kind','current_inventory','reason',CASE WHEN expected_class='unresolved' THEN 'reconciliation_required' ELSE NULL END,
    'allocation_id',NULL,'generation',NULL,'reservation_id',NULL,'reservation_operation_id',NULL,'reservation_line_version',NULL,'opening_header_id',NULL,'opening_entry_ordinal',NULL,'opening_audit_id',NULL,'current_effect_id',NULL,'effect_operation_id',NULL,'effect_audit_id',NULL,'request_binding_id',NULL,'domain_receipt_id',observed->'closure_result_id','domain_operation_id',NULL,'domain_audit_id',NULL,'resource_version',observed->>'source_version','backing_state',expected_class,'backing_quantity',CASE WHEN expected_class='unresolved' THEN NULL ELSE '1' END);
  IF observed IS NULL OR NEW.meter<>'publishing.connections' OR NEW.resource_kind IS DISTINCT FROM 'publishing_connection'
    OR NEW.resource_id::text IS DISTINCT FROM observed->>'resource_id' OR NEW.source_version IS DISTINCT FROM observed->>'source_version'
    OR NEW.source_fingerprint IS DISTINCT FROM observed->>'source_fingerprint' OR NEW.classification IS DISTINCT FROM expected_class
    OR NEW.quantity IS DISTINCT FROM (CASE WHEN expected_class='unresolved' THEN NULL::bigint ELSE 1::bigint END)
    OR NEW.known_used_lower_bound IS DISTINCT FROM (observed->>'used_lower')::bigint OR NEW.known_held_lower_bound IS DISTINCT FROM (observed->>'held_lower')::bigint
    OR NEW.backing_provenance IS DISTINCT FROM expected_backing
    OR NOT EXISTS(SELECT 1 FROM billing_pilot_opening_headers WHERE id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND creation_transaction_id=txid_current()) THEN
    RAISE EXCEPTION 'Publishing opening entry does not match the exact current producer source' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER billing_pilot_opening_entries_insert_guard ON billing_pilot_opening_entries;
CREATE TRIGGER billing_pilot_opening_entries_insert_guard BEFORE INSERT ON billing_pilot_opening_entries FOR EACH ROW
  WHEN (NOT public.billing_pilot_is_publishing_opening(NEW.header_id)) EXECUTE FUNCTION public.billing_pilot_validate_opening_entry();
CREATE TRIGGER billing_pilot_publishing_opening_entry_guard BEFORE INSERT ON billing_pilot_opening_entries FOR EACH ROW
  WHEN (public.billing_pilot_is_publishing_opening(NEW.header_id)) EXECUTE FUNCTION public.billing_pilot_validate_publishing_opening_entry();

CREATE FUNCTION public.billing_pilot_check_publishing_opening_complete()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; h billing_pilot_opening_headers%ROWTYPE; s billing_pilot_opening_meter_snapshots%ROWTYPE; stage jsonb; stage_name text; stage_index integer:=0; n integer; used_total bigint; held_total bigint;
BEGIN
  IF TG_TABLE_NAME='billing_pilot_opening_headers' THEN target:=NEW.id; ELSE target:=NEW.header_id; END IF;
  SELECT * INTO h FROM billing_pilot_opening_headers WHERE id=target;
  SELECT * INTO s FROM billing_pilot_opening_meter_snapshots WHERE header_id=target AND meter='publishing.connections';
  IF s.header_id IS NULL OR (SELECT count(*) FROM billing_pilot_opening_meter_snapshots WHERE header_id=target)<>1 OR s.collector_version IS DISTINCT FROM h.collector_version THEN
    RAISE EXCEPTION 'Publishing recovery requires exactly its one meter snapshot' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='billing_pilot_opening_entries' THEN
    IF NEW.entry_ordinal<s.entry_count-1 THEN RETURN NULL; END IF;
  END IF;
  FOR stage IN SELECT value FROM jsonb_array_elements(h.provenance->'stage_manifests') LOOP
    stage_name:=CASE stage_index WHEN 0 THEN 'publishing_account' ELSE 'publishing_oauth_flow' END;
    IF stage_name='publishing_account' THEN SELECT count(*) INTO n FROM publishing_accounts WHERE workspace_id=h.workspace_id;
    ELSE SELECT count(*) INTO n FROM publishing_connections_oauth WHERE workspace_id=h.workspace_id; END IF;
    IF jsonb_typeof(stage) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(stage))<>5
      OR NOT(stage ?& ARRAY['sourceKind','entryCount','firstSourceId','lastSourceId','exhausted'])
      OR stage->>'sourceKind' IS DISTINCT FROM stage_name OR stage->'exhausted' IS DISTINCT FROM 'true'::jsonb
      OR (stage->>'entryCount')::integer IS DISTINCT FROM n OR n IS DISTINCT FROM (SELECT count(*)::integer FROM billing_pilot_opening_entries WHERE header_id=target AND source_kind=stage_name)
      OR stage->>'firstSourceId' IS DISTINCT FROM (SELECT min(source_id::text) FROM billing_pilot_opening_entries WHERE header_id=target AND source_kind=stage_name)
      OR stage->>'lastSourceId' IS DISTINCT FROM (SELECT max(source_id::text) FROM billing_pilot_opening_entries WHERE header_id=target AND source_kind=stage_name) THEN
      RAISE EXCEPTION 'Publishing recovery did not exhaust both exact source stages' USING ERRCODE='23514';
    END IF;
    stage_index:=stage_index+1;
  END LOOP;
  SELECT count(*)::integer,coalesce(sum(known_used_lower_bound),0),coalesce(sum(known_held_lower_bound),0) INTO n,used_total,held_total FROM billing_pilot_opening_entries WHERE header_id=target;
  IF n<>s.entry_count OR n>10000 OR (n>0 AND ((SELECT min(entry_ordinal) FROM billing_pilot_opening_entries WHERE header_id=target)<>0 OR (SELECT max(entry_ordinal) FROM billing_pilot_opening_entries WHERE header_id=target)<>n-1))
    OR s.entry_hash IS DISTINCT FROM public.billing_pilot_entry_manifest_hash(target,'publishing.connections')
    OR s.source_summary_hash IS DISTINCT FROM public.billing_pilot_source_summary_hash(target,'publishing.connections')
    OR h.inventory_hash IS DISTINCT FROM public.billing_pilot_inventory_manifest_hash(target)
    OR s.known_used_lower_bound IS DISTINCT FROM used_total OR s.known_held_lower_bound IS DISTINCT FROM held_total
    OR s.totals_state IS DISTINCT FROM (CASE WHEN EXISTS(SELECT 1 FROM billing_pilot_opening_entries WHERE header_id=target AND classification='unresolved') THEN 'unavailable' ELSE 'verified' END)
    OR (s.totals_state='verified' AND (s.used IS DISTINCT FROM used_total OR s.held IS DISTINCT FROM held_total OR s.reason IS NOT NULL))
    OR (s.totals_state='unavailable' AND (s.used IS NOT NULL OR s.held IS NOT NULL OR s.reason IS DISTINCT FROM 'reconciliation_required'))
    OR EXISTS(SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=target AND (e.meter<>'publishing.connections' OR e.backing_hash IS DISTINCT FROM public.billing_pilot_entry_backing_hash(e)
      OR e.source_fingerprint IS DISTINCT FROM public.billing_pilot_publishing_observation(e.source_kind,e.source_id,e.workspace_id)->>'source_fingerprint'
      OR e.source_version IS DISTINCT FROM public.billing_pilot_publishing_observation(e.source_kind,e.source_id,e.workspace_id)->>'source_version'))
    OR EXISTS(SELECT 1 FROM billing_pilot_opening_entries e JOIN billing_pilot_opening_entries e2 ON e.header_id=e2.header_id AND e.resource_id=e2.resource_id AND e.entry_ordinal<e2.entry_ordinal WHERE e.header_id=target AND e.known_lower_bound>0 AND e2.known_lower_bound>0)
    OR EXISTS(SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=target AND e.classification IN ('used','held') AND NOT EXISTS(
      SELECT 1 FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation
      WHERE a.workspace_id=h.workspace_id AND a.grant_id=h.grant_id AND a.meter='publishing.connections' AND a.producer='publishing' AND a.resource_kind='publishing_connection' AND a.resource_id=e.resource_id AND g.state=e.classification AND g.quantity=1))
    OR EXISTS(SELECT 1 FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation WHERE a.workspace_id=h.workspace_id AND a.grant_id=h.grant_id AND a.meter='publishing.connections' AND g.state IN ('used','held') AND NOT EXISTS(
      SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=target AND e.resource_id=a.resource_id AND e.classification=g.state))
    OR NOT EXISTS(SELECT 1 FROM billing_pilot_usage u WHERE u.workspace_id=h.workspace_id AND u.grant_id=h.grant_id AND u.meter='publishing.connections' AND u.opening_header_id=target AND u.opening_meter_sequence=h.sequence AND u.totals_state=s.totals_state AND u.used IS NOT DISTINCT FROM s.used AND u.held IS NOT DISTINCT FROM s.held AND u.known_used_lower_bound=s.known_used_lower_bound AND u.known_held_lower_bound=s.known_held_lower_bound AND u.unavailable_reason IS NOT DISTINCT FROM s.reason) THEN
    RAISE EXCEPTION 'Publishing recovery manifest, immutable hashes, allocations or projection are incomplete' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END; $$;
DROP TRIGGER billing_pilot_opening_snapshot_complete ON billing_pilot_opening_meter_snapshots;
DROP TRIGGER billing_pilot_opening_header_complete ON billing_pilot_opening_headers;
DROP TRIGGER billing_pilot_opening_entry_manifest_complete ON billing_pilot_opening_entries;
CREATE CONSTRAINT TRIGGER billing_pilot_opening_snapshot_complete AFTER INSERT ON billing_pilot_opening_meter_snapshots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NOT public.billing_pilot_is_publishing_opening(NEW.header_id)) EXECUTE FUNCTION public.billing_pilot_check_opening_snapshot_completeness();
CREATE CONSTRAINT TRIGGER billing_pilot_opening_header_complete AFTER INSERT ON billing_pilot_opening_headers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.provenance->>'protocol' IS DISTINCT FROM 'mvp-current-publishing-connections-v1') EXECUTE FUNCTION public.billing_pilot_check_opening_snapshot_completeness();
CREATE CONSTRAINT TRIGGER billing_pilot_opening_entry_manifest_complete AFTER INSERT ON billing_pilot_opening_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NOT public.billing_pilot_is_publishing_opening(NEW.header_id)) EXECUTE FUNCTION public.billing_pilot_check_opening_snapshot_completeness();
CREATE CONSTRAINT TRIGGER billing_pilot_publishing_opening_snapshot_complete AFTER INSERT ON billing_pilot_opening_meter_snapshots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (public.billing_pilot_is_publishing_opening(NEW.header_id)) EXECUTE FUNCTION public.billing_pilot_check_publishing_opening_complete();
CREATE CONSTRAINT TRIGGER billing_pilot_publishing_opening_header_complete AFTER INSERT ON billing_pilot_opening_headers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.provenance->>'protocol'='mvp-current-publishing-connections-v1') EXECUTE FUNCTION public.billing_pilot_check_publishing_opening_complete();
CREATE CONSTRAINT TRIGGER billing_pilot_publishing_opening_entry_complete AFTER INSERT ON billing_pilot_opening_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (public.billing_pilot_is_publishing_opening(NEW.header_id)) EXECUTE FUNCTION public.billing_pilot_check_publishing_opening_complete();
