import postgres from "postgres";

export type Row = Record<string, unknown>;
export interface Database {
  query<T extends Row = Row>(query: string, params?: unknown[]): Promise<T[]>;
  transaction<T>(fn: (db: Database) => Promise<T>): Promise<T>;
}

function parseJsonbText(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function normalizeJsonbParams(query: string, params: unknown[]) {
  const normalized = [...params];
  for (const match of query.matchAll(/\$(\d+)\s*::\s*jsonb\b/gi)) {
    const index = Number(match[1]) - 1;
    const value = normalized[index];
    if (typeof value !== "string") continue;
    normalized[index] = parseJsonbText(value);
  }
  return normalized;
}

export function connect(url: string) {
  const client = postgres(url, { max: 5, prepare: false });
  const adapt = (connection: Pick<typeof client, "unsafe">): Database => ({
    query: async <T extends Row>(query: string, params: unknown[] = []) =>
      [
        ...(await connection.unsafe(
          query,
          normalizeJsonbParams(query, params) as never[],
        )),
      ] as unknown as T[],
    transaction: (fn) =>
      client.begin(async (tx) => fn(adapt(tx))) as Promise<
        Awaited<ReturnType<typeof fn>>
      >,
  });
  return { db: adapt(client), close: () => client.end() };
}
export const eligibleSql = `
 SELECT p.id, p.workspace_id, p.current_revision_id AS revision_id, r.observed, r.patterns, r.model_versions, p.created_at
 FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id AND r.workspace_id=p.workspace_id AND r.post_id=p.id
 WHERE p.deleted_at IS NULL AND NOT p.suspended AND p.canonical_id IS NULL AND r.state='approved'
 AND r.patterns IS NOT NULL AND r.observed->>'completeness'='complete' AND length(r.observed->>'body')>0
 AND EXISTS (SELECT 1 FROM dataset_evidence e JOIN dataset_recordings s ON s.id=e.recording_id AND s.workspace_id=e.workspace_id WHERE e.post_id=p.id AND e.workspace_id=p.workspace_id AND s.deleted_at IS NULL)
 AND NOT EXISTS (SELECT 1 FROM dataset_evidence e JOIN dataset_recordings s ON s.id=e.recording_id AND s.workspace_id=e.workspace_id WHERE e.post_id=p.id AND e.workspace_id=p.workspace_id AND (s.deleted_at IS NOT NULL OR s.upload_state<>'ready' OR s.permissions->>'internalReview' IS DISTINCT FROM 'allowed' OR s.permissions->>'downstreamUse' IS DISTINCT FROM 'allowed'))
 AND NOT EXISTS (SELECT 1 FROM dataset_duplicates d WHERE d.workspace_id=p.workspace_id AND (d.left_id=p.id OR d.right_id=p.id) AND d.state='open')`;

export const eligibleKeywordDocumentSql =
  "to_tsvector('simple',coalesce(e.observed->>'author','')||' '||coalesce(e.observed->>'handle','')||' '||coalesce(e.observed->>'body','')||' '||e.patterns::text)";
