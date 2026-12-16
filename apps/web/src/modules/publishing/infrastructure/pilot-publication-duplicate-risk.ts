import {
  type DuplicateRiskAcknowledgement,
  type DuplicateRiskWarning,
  duplicateRiskAcknowledgementSchema,
} from "../application/pilot-publication-risk-contract";
import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import type { PlacementSnapshot } from "../contracts";
import { PublishingError } from "../domain/errors";

/** Server-owned metadata. Client provider-option validation rejects this key;
 * provider adapters forward their explicit fields only. canonicalSnapshot
 * includes the canonical string, binding this consent into the review hash. */
export const DUPLICATE_RISK_METADATA_KEY = "_slowlane_duplicate_risk_v1";
const digest = z.string().regex(/^[a-f0-9]{64}$/u),
  version = z.string().regex(/^[1-9][0-9]{0,15}$/u);
const prior = z.strictObject({
  operationId: z.uuid(),
  placementId: z.uuid(),
  version,
  phaseId: z.uuid(),
  state: z.enum(["ready", "dispatched", "unknown"]),
});
const warningSchema = z.strictObject({
  protocol: z.literal("publishing_duplicate_risk_v1"),
  workspaceId: z.uuid(),
  actorId: z.uuid(),
  accountId: z.uuid(),
  video: z.strictObject({
    sha256: digest,
    bytes: z.number().int().positive().max(52_428_800),
    contentType: z.literal("video/mp4"),
  }),
  prior: z.array(prior).min(1).max(50),
});
const recordSchema = warningSchema
  .extend({ warningDigest: digest, acknowledged: z.literal(true) })
  .strict();
type WarningFacts = z.infer<typeof warningSchema>;
function warningDigest(facts: WarningFacts) {
  return createHash("sha256").update(canonicalJson(facts)).digest("hex");
}
function failure(facts: WarningFacts | null): never {
  const hash = facts ? warningDigest(facts) : undefined;
  throw new PublishingError(
    "CONFLICT",
    facts
      ? `There ${facts.prior.length === 1 ? "is 1 open delivery" : "are " + facts.prior.length + " open deliveries"} for this video and account. Starting another can publish duplicates if an earlier delivery completes. Review the warning and explicitly acknowledge this risk.`
      : "Earlier delivery state changed. Request a fresh review before scheduling.",
    {
      duplicateRisk: facts ? "required" : "changed",
      duplicateRiskCount: String(facts?.prior.length ?? 0),
      ...(hash ? { duplicateRiskDigest: hash } : {}),
    },
  );
}
async function currentWarning(
  tx: AppTx,
  current: WorkspaceContext,
  snapshot: PlacementSnapshot,
  excludePlacementId?: string,
): Promise<WarningFacts | null> {
  const executed: unknown =
    await tx.execute(sql`SELECT o.id AS "operationId",o.placement_id AS "placementId",o.version::text AS version,o.current_phase_id AS "phaseId",o.state
  FROM publishing_pilot_post_operations o JOIN publishing_placement_snapshots s ON s.workspace_id=o.workspace_id AND s.placement_id=o.placement_id AND s.revision=o.placement_revision
  WHERE o.workspace_id=${current.workspaceId}::uuid AND o.account_id=${snapshot.accountId}::uuid AND o.final_outcome_id IS NULL
   AND s.media_sha256=${snapshot.mediaSha256} AND s.media_bytes=${snapshot.mediaBytes} AND s.media_content_type=${snapshot.mediaContentType}
   AND (${excludePlacementId ?? null}::uuid IS NULL OR o.placement_id<>${excludePlacementId ?? null}::uuid)
   AND EXISTS(SELECT 1 FROM publishing_pilot_post_phases p WHERE p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.kind IN ('initialize','upload'))
  ORDER BY o.id LIMIT 51`);
  const rows = Array.isArray(executed)
    ? executed
    : ((executed as { rows?: unknown[] } | null)?.rows ?? []);
  if (!rows.length) return null;
  const parsed = warningSchema.safeParse({
    protocol: "publishing_duplicate_risk_v1",
    workspaceId: current.workspaceId,
    actorId: current.actor.userId,
    accountId: snapshot.accountId,
    video: {
      sha256: snapshot.mediaSha256,
      bytes: snapshot.mediaBytes,
      contentType: snapshot.mediaContentType,
    },
    prior: rows,
  });
  if (!parsed.success)
    throw new PublishingError(
      "CONFLICT",
      "The open-delivery inventory is unavailable. Inspect existing deliveries before scheduling.",
    );
  return parsed.data;
}
function withoutLocalRisk(snapshot: PlacementSnapshot): PlacementSnapshot {
  const options = { ...snapshot.providerOptions };
  delete options[DUPLICATE_RISK_METADATA_KEY];
  return { ...snapshot, providerOptions: options };
}
export async function prepareDuplicateRiskReview(
  tx: AppTx,
  current: WorkspaceContext,
  snapshot: PlacementSnapshot,
  ack?: DuplicateRiskAcknowledgement,
  excludePlacementId?: string,
): Promise<PlacementSnapshot> {
  const clean = withoutLocalRisk(snapshot),
    facts = await currentWarning(tx, current, clean, excludePlacementId);
  if (!facts) {
    if (ack) failure(null);
    return clean;
  }
  const parsed = duplicateRiskAcknowledgementSchema.safeParse(ack),
    hash = warningDigest(facts);
  if (!parsed.success || parsed.data.warningDigest !== hash) failure(facts);
  const record = recordSchema.parse({
    ...facts,
    warningDigest: hash,
    acknowledged: true,
  });
  return {
    ...clean,
    providerOptions: {
      ...clean.providerOptions,
      [DUPLICATE_RISK_METADATA_KEY]: canonicalJson(record),
    },
  };
}
export async function assertDuplicateRiskStillApproved(
  tx: AppTx,
  current: WorkspaceContext,
  snapshot: PlacementSnapshot,
  placementId: string,
) {
  const facts = await currentWarning(tx, current, snapshot, placementId),
    raw = snapshot.providerOptions[DUPLICATE_RISK_METADATA_KEY];
  if (!facts) {
    if (raw !== undefined) failure(null);
    return;
  }
  let parsed: ReturnType<typeof recordSchema.safeParse>;
  try {
    parsed = recordSchema.safeParse(
      typeof raw === "string" ? JSON.parse(raw) : null,
    );
  } catch {
    failure(facts);
  }
  if (
    !parsed.success ||
    parsed.data.warningDigest !== warningDigest(facts) ||
    canonicalJson(parsed.data) !==
      canonicalJson({
        ...facts,
        warningDigest: warningDigest(facts),
        acknowledged: true,
      })
  )
    failure(facts);
}
export function duplicateRiskWarningFromSnapshot(
  snapshot: PlacementSnapshot,
): DuplicateRiskWarning | undefined {
  const raw = snapshot.providerOptions[DUPLICATE_RISK_METADATA_KEY];
  if (raw === undefined) return;
  try {
    const record = recordSchema.parse(
        typeof raw === "string" ? JSON.parse(raw) : null,
      ),
      { warningDigest: hash, acknowledged: _ack, ...facts } = record;
    if (hash !== warningDigest(facts)) throw new Error("changed");
    return {
      digest: hash,
      count: record.prior.length,
      priorPlacementIds: record.prior.map((item) => item.placementId),
    };
  } catch {
    throw new PublishingError(
      "CONFLICT",
      "The reviewed duplicate-risk acknowledgement is unavailable.",
    );
  }
}
