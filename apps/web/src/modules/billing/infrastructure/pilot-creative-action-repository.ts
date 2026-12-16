import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  canonicalJson,
  PILOT_POLICY,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";

export function invalidCreativeAction(): never {
  throw new IdentityError(
    "CONFLICT",
    "The original Pilot Creative action binding is unavailable.",
  );
}

/** Prelude precedes quote/job locks; it does not consume capacity or route old paid quotes. */
export async function lockPilotCreativeAdmissionPrelude(
  tx: AppTx,
  context: WorkspaceContext,
) {
  const current = await requireWorkspaceInTransaction(
    tx,
    context.actor,
    context.workspaceId,
    "member",
  );
  const [grant] =
    await tx.execute(sql`SELECT id,state,policy_version,policy_hash
    FROM billing_pilot_grants WHERE workspace_id=${current.workspaceId}::uuid FOR UPDATE`);
  if (!grant) return { current, grant: null };
  const usage =
    await tx.execute(sql`SELECT meter,meter_limit::text,used::text,held::text,totals_state
    FROM billing_pilot_usage WHERE workspace_id=${current.workspaceId}::uuid AND grant_id=${grant.id}::uuid
    AND meter IN ('creative.static','creative.video','storage.bytes') ORDER BY meter FOR UPDATE`);
  return { current, grant, usage };
}

export async function assertActivePilotCreativeAdmission(
  tx: AppTx,
  prefix: Awaited<ReturnType<typeof lockPilotCreativeAdmissionPrelude>>,
) {
  await requireWorkspaceInTransaction(
    tx,
    prefix.current.actor,
    prefix.current.workspaceId,
    "member",
  );
  if (!prefix.grant) return invalidCreativeAction();
  const [grant] =
    await tx.execute(sql`SELECT id,state,policy_version,policy_hash FROM billing_pilot_grants
    WHERE workspace_id=${prefix.current.workspaceId}::uuid AND id=${prefix.grant.id}::uuid FOR UPDATE`);
  if (
    !grant ||
    grant.state !== "active" ||
    grant.policy_version !== PILOT_POLICY_VERSION ||
    grant.policy_hash !== PILOT_POLICY_HASH
  )
    return invalidCreativeAction();
  const [policy] = await tx.execute(
    sql`SELECT policy_hash,policy_document FROM billing_pilot_policies WHERE policy_version=${PILOT_POLICY_VERSION}`,
  );
  if (
    !policy ||
    policy.policy_hash !== PILOT_POLICY_HASH ||
    canonicalJson(policy.policy_document) !== canonicalJson(PILOT_POLICY)
  )
    return invalidCreativeAction();
  if (!prefix.usage || prefix.usage.length !== 3)
    return invalidCreativeAction();
  for (const row of prefix.usage) {
    if (
      !["creative.static", "creative.video", "storage.bytes"].includes(
        String(row.meter),
      ) ||
      row.totals_state !== "verified"
    )
      return invalidCreativeAction();
    for (const value of [row.meter_limit, row.used, row.held])
      if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value))
        return invalidCreativeAction();
    const meter = row.meter as
      | "creative.static"
      | "creative.video"
      | "storage.bytes";
    if (
      BigInt(String(row.meter_limit)) !==
        BigInt(PILOT_POLICY.meters[meter].limit) ||
      BigInt(String(row.used)) + BigInt(String(row.held)) >
        BigInt(String(row.meter_limit))
    )
      return invalidCreativeAction();
  }
  return {
    grantId: String(grant.id),
    policyVersion: PILOT_POLICY_VERSION,
    policyHash: PILOT_POLICY_HASH,
  };
}
