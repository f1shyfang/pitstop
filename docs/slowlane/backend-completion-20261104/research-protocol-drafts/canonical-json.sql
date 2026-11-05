CREATE FUNCTION public.intelligence_research_canonical_json(value jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE kind text; result text; number_value numeric;
BEGIN
  kind := jsonb_typeof(value);
  IF kind='object' THEN
    SELECT '{'||coalesce(string_agg(to_jsonb(e.key)::text||':'||public.intelligence_research_canonical_json(e.value),',' ORDER BY e.key COLLATE "C"),'')||'}' INTO result FROM jsonb_each(value) e;
    RETURN result;
  ELSIF kind='array' THEN
    SELECT '['||coalesce(string_agg(public.intelligence_research_canonical_json(e.value),',' ORDER BY e.ordinality),'')||']' INTO result FROM jsonb_array_elements(value) WITH ORDINALITY e(value,ordinality);
    RETURN result;
  ELSIF kind='number' THEN
    number_value := (value #>> '{}')::numeric;
    IF number_value<>trunc(number_value) OR abs(number_value)>9000000000000000 THEN RAISE EXCEPTION 'Unsafe research proof number' USING ERRCODE='23514'; END IF;
    RETURN trunc(number_value)::text;
  ELSIF kind IN ('null','boolean','string') THEN
    RETURN value::text;
  END IF;
  RAISE EXCEPTION 'Unsupported research proof value' USING ERRCODE='23514';
END;
$$;
