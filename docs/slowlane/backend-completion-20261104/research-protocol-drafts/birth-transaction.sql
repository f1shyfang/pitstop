-- Transaction identity is server-derived and immutable with its proof row.
CREATE FUNCTION public.intelligence_research_guard_birth_transaction()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.creation_transaction_id IS DISTINCT FROM txid_current() THEN
    RAISE EXCEPTION 'Research birth transaction identity differs' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER research_operation_birth_transaction BEFORE INSERT ON public.intelligence_pilot_research_operations
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_birth_transaction();
CREATE TRIGGER research_authorization_birth_transaction BEFORE INSERT ON public.intelligence_research_authorizations
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_birth_transaction();
CREATE TRIGGER research_delivery_birth_transaction BEFORE INSERT ON public.intelligence_research_deliveries
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_birth_transaction();

-- SET CONSTRAINTS may flush an INSERT event before the transaction ends. Every
-- subsequent relevant mutation therefore rechecks this transaction's births.
-- Older deliveries are excluded, so their legitimate erasure remains legal.
CREATE FUNCTION public.intelligence_research_recheck_transaction_births()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE data jsonb; workspaces uuid[]; target_workspace uuid; row_fact record;
BEGIN
  workspaces:=ARRAY[]::uuid[];
  IF TG_OP<>'INSERT' THEN
    data:=to_jsonb(OLD);
    workspaces:=array_append(workspaces,(data->>(CASE WHEN TG_TABLE_NAME='identity_workspaces' THEN 'id' ELSE 'workspace_id' END))::uuid);
  END IF;
  IF TG_OP<>'DELETE' THEN
    data:=to_jsonb(NEW);
    workspaces:=array_append(workspaces,(data->>(CASE WHEN TG_TABLE_NAME='identity_workspaces' THEN 'id' ELSE 'workspace_id' END))::uuid);
  END IF;
  FOR target_workspace IN SELECT DISTINCT v FROM unnest(workspaces) v WHERE v IS NOT NULL ORDER BY v LOOP
    FOR row_fact IN SELECT job_id FROM public.intelligence_pilot_research_operations WHERE workspace_id=target_workspace AND creation_transaction_id=txid_current() ORDER BY job_id LOOP
      PERFORM public.intelligence_research_assert_acceptance_birth(target_workspace,row_fact.job_id);
    END LOOP;
    FOR row_fact IN SELECT job_id,child_ordinal FROM public.intelligence_research_authorizations WHERE workspace_id=target_workspace AND creation_transaction_id=txid_current() ORDER BY job_id,child_ordinal LOOP
      PERFORM public.intelligence_research_assert_authorization_birth(target_workspace,row_fact.job_id,row_fact.child_ordinal);
    END LOOP;
    FOR row_fact IN SELECT delivery_id FROM public.intelligence_research_deliveries WHERE workspace_id=target_workspace AND creation_transaction_id=txid_current() ORDER BY job_id,child_ordinal,delivery_id LOOP
      PERFORM public.intelligence_research_assert_delivery_birth(target_workspace,row_fact.delivery_id);
    END LOOP;
  END LOOP;
  RETURN NULL;
END;
$$;
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'identity_workspaces','identity_memberships','billing_pilot_grants',
    'intelligence_research_jobs','intelligence_pilot_research_operations',
    'intelligence_competitors','intelligence_mutation_receipts',
    'intelligence_evidence','intelligence_evidence_revisions','intelligence_research_batches',
    'billing_pilot_reservations','billing_pilot_reservation_lines'
  ] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER research_transaction_births AFTER UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_recheck_transaction_births()',table_name);
  END LOOP;
END;
$$;
-- A finality INSERT can invalidate an authorization inserted earlier in this
-- same transaction even when no job/manifest/line UPDATE follows it.
CREATE CONSTRAINT TRIGGER research_finality_transaction_births AFTER INSERT ON public.intelligence_research_finalities
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_recheck_transaction_births();
