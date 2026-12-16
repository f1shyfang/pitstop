CREATE FUNCTION planning_pilot_relay_guard_cancellation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.pilot_protocol IS DISTINCT FROM 'pilot_planning_relay_v1' THEN
    RETURN NEW;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.cancel_requested_at IS NOT NULL THEN
      RAISE EXCEPTION 'planning_pilot_cancellation_requires_original' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.cancel_requested_at IS DISTINCT FROM OLD.cancel_requested_at THEN
    IF OLD.pilot_operation_id IS NULL OR OLD.cancel_requested_at IS NOT NULL
      OR NEW.cancel_requested_at IS NULL
      OR NEW.pilot_operation_id IS DISTINCT FROM OLD.pilot_operation_id
      OR NEW.state IS DISTINCT FROM OLD.state
      OR NEW.error_code IS DISTINCT FROM OLD.error_code
      OR NEW.attempt IS DISTINCT FROM OLD.attempt
      OR NEW.provider_operation_id IS DISTINCT FROM OLD.provider_operation_id
      OR NEW.lease_token IS DISTINCT FROM OLD.lease_token
      OR NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at
      OR NOT (OLD.state IN ('pending','running') OR
        (OLD.state='failed' AND OLD.error_code IS NOT DISTINCT FROM 'OUTCOME_UNKNOWN'))
      OR NOT EXISTS (
        SELECT 1 FROM identity_audit_events e
        JOIN identity_memberships m ON m.workspace_id=e.workspace_id AND m.user_id=e.actor_user_id
        WHERE e.workspace_id=OLD.workspace_id AND e.actor_kind='user'
          AND e.action='planning.request.cancellation_requested' AND e.target_type='request'
          AND e.target_id=OLD.id::text AND e.metadata=jsonb_build_object('operation_id',OLD.pilot_operation_id::text)
          AND e.xmin::text::bigint=(txid_current()%4294967296)
      ) THEN
      RAISE EXCEPTION 'planning_pilot_cancellation_audit_required' USING ERRCODE='23514';
    END IF;
  END IF;

  IF NEW.state IS DISTINCT FROM OLD.state AND NEW.state='cancelled' AND (
    NEW.cancel_requested_at IS NULL OR NEW.error_code IS NOT NULL
    OR NEW.lease_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
    OR planning_pilot_relay_original_is_released(NEW.workspace_id,NEW.pilot_operation_id,NEW.id) IS DISTINCT FROM true
  ) THEN
    RAISE EXCEPTION 'planning_pilot_cancellation_release_required' USING ERRCODE='23514';
  END IF;
  IF OLD.state='cancelled' AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'planning_pilot_cancellation_is_final' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_cancellation_guard
  BEFORE INSERT OR UPDATE OF state,cancel_requested_at ON planning_requests
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_cancellation();
