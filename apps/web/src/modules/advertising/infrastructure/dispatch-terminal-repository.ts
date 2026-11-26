import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { conflict, IdentityError } from "@/lib/api/errors";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { workspaceId as toWorkspaceId } from "@/modules/identity/domain/ids";
import { stableJson } from "../application/operations";
import type { OriginalAdvertisingTransportOutcome } from "../application/remote-stopping";
import type { ProviderStepResult } from "../domain/provider";
import {
  type VerifiedMetaStopTarget,
  verifiedMetaStopTargetFacts,
} from "./meta-stop-provider";

registerAuditActions("advertising", {
  "dispatch.original_response": {
    targetType: "campaign",
    metadata: {
      reservation_id: { kind: "uuid" },
      outcome: {
        kind: "enum",
        values: ["confirmed_response", "definitive_no_effect", "unknown"],
      },
    },
  },
});

const originalDispatchTag: unique symbol = Symbol(
  "original-advertising-dispatch",
);
export type OriginalAdvertisingDispatch = Readonly<{
  id: string;
  workspaceId: string;
  campaignId: string;
  sourceKind: "operation" | "pause";
  operationId: string | null;
  stepOrdinal: number | null;
  stopId: string | null;
  intentGeneration: number;
  fence: number;
  [originalDispatchTag]: true;
}>;
// Raw producer secrets never become return fields, DTOs or browser credentials.
// An object reconstructed from IDs/JSON cannot certify an original completion.
const originalTokens = new WeakMap<
  OriginalAdvertisingDispatch,
  { token: string; expectedProviderId?: string }
>();
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function originalHandle(
  input: Omit<OriginalAdvertisingDispatch, typeof originalDispatchTag>,
  expectedProviderId?: string,
) {
  const handle: OriginalAdvertisingDispatch = Object.freeze({
    ...input,
    [originalDispatchTag]: true as const,
  });
  const token = randomBytes(32).toString("base64url");
  originalTokens.set(handle, { token, expectedProviderId });
  return { handle, tokenHash: hash(token) };
}

/** Called in the SAME authorized AppTx as the actual step reservation, before
 * commit and before external I/O. Its returned handle stays in that dispatcher. */
export async function retainOriginalOperationDispatchInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  input: {
    workspaceId: string;
    operationId: string;
    ordinal: number;
    workerId: string;
    fence: number;
  },
): Promise<OriginalAdvertisingDispatch> {
  assertServiceCapability(capability, "advertising.jobs.run");
  await tx.execute(
    sql`SELECT id FROM identity_workspaces WHERE id=${input.workspaceId}::uuid FOR UPDATE`,
  );
  const [facts] = await tx.execute(sql`
    SELECT o.campaign_id,o.intent_generation::text,s.request_hash,s.request
    FROM advertising_operations o
    JOIN advertising_campaigns c ON c.workspace_id=o.workspace_id AND c.id=o.campaign_id
    JOIN identity_workspaces w ON w.id=o.workspace_id AND w.owner_user_id=o.actor_id
    JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=o.actor_id
    JOIN advertising_operation_steps s ON s.workspace_id=o.workspace_id AND s.operation_id=o.id
    WHERE o.workspace_id=${input.workspaceId}::uuid AND o.id=${input.operationId}::uuid
      AND s.ordinal=${input.ordinal} AND s.state='dispatching' AND s.fence=${input.fence}::bigint
      AND s.dispatch_reservation_id IS NULL AND o.state='running'
      AND o.lease_owner=${input.workerId} AND o.fence=${input.fence}::bigint
      AND o.lease_expires_at>clock_timestamp() AND o.intent_generation=c.intent_generation
      AND c.cancellation_state='none' AND c.stop_state='none'
    FOR UPDATE OF o,s`);
  if (!facts || facts.request_hash !== hash(stableJson(facts.request)))
    throw conflict(
      "An exact current original dispatch reservation is required.",
    );
  const { handle, tokenHash } = originalHandle({
    id: randomUUID(),
    workspaceId: input.workspaceId,
    campaignId: String(facts.campaign_id),
    sourceKind: "operation",
    operationId: input.operationId,
    stepOrdinal: input.ordinal,
    stopId: null,
    intentGeneration: Number(facts.intent_generation),
    fence: input.fence,
  });
  await tx.execute(sql`INSERT INTO advertising_dispatch_reservations
    (id,workspace_id,campaign_id,source_kind,operation_id,step_ordinal,intent_generation,fence,request_hash,worker_id,token_hash)
    VALUES(${handle.id}::uuid,${handle.workspaceId}::uuid,${handle.campaignId}::uuid,'operation',${handle.operationId}::uuid,${handle.stepOrdinal},${handle.intentGeneration}::bigint,${handle.fence}::bigint,${facts.request_hash},${input.workerId},${tokenHash})`);
  const bound =
    await tx.execute(sql`UPDATE advertising_operation_steps SET dispatch_reservation_id=${handle.id}::uuid
    WHERE workspace_id=${handle.workspaceId}::uuid AND operation_id=${handle.operationId}::uuid
      AND ordinal=${handle.stepOrdinal} AND fence=${handle.fence}::bigint AND dispatch_reservation_id IS NULL RETURNING id`);
  if (bound.length !== 1) throw conflict("Original dispatch binding changed.");
  return handle;
}

/** The PAUSED command has a separate once-only reservation and exact target.
 * Current owner/account/credential rechecks occur in its caller's same AppTx. */
export async function retainOriginalPauseDispatchInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  input: {
    workspaceId: string;
    stopId: string;
    workerId: string;
    fence: number;
    target: VerifiedMetaStopTarget;
  },
): Promise<OriginalAdvertisingDispatch> {
  assertServiceCapability(capability, "advertising.jobs.run");
  await tx.execute(
    sql`SELECT id FROM identity_workspaces WHERE id=${input.workspaceId}::uuid FOR UPDATE`,
  );
  const [facts] =
    await tx.execute(sql`SELECT p.campaign_id,p.intent_generation::text,p.remote_account_id,p.remote_campaign_id
    FROM advertising_stop_intents p
    JOIN identity_workspaces w ON w.id=p.workspace_id AND w.owner_user_id=p.actor_id
    JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=p.actor_id
    JOIN advertising_campaigns c ON c.workspace_id=p.workspace_id AND c.id=p.campaign_id
    JOIN advertising_accounts a ON a.workspace_id=p.workspace_id AND a.id=p.account_id AND a.connection_id=p.connection_id
    JOIN advertising_connections n ON n.workspace_id=p.workspace_id AND n.id=p.connection_id
    WHERE p.workspace_id=${input.workspaceId}::uuid AND p.id=${input.stopId}::uuid
      AND p.state='requested' AND p.fence=${input.fence}::bigint AND p.lease_owner=${input.workerId}
      AND p.lease_expires_at>clock_timestamp() AND p.intent_generation=c.intent_generation
      AND a.state IN ('connected','error') AND n.state='connected' AND n.revoked_at IS NULL AND a.account_revision=p.account_revision AND n.connection_revision=p.connection_revision
    FOR UPDATE OF p`);
  if (!facts) throw conflict("Current owner pause dispatch authority changed.");
  const proof = verifiedMetaStopTargetFacts(input.target);
  if (
    !proof ||
    proof.campaignId !== String(facts.remote_campaign_id) ||
    proof.accountId.replace(/^act_/u, "") !==
      String(facts.remote_account_id).replace(/^act_/u, "")
  )
    throw conflict(
      "Fresh dedicated exact-account/campaign Meta stop proof is required.",
    );
  const [fresh] = await tx.execute(
    sql`SELECT (${proof.observedAt}::timestamptz<=clock_timestamp() AND ${proof.observedAt}::timestamptz>=clock_timestamp()-interval '60 seconds') AS valid`,
  );
  if (fresh.valid !== true)
    throw conflict(
      "Dedicated Meta stop access proof expired before reservation.",
    );
  const { handle, tokenHash } = originalHandle(
    {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      campaignId: String(facts.campaign_id),
      sourceKind: "pause",
      operationId: null,
      stepOrdinal: null,
      stopId: input.stopId,
      intentGeneration: Number(facts.intent_generation),
      fence: input.fence,
    },
    String(facts.remote_campaign_id),
  );
  const requestHash = hash(
    stableJson({
      protocol: "advertising-status-pause-v1",
      accountId: String(facts.remote_account_id),
      campaignId: String(facts.remote_campaign_id),
      status: "PAUSED",
    }),
  );
  await tx.execute(sql`INSERT INTO advertising_dispatch_reservations
    (id,workspace_id,campaign_id,source_kind,stop_id,intent_generation,fence,request_hash,worker_id,token_hash)
    VALUES(${handle.id}::uuid,${handle.workspaceId}::uuid,${handle.campaignId}::uuid,'pause',${handle.stopId}::uuid,${handle.intentGeneration}::bigint,${handle.fence}::bigint,${requestHash},${input.workerId},${tokenHash})`);
  await tx.execute(sql`UPDATE advertising_stop_intents SET state='reserved',updated_at=clock_timestamp()
    WHERE workspace_id=${handle.workspaceId}::uuid AND id=${handle.stopId}::uuid AND fence=${handle.fence}::bigint`);
  return handle;
}

function safeError(value: string | undefined) {
  return (
    value
      ?.replace(
        /(access_token|appsecret_proof|code|state)=([^&\s]+)/giu,
        "$1=[redacted]",
      )
      .replace(/Bearer\s+\S+/giu, "Bearer [redacted]")
      .slice(0, 300) ?? null
  );
}

/** Only the in-memory original dispatcher handle plus a genuine enabled purpose
 * can append its terminal response. It does not load a vault, reauthorize an old
 * owner, create commands, update steps, mark acceptance or certify quiescence. */
export async function retainOriginalDispatchResultInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  original: OriginalAdvertisingDispatch,
  result: ProviderStepResult,
) {
  assertServiceCapability(capability, "advertising.jobs.run");
  const issued = originalTokens.get(original);
  const token = issued?.token;
  if (!token || original[originalDispatchTag] !== true)
    throw new IdentityError(
      "FORBIDDEN",
      "The original dispatcher is required.",
    );
  await tx.execute(
    sql`SELECT id FROM identity_workspaces WHERE id=${original.workspaceId}::uuid FOR UPDATE`,
  );
  const [reservation] =
    await tx.execute(sql`SELECT id FROM advertising_dispatch_reservations
    WHERE id=${original.id}::uuid AND workspace_id=${original.workspaceId}::uuid
      AND campaign_id=${original.campaignId}::uuid AND source_kind=${original.sourceKind}
      AND operation_id IS NOT DISTINCT FROM ${original.operationId}::uuid
      AND step_ordinal IS NOT DISTINCT FROM ${original.stepOrdinal}::integer
      AND stop_id IS NOT DISTINCT FROM ${original.stopId}::uuid
      AND intent_generation=${original.intentGeneration}::bigint AND fence=${original.fence}::bigint
      AND token_hash=${hash(token)} FOR UPDATE`);
  if (!reservation)
    throw new IdentityError("FORBIDDEN", "Original dispatch binding changed.");
  // A rejected/aborted/timed-out invocation is deliberately not promoted to a
  // definitive no-effects receipt. Only the original successful response can
  // establish completion; a later lookup never calls this writer.
  const outcome: OriginalAdvertisingTransportOutcome =
    result.state === "confirmed" &&
    result.providerId &&
    (!issued?.expectedProviderId ||
      issued.expectedProviderId === result.providerId)
      ? "confirmed_response"
      : "unknown";
  const payload = {
    outcome,
    providerId: result.providerId?.slice(0, 255) ?? null,
    parentProviderId: result.parentProviderId?.slice(0, 255) ?? null,
    providerStatus: result.providerStatus?.slice(0, 40) ?? null,
    safeError: safeError(result.safeError),
  };
  const resultHash = hash(stableJson(payload));
  const [prior] = await tx.execute(
    sql`SELECT id,result_hash,outcome,recorded_at FROM advertising_dispatch_terminal_receipts WHERE reservation_id=${original.id}::uuid`,
  );
  if (prior) {
    if (prior.result_hash !== resultHash)
      throw conflict("The original terminal receipt is immutable.");
    return {
      id: String(prior.id),
      outcome: String(prior.outcome),
      recordedAt: String(prior.recorded_at),
      replayed: true,
    };
  }
  const audit = await appendAuditReturningId(tx, {
    workspaceId: toWorkspaceId(original.workspaceId),
    actorUserId: null,
    actorKind: "system",
    action: "advertising.dispatch.original_response",
    targetType: "campaign",
    targetId: original.campaignId,
    metadata: { reservation_id: original.id, outcome },
  });
  const [created] =
    await tx.execute(sql`INSERT INTO advertising_dispatch_terminal_receipts
    (workspace_id,campaign_id,reservation_id,outcome,result_hash,provider_id,parent_provider_id,provider_status,safe_error,audit_id)
    VALUES(${original.workspaceId}::uuid,${original.campaignId}::uuid,${original.id}::uuid,${outcome},${resultHash},${payload.providerId},${payload.parentProviderId},${payload.providerStatus},${payload.safeError},${audit}::uuid)
    RETURNING id,outcome,recorded_at`);
  return {
    id: String(created.id),
    outcome: String(created.outcome),
    recordedAt: String(created.recorded_at),
    replayed: false,
  };
}
