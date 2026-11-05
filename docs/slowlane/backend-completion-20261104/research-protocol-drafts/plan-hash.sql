CREATE FUNCTION public.intelligence_research_plan_hash(target_workspace uuid, target_job uuid)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(digest(public.intelligence_research_canonical_json(jsonb_build_object(
    'protocol','pilot_research_v1','type',j.type,'children',
    coalesce(jsonb_agg(CASE WHEN c.target_kind='source' THEN jsonb_build_object(
      'ordinal',c.child_ordinal,'provider',c.provider,'adapterProtocol',c.adapter_protocol,
      'targetKind',c.target_kind,'queryDigest',c.query_digest,'digestKeyId',c.digest_key_id,
      'requestDigest',c.request_digest
    ) ELSE jsonb_build_object(
      'ordinal',c.child_ordinal,'provider',c.provider,'adapterProtocol',c.adapter_protocol,
      'targetKind',c.target_kind,'competitorId',c.competitor_id::text,'targetVersion',c.target_version,
      'digestKeyId',c.digest_key_id,'requestDigest',c.request_digest
    ) END ORDER BY c.child_ordinal) FILTER(WHERE c.job_id IS NOT NULL),'[]'::jsonb)
  )),'sha256'),'hex')
  FROM public.intelligence_research_jobs j
  LEFT JOIN public.intelligence_research_children c ON c.workspace_id=j.workspace_id AND c.job_id=j.id
  WHERE j.workspace_id=target_workspace AND j.id=target_job
  GROUP BY j.type;
$$;
