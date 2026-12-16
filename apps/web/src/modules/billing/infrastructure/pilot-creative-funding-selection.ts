import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  GenerationFundingSelection,
  PilotCreativeOperation,
} from "../application/pilot-creative-action-contract";
import {
  canonicalJson,
  PILOT_POLICY,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";

function unavailable(): never {
  throw new IdentityError(
    "CONFLICT",
    "Current Pilot Creative funding is unavailable.",
  );
}
function natural(value: unknown): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value))
    return unavailable();
  return BigInt(value);
}

/** Selection is a current-policy quote preflight, never a reservation or dispatch capability. */
export async function selectGenerationFundingInTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  operation: PilotCreativeOperation,
): Promise<GenerationFundingSelection> {
  if (!["image", "persona_base", "video"].includes(operation))
    return unavailable();
  const current = await requireWorkspaceInTransaction(
    tx,
    context.actor,
    context.workspaceId,
    "member",
  );
  const [grant] =
    await tx.execute(sql`SELECT id,state,policy_version,policy_hash
    FROM billing_pilot_grants WHERE workspace_id=${current.workspaceId}::uuid FOR UPDATE`);
  if (!grant) return Object.freeze({ protocol: "credit_v1" });
  if (
    grant.state !== "active" ||
    grant.policy_version !== PILOT_POLICY_VERSION ||
    grant.policy_hash !== PILOT_POLICY_HASH
  )
    return unavailable();
  const [policy] = await tx.execute(sql`SELECT policy_hash,policy_document
    FROM billing_pilot_policies WHERE policy_version=${PILOT_POLICY_VERSION}`);
  if (
    !policy ||
    policy.policy_hash !== PILOT_POLICY_HASH ||
    canonicalJson(policy.policy_document) !== canonicalJson(PILOT_POLICY)
  )
    return unavailable();
  const action = operation === "video" ? "creative.video" : "creative.static";
  const meters =
    await tx.execute(sql`SELECT meter,meter_limit::text,used::text,held::text,totals_state
    FROM billing_pilot_usage WHERE workspace_id=${current.workspaceId}::uuid AND grant_id=${grant.id}::uuid
      AND meter IN (${action},'storage.bytes') ORDER BY meter FOR UPDATE`);
  if (meters.length !== 2) return unavailable();
  for (const meter of meters) {
    if (
      (meter.meter !== action && meter.meter !== "storage.bytes") ||
      meter.totals_state !== "verified"
    )
      return unavailable();
    const limit = natural(meter.meter_limit),
      used = natural(meter.used),
      held = natural(meter.held);
    if (
      limit !==
        BigInt(
          PILOT_POLICY.meters[meter.meter as typeof action | "storage.bytes"]
            .limit,
        ) ||
      used + held > limit
    )
      return unavailable();
    if (meter.meter === action && used + held === limit)
      throw new IdentityError(
        "RATE_LIMITED",
        "The included Pilot Creative allowance is already used or held.",
      );
  }
  return Object.freeze({
    protocol: "pilot_creative_v1",
    grantId: String(grant.id),
    policyVersion: PILOT_POLICY_VERSION,
    policyHash: PILOT_POLICY_HASH,
    action,
    units: "1",
  });
}
