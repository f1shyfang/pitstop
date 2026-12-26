import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { IdentityError, notFound } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import type { SocialSettlementLocator } from "@/modules/creative/social-posts/application/ports";
import { assertServiceCapability, type ServiceCapability } from "./service";

const locator = z.strictObject({
  workspaceId: z.uuid(),
  actorId: z.uuid(),
  operationId: z.uuid(),
  reservationId: z.uuid(),
  evidenceId: z.uuid(),
});

const tag: unique symbol = Symbol("social-existing-effect");
export type SocialReconciliation = Readonly<
  SocialSettlementLocator & {
    readonly [tag]: true;
  }
>;
const issued = new WeakMap<
  SocialReconciliation,
  {
    tx: AppTx;
    service: ServiceCapability;
  }
>();

/**
 * Membership loss stops dispatch, but must not strand an existing hold.
 * Lock the exact Creative effect before Billing takes its settlement locks.
 * This proves correlation only. Billing still verifies the original hold,
 * request hash and trusted delivery evidence before capture or release.
 */
export async function requireSocialReconciliationInTransaction(
  tx: AppTx,
  service: ServiceCapability,
  input: SocialSettlementLocator,
): Promise<SocialReconciliation> {
  assertServiceCapability(service, "creative.jobs.run");
  const parsed = locator.safeParse(input);
  if (!parsed.success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Invalid social settlement locator.",
    );
  const { workspaceId, actorId, operationId, reservationId, evidenceId } =
    parsed.data;
  const [workspace] = await tx.execute(sql`
    SELECT id FROM identity_workspaces WHERE id = ${workspaceId} FOR UPDATE`);
  if (!workspace) throw notFound();
  const [effect] = await tx.execute(sql`
    SELECT 1
      FROM creative_social_text_operations o
      JOIN creative_social_operation_bindings b USING (workspace_id, actor_id, operation_id, reservation_id)
      JOIN creative_social_delivery_receipts r USING (workspace_id, actor_id, operation_id, reservation_id)
     WHERE o.workspace_id = ${workspaceId} AND o.actor_id = ${actorId}
       AND o.operation_id = ${operationId} AND o.reservation_id = ${reservationId}
       AND r.evidence_id = ${evidenceId} AND r.request_hash = b.request_hash
       AND r.input_hash = b.input_hash AND b.input_hash = o.request->>'inputHash'
       AND r.purpose = b.purpose AND b.purpose = o.request->>'purpose'
       AND o.operation_id = o.request->>'operationId'
         AND b."use" = o.request->>'use'
         AND coalesce(b.target,'null'::jsonb) = o.request->'target'
         AND b.context_id = o.request->>'contextId'
       AND r.operation_version = (o.state->>'version')::integer
     FOR SHARE OF b, o, r`);
  if (!effect) throw notFound();
  // Keep the worker capability private. The returned object confers no
  // workspace role and cannot supply another service's credentials.
  const result = Object.freeze({ ...parsed.data, [tag]: true as const });
  issued.set(result, { tx, service });
  return result;
}

export function assertSocialReconciliation(
  tx: AppTx,
  context: SocialReconciliation,
  expected: SocialSettlementLocator,
): void {
  const entry = issued.get(context);
  const match = locator.safeParse(expected);
  if (
    !entry ||
    entry.tx !== tx ||
    !match.success ||
    context.workspaceId !== match.data.workspaceId ||
    context.actorId !== match.data.actorId ||
    context.operationId !== match.data.operationId ||
    context.reservationId !== match.data.reservationId ||
    context.evidenceId !== match.data.evidenceId
  )
    throw new IdentityError(
      "FORBIDDEN",
      "A verified social settlement is required.",
    );
  assertServiceCapability(entry.service, "creative.jobs.run");
}

// Discovery confers no settlement authority. Only a still-reserved, exact
// version of a lost submission can receive an independent late observation.
// The workspace lock serializes intake with expiry and the OPS resolver.
const versioned = locator
  .omit({ reservationId: true, evidenceId: true })
  .extend({
    operationVersion: z.int32().positive(),
  });
export async function findPendingSocialEffect(
  tx: AppTx,
  service: ServiceCapability,
  input: SocialSettlementLocator | z.infer<typeof versioned>,
) {
  assertServiceCapability(service, "creative.jobs.run");
  const parsed = z.union([locator, versioned]).safeParse(input);
  if (!parsed.success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Invalid social evidence scope.",
    );
  const key = parsed.data;
  const [workspace] = await tx.execute(
    sql`SELECT id FROM identity_workspaces WHERE id=${key.workspaceId} FOR UPDATE`,
  );
  if (!workspace) throw notFound();
  const exact =
    "operationVersion" in key
      ? sql`r.operation_version=${key.operationVersion}`
      : sql`r.evidence_id=${key.evidenceId} AND r.reservation_id=${key.reservationId}`;
  const rows = await tx.execute<{
    reservationId: string;
    evidenceId: string;
    platform: string;
    modelVersion: string;
    planVersion: string;
    settlementVersion: string;
  }>(sql`SELECT r.reservation_id AS "reservationId", r.evidence_id AS "evidenceId",
    b.platform,b.model_manifest_version AS "modelVersion",b.stage_plan_version AS "planVersion",
    r.settlement_policy_version AS "settlementVersion"
    FROM creative_social_text_operations o
    JOIN creative_social_operation_bindings b USING(workspace_id,actor_id,operation_id,reservation_id)
    JOIN creative_social_delivery_receipts r USING(workspace_id,actor_id,operation_id,reservation_id)
    JOIN billing_operations f ON f.id::text=o.reservation_id AND f.quote_id=b.quote_id
      AND f.workspace_id=o.workspace_id::text AND f.actor_id=o.actor_id::text
    WHERE o.workspace_id=${key.workspaceId} AND o.actor_id=${key.actorId}
      AND o.operation_id=${key.operationId} AND ${exact}
      AND r.operation_version=(o.state->>'version')::integer AND r.outcome='unknown'
      AND o.state->>'phase' IN ('reconciliation_pending','cancelled','expired')
      AND o.state#>>'{admitted,-1,outcome}'='provider_unknown'
      AND f.state='reserved' AND f.action LIKE 'creative.social.%'
    LIMIT 2 FOR UPDATE OF o`);
  if (rows.length !== 1) throw notFound();
  const { reservationId, evidenceId, ...policy } = rows[0];
  return {
    locator: locator.parse({
      workspaceId: key.workspaceId,
      actorId: key.actorId,
      operationId: key.operationId,
      reservationId,
      evidenceId,
    }),
    ...policy,
  };
}
