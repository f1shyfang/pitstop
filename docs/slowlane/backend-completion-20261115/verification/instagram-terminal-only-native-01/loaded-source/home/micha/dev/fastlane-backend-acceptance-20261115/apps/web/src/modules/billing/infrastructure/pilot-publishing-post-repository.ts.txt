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

export function invalidPost(): never {
  throw new IdentityError(
    "CONFLICT",
    "The original publication proof is unavailable.",
  );
}
/** Workspace first; grant then usage. Availability does not create a hold. */
export async function lockPilotPostAvailability(
  tx: AppTx,
  context: WorkspaceContext,
) {
  const current = await requireWorkspaceInTransaction(
    tx,
    context.actor,
    context.workspaceId,
    "member",
  );
  const [policy] = await tx.execute(
    sql`SELECT policy_hash,policy_document FROM billing_pilot_policies WHERE policy_version=${PILOT_POLICY_VERSION}`,
  );
  if (
    !policy ||
    policy.policy_hash !== PILOT_POLICY_HASH ||
    canonicalJson(policy.policy_document) !== canonicalJson(PILOT_POLICY)
  )
    invalidPost();
  const [grant] = await tx.execute(
    sql`SELECT id,state,policy_hash,policy_version FROM billing_pilot_grants WHERE workspace_id=${current.workspaceId}::uuid FOR UPDATE`,
  );
  if (
    !grant ||
    grant.state !== "active" ||
    grant.policy_hash !== PILOT_POLICY_HASH ||
    grant.policy_version !== PILOT_POLICY_VERSION
  )
    invalidPost();
  const [usage] = await tx.execute(
    sql`SELECT used::text,held::text,meter_limit::text,totals_state FROM billing_pilot_usage WHERE workspace_id=${current.workspaceId}::uuid AND grant_id=${grant.id}::uuid AND meter='publishing.posts' FOR UPDATE`,
  );
  if (
    !usage ||
    usage.totals_state !== "verified" ||
    usage.meter_limit !== "50" ||
    usage.used === null ||
    usage.held === null
  )
    invalidPost();
  if (BigInt(String(usage.used)) + BigInt(String(usage.held)) >= BigInt(50))
    throw new IdentityError(
      "RATE_LIMITED",
      "The 50 lifetime pilot posts are already used or held.",
    );
  return { current, grantId: String(grant.id) };
}
