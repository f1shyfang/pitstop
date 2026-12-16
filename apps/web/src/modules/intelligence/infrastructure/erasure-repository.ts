import "server-only";
import { sql } from "drizzle-orm";
import {
  ERASURE_PROTOCOL,
  type ErasureContent,
  type ErasureToken,
  erasureTokens,
  type IntelligenceErasurePort,
  parseErasureKeyring,
} from "../application/erasure";
import { IntelligenceError } from "../domain/errors";
import type { AppTxExecutor } from "./drizzle-repository";

async function rows<T>(
  tx: AppTxExecutor,
  statement: Parameters<AppTxExecutor["execute"]>[0],
): Promise<T[]> {
  const result = await tx.execute<T>(statement);
  return Array.isArray(result) ? result : (result.rows ?? []);
}
const unavailable = (reason: string) =>
  new IntelligenceError("unavailable", reason);
/** No configuration is read at construction: original no-content reconciliation
 * must stay available when new content admission is unavailable. */
export function createIntelligenceErasurePort(
  readKeyring: () => string | undefined = () =>
    process.env.INTELLIGENCE_ERASURE_HMAC_KEYRING,
): IntelligenceErasurePort<AppTxExecutor> {
  async function contentKeys(tx: AppTxExecutor, workspaceId: string) {
    const ring = parseErasureKeyring(readKeyring());
    const required = await rows<{ key_id: string; protocol: string }>(
      tx,
      sql`SELECT DISTINCT key_id,protocol FROM intelligence_evidence_erasures WHERE workspace_id=${workspaceId}::uuid`,
    );
    if (
      required.some(
        (row) =>
          row.protocol !== ERASURE_PROTOCOL ||
          !ring.keys.some((key) => key.id === row.key_id),
      )
    )
      throw unavailable("erasure_required_key_unavailable");
    const [history] = await rows<{ missing: boolean }>(
      tx,
      sql`SELECT EXISTS(SELECT 1 FROM intelligence_evidence e WHERE e.workspace_id=${workspaceId}::uuid AND e.redacted_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM intelligence_evidence_erasures c WHERE c.workspace_id=e.workspace_id AND c.evidence_id=e.id)) AS missing`,
    );
    if (!history || typeof history.missing !== "boolean")
      throw unavailable("erasure_history_unavailable");
    if (history.missing) throw unavailable("erasure_history_unavailable");
    return ring;
  }
  return {
    async requireContentAvailable(tx, workspaceId) {
      await contentKeys(tx, workspaceId);
    },
    async suppressedContentIndices(tx, workspaceId, content) {
      const ring = await contentKeys(tx, workspaceId);
      if (content.length > 100) throw unavailable("erasure_observation_limit");
      const grouped = content.map((item) =>
        ring.keys.flatMap((key) => erasureTokens(workspaceId, item, key)),
      );
      const all = grouped.flat();
      if (!all.length) return new Set<number>();
      const candidates = all.map((t) => ({
        key_id: t.keyId,
        token_kind: t.kind,
        provider: t.provider,
        digest: t.digest,
      }));
      const matches = await rows<{
        key_id: string;
        token_kind: string;
        provider: string;
        digest: string;
      }>(
        tx,
        sql`SELECT DISTINCT t.key_id,t.token_kind,t.provider,t.digest FROM intelligence_erasure_tombstones t
        JOIN jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb) q(key_id text,token_kind text,provider text,digest text)
          ON q.key_id=t.key_id AND q.token_kind=t.token_kind AND q.provider=t.provider AND q.digest=t.digest
        WHERE t.workspace_id=${workspaceId}::uuid`,
      );
      const matched = new Set(
        matches.map((row) =>
          JSON.stringify([
            row.key_id,
            row.token_kind,
            row.provider,
            row.digest,
          ]),
        ),
      );
      const suppressed = new Set<number>();
      grouped.forEach((tokens, index) => {
        if (
          tokens.some((t) =>
            matched.has(
              JSON.stringify([t.keyId, t.kind, t.provider, t.digest]),
            ),
          )
        )
          suppressed.add(index);
      });
      return suppressed;
    },
    async recordEvidenceErasure(tx, workspaceId, input) {
      // Further erasure needs the valid active key, not unavailable historical
      // lookup material elsewhere. No fabricated coverage for an old redaction.
      const ring = parseErasureKeyring(readKeyring());
      const [head] = await rows<{
        id: string;
        version: number;
        redacted_at: unknown;
        provider: string | null;
        provider_version: string | null;
        external_id: string | null;
      }>(
        tx,
        sql`SELECT id,version,redacted_at,provider,provider_version,external_id FROM intelligence_evidence WHERE workspace_id=${workspaceId}::uuid AND id=${input.evidenceId}::uuid FOR UPDATE`,
      );
      if (!head || head.redacted_at)
        throw new IntelligenceError("not_found", "evidence_not_found");
      if (Number(head.version) !== input.expectedVersion)
        throw new IntelligenceError("conflict", "evidence_version_conflict");
      const revisions = await rows<{
        provider: string | null;
        provider_version: string | null;
        external_id: string | null;
        excerpt: string | null;
        reference_url: string | null;
        payload: Record<string, unknown> | null;
        windowStart: string | null;
        windowEnd: string | null;
        limitations: string | null;
      }>(
        tx,
        sql`SELECT provider,provider_version,external_id,excerpt,reference_url,payload,
        to_char(window_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "windowStart",
        to_char(window_end AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "windowEnd",
        limitations FROM intelligence_evidence_revisions WHERE workspace_id=${workspaceId}::uuid AND evidence_id=${input.evidenceId}::uuid ORDER BY revision FOR UPDATE`,
      );
      const snapshots: ErasureContent[] = [
        {
          provider: head.provider,
          providerVersion: head.provider_version,
          externalId: head.external_id,
          excerpt: null,
          referenceUrl: null,
          payload: null,
        },
        ...revisions.map((row) => ({
          provider: row.provider,
          providerVersion: row.provider_version,
          externalId: row.external_id,
          excerpt: row.excerpt,
          referenceUrl: row.reference_url,
          payload: row.payload,
          windowStart: row.windowStart,
          windowEnd: row.windowEnd,
          limitations: row.limitations,
        })),
      ];
      const tokens = new Map<string, ErasureToken>();
      for (const snapshot of snapshots)
        for (const token of erasureTokens(workspaceId, snapshot, ring.active))
          tokens.set(
            JSON.stringify([
              token.kind,
              token.provider,
              token.providerVersion,
              token.digest,
            ]),
            token,
          );
      await tx.execute(
        sql`INSERT INTO intelligence_evidence_erasures(workspace_id,evidence_id,key_id,protocol,reason) VALUES(${workspaceId}::uuid,${input.evidenceId}::uuid,${ring.active.id},${ERASURE_PROTOCOL},'redacted')`,
      );
      for (const token of tokens.values())
        await tx.execute(
          sql`INSERT INTO intelligence_erasure_tombstones(workspace_id,evidence_id,key_id,token_kind,provider,provider_version,digest) VALUES(${workspaceId}::uuid,${input.evidenceId}::uuid,${token.keyId},${token.kind},${token.provider},${token.providerVersion},${token.digest})`,
        );
      return { coverageId: input.evidenceId };
    },
  };
}
