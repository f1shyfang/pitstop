import "server-only";
import { randomUUID } from "node:crypto";
import { appendAuditReturningId } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { workspaceId } from "@/modules/identity/domain/ids";
import { PublishingError } from "../domain/errors";
import { ensurePublishingAuditActionsRegistered } from "./audit";
import {
  bindingFromPilotFlow,
  type PilotFlow,
  PilotOAuthRepository,
} from "./pilot-oauth-repository";

function conflict(message: string): never {
  throw new PublishingError("CONFLICT", message);
}
/** One internal producer for original negative OAuth facts. Current owner or
 * original-terminal authority and actual outcome provenance are supplied only
 * by the calling server path; genuine factory proof/application is still
 * mandatory in the same AppTx. This is not a JSON completion endpoint. */
export async function writeKnownPilotOAuthNegativeResultInTransaction(
  tx: AppTx,
  current: WorkspaceContext | null,
  expected: PilotFlow,
  reason: string,
  observedHash: string | null,
  options: { beforeMutation?: () => void } = {},
) {
  const repo = new PilotOAuthRepository(tx, expected.workspaceId),
    actual = await repo.flow(expected.id);
  if (!actual) conflict("Original OAuth flow was not found.");
  if (actual.terminalResultId) {
    const previous = await repo.resultById(actual.terminalResultId);
    if (
      !["fail", "refresh_failed"].includes(String(previous?.kind)) ||
      String(previous?.source_flow_revision) !== expected.revision ||
      previous?.reason !== reason
    )
      conflict(
        "The original OAuth operation completed with a different outcome.",
      );
    return {
      resultId: actual.terminalResultId,
      binding: bindingFromPilotFlow(actual),
    };
  }
  if (
    actual.exchangeFence !== expected.exchangeFence ||
    actual.revision !== expected.revision ||
    actual.status !== expected.status
  )
    conflict("The original exchange fence changed.");
  const account = await repo.account(actual.connectionId);
  options.beforeMutation?.();
  ensurePublishingAuditActionsRegistered();
  for (const candidate of actual.candidates) {
    options.beforeMutation?.();
    const changed = await repo.revokeCredential(
      actual.provider,
      candidate.credentialSubjectRef,
      candidate.credentialRef,
    );
    if (changed.length)
      await appendAuditReturningId(tx, {
        workspaceId: workspaceId(actual.workspaceId),
        actorUserId: current?.actor.userId ?? null,
        actorKind: current ? "user" : "system",
        action: "publishing.credential.accessed",
        targetType: "credential",
        targetId: candidate.credentialRef,
        metadata: { purpose: "publishing", operation: "revoke" },
      });
  }
  options.beforeMutation?.();
  const kind = actual.mode === "refresh" ? "refresh_failed" : "fail";
  const auditId = await appendAuditReturningId(tx, {
    workspaceId: workspaceId(actual.workspaceId),
    actorUserId: current?.actor.userId ?? null,
    actorKind: current ? "user" : "system",
    action: "publishing.connection.changed",
    targetType: "account",
    targetId: actual.connectionId,
    metadata: {
      state:
        kind === "refresh_failed"
          ? account?.status === "disabled"
            ? "disabled"
            : "connected"
          : "reconnect_required",
    },
  });
  const values = {
    id: randomUUID(),
    workspace_id: actual.workspaceId,
    operation_id: actual.operationId,
    connection_id: actual.connectionId,
    flow_id: actual.id,
    grant_id: actual.grantId,
    allocation_id: actual.allocationId,
    generation: actual.generation,
    reservation_id: actual.reservationId,
    actor_id: actual.actorId,
    authority: current ? "owner" : "terminal",
    session_hash: actual.sessionHash,
    session_key_id: null,
    kind,
    reason,
    source_flow_revision: actual.revision,
    flow_revision: String(BigInt(actual.revision) + BigInt(1)),
    source_flow_status: actual.status,
    exchange_fence: actual.exchangeFence,
    provider_outcome_hash: actual.discoveryHash ?? observedHash,
    previous_account_revision:
      kind === "refresh_failed" ? (account?.revision ?? null) : null,
    account_revision: account?.revision ?? null,
    provider_subject_hash: null,
    credential_id:
      kind === "refresh_failed" ? (account?.credentialId ?? null) : null,
    candidate_credential_id: null,
    previous_credential_id: null,
    request_key: actual.requestKey,
    request_digest: actual.requestDigest,
    intent_hash: actual.intentHash,
    audit_id: auditId,
    effect_id: kind === "refresh_failed" ? null : randomUUID(),
  };
  await repo.insertResult(values);
  await repo.completeFlow(
    actual,
    values.id,
    "abandoned",
    values.provider_outcome_hash,
  );
  options.beforeMutation?.();
  return { resultId: values.id, binding: bindingFromPilotFlow(actual) };
}
