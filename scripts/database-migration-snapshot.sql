\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\if :{?schemas}
\else
  \set schemas public,drizzle
\endif

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '120s';
SET LOCAL TIME ZONE 'UTC';
SET LOCAL DateStyle = 'ISO, YMD';
SET LOCAL extra_float_digits = 3;
SET LOCAL row_security = off;

SELECT count(*) = cardinality(string_to_array(:'schemas', ',')) AS schemas_present
FROM pg_namespace
WHERE nspname = ANY(string_to_array(:'schemas', ','))
\gset
\if :schemas_present
\else
  DO $$ BEGIN RAISE EXCEPTION 'Missing requested schema; refusing an incomplete snapshot.'; END $$;
\endif

SELECT jsonb_build_object(
  'kind', 'snapshot',
  'database', current_database(),
  'server_version', current_setting('server_version'),
  'schemas', string_to_array(:'schemas', ','),
  'captured_at', transaction_timestamp()
);

SELECT jsonb_build_object(
  'kind', 'schema',
  'schema', nspname
)
FROM pg_namespace
WHERE nspname = ANY(string_to_array(:'schemas', ','))
ORDER BY nspname;

SELECT jsonb_build_object(
  'kind', 'column',
  'schema', n.nspname,
  'table', c.relname,
  'position', a.attnum,
  'name', a.attname,
  'type', format_type(a.atttypid, a.atttypmod),
  'not_null', a.attnotnull,
  'identity', a.attidentity,
  'generated', a.attgenerated,
  'default', pg_get_expr(d.adbin, d.adrelid)
)
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
WHERE n.nspname = ANY(string_to_array(:'schemas', ','))
  AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY n.nspname, c.relname, a.attnum;

SELECT jsonb_build_object(
  'kind', 'constraint',
  'schema', n.nspname,
  'table', c.relname,
  'name', k.conname,
  'definition', pg_get_constraintdef(k.oid),
  'validated', k.convalidated
)
FROM pg_constraint k
JOIN pg_class c ON c.oid = k.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = ANY(string_to_array(:'schemas', ','))
ORDER BY n.nspname, c.relname, k.conname;

SELECT jsonb_build_object(
  'kind', 'index',
  'schema', schemaname,
  'table', tablename,
  'name', indexname,
  'definition', indexdef
)
FROM pg_indexes
WHERE schemaname = ANY(string_to_array(:'schemas', ','))
ORDER BY schemaname, tablename, indexname;

SELECT format(
  'SELECT jsonb_build_object(''kind'',''table'',''schema'',%L,''table'',%L,''rows'',count(*),''checksum'',md5(coalesce(string_agg(row_hash, '''' ORDER BY row_hash),''''))) FROM (SELECT md5(to_jsonb(t)::text) AS row_hash FROM ONLY %I.%I t) rows',
  n.nspname, c.relname, n.nspname, c.relname
)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = ANY(string_to_array(:'schemas', ','))
  AND c.relkind IN ('r', 'p')
ORDER BY n.nspname, c.relname
\gexec

SELECT format(
  'SELECT jsonb_build_object(''kind'',''sequence'',''schema'',%L,''name'',%L,''last_value'',last_value,''is_called'',is_called) FROM %I.%I',
  n.nspname, c.relname, n.nspname, c.relname
)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = ANY(string_to_array(:'schemas', ',')) AND c.relkind = 'S'
ORDER BY n.nspname, c.relname
\gexec

COMMIT;
