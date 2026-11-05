-- Content-free commitments over immutable persisted facts. Hashes alone confer
-- no authority: full family/birth checks and the registered verifier are required.
CREATE FUNCTION public.intelligence_research_finality_hash(f public.intelligence_research_finalities)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(digest(public.intelligence_research_canonical_json(jsonb_build_object(
    'protocol','research-child-finality/v1',
    'workspaceId',f.workspace_id::text,'jobId',f.job_id::text,'childOrdinal',f.child_ordinal,
    'terminalId',f.terminal_id::text,'terminalKind',f.terminal_kind,
    'dispatchId',f.dispatch_id::text,'reasonCode',f.reason_code,'adapterProtocol',f.adapter_protocol,
    'producerVersion',f.producer_version,'reconciliationEpoch',f.reconciliation_epoch,
    'deliveries',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'deliveryId',d.delivery_id::text,'batchId',d.batch_id::text,
      'evidenceId',d.evidence_id::text,'revision',d.revision,
      'targetType',d.target_type,'targetId',d.target_id::text,'targetVersion',d.target_version,
      'usabilityProtocol',d.usability_protocol,'producerVersion',d.producer_version
    ) ORDER BY d.delivery_id)
    FROM public.intelligence_research_deliveries d
    WHERE d.workspace_id=f.workspace_id AND d.job_id=f.job_id AND d.child_ordinal=f.child_ordinal),'[]'::jsonb)
  )),'sha256'),'hex');
$$;

CREATE FUNCTION public.intelligence_research_aggregate_hash(a public.intelligence_research_aggregates)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(digest(public.intelligence_research_canonical_json(jsonb_build_object(
    'protocol','research-aggregate/v1',
    'workspaceId',a.workspace_id::text,'jobId',a.job_id::text,
    'reservationId',o.reservation_id::text,'grantId',o.grant_id::text,'planHash',o.plan_hash,
    'policyHash',o.policy_hash,'intentHash',o.intent_hash,
    'revisionId',a.revision_id::text,'producerVersion',a.producer_version,
    'reconciliationEpoch',a.reconciliation_epoch,'decision',a.decision,
    'children',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'childOrdinal',f.child_ordinal,'terminalId',f.terminal_id::text,'outcomeHash',f.outcome_hash
    ) ORDER BY f.child_ordinal)
    FROM public.intelligence_research_finalities f
    WHERE f.workspace_id=a.workspace_id AND f.job_id=a.job_id),'[]'::jsonb)
  )),'sha256'),'hex')
  FROM public.intelligence_pilot_research_operations o
  WHERE o.workspace_id=a.workspace_id AND o.job_id=a.job_id;
$$;

CREATE FUNCTION public.intelligence_research_billing_family_hash(a public.intelligence_research_aggregates)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(digest(public.intelligence_research_canonical_json(jsonb_build_array(jsonb_build_object(
    'meter','intelligence.research','producerVersion',a.producer_version,
    'evidenceRevision',a.revision_id::text,'resultHash',a.result_hash
  ))),'sha256'),'hex');
$$;
