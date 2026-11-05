import type { PilotCompetitorRecoveryResult } from "@/modules/billing/application/pilot-ports";

type PilotCompetitorRecoveryClientIntent = Readonly<{
  operationId: string;
  result?: PilotCompetitorRecoveryResult;
  alreadyRecovered?: true;
}>;

// Ephemeral page-runtime memory only. This bridges React subtree remounts caused
// by ordinary workspace refreshes; it is not browser storage or reload state.
const intents = new Map<string, PilotCompetitorRecoveryClientIntent>();

function key(actorId: string, workspaceId: string): string {
  return JSON.stringify([actorId, workspaceId]);
}

function hasClientRuntime(): boolean {
  return typeof window !== "undefined";
}

export function readPilotCompetitorRecoveryIntent(
  actorId: string,
  workspaceId: string,
): PilotCompetitorRecoveryClientIntent | null {
  if (!hasClientRuntime() || !actorId || !workspaceId) return null;
  return intents.get(key(actorId, workspaceId)) ?? null;
}

export function getOrCreatePilotCompetitorRecoveryOperationId(
  actorId: string,
  workspaceId: string,
): string {
  if (!hasClientRuntime()) return globalThis.crypto.randomUUID();
  const intentKey = key(actorId, workspaceId);
  const existing = intents.get(intentKey);
  if (existing) return existing.operationId;
  const operationId = globalThis.crypto.randomUUID();
  intents.set(intentKey, { operationId });
  return operationId;
}

export function recordPilotCompetitorRecoveryResult(
  actorId: string,
  workspaceId: string,
  operationId: string,
  result: PilotCompetitorRecoveryResult,
): void {
  if (!hasClientRuntime()) return;
  intents.set(key(actorId, workspaceId), { operationId, result });
}

export function markPilotCompetitorRecoveryAlreadyExists(
  actorId: string,
  workspaceId: string,
  operationId: string,
): void {
  if (!hasClientRuntime()) return;
  const existing = intents.get(key(actorId, workspaceId));
  intents.set(key(actorId, workspaceId), {
    operationId: existing?.operationId ?? operationId,
    ...(existing?.result ? { result: existing.result } : {}),
    alreadyRecovered: true,
  });
}
