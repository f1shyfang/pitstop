import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type { ResearchType } from "../application/research";
import type {
  AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import type { ProviderResult } from "./providers/shared";

export type ClaimedResearchExecution = {
  workspaceId: string;
  jobId: string;
  requestedBy: string;
  provider: string;
  type: ResearchType;
  reservationId: string;
  attempt: number;
  fencingToken: string;
  currentConfigRevision: string;
};

export type TerminalResearchResult = {
  result: ProviderResult;
  target?: { id: string; version: number };
};

export async function commitResearchTerminal(input: {
  capability: ServiceCapability;
  tx: AppTxExecutor;
  repository: IntelligenceRepository;
  execution: ClaimedResearchExecution;
  results?: TerminalResearchResult[];
  failureReason?: string;
  digestSecret: string;
  audit: (
    tx: AppTxExecutor,
    workspaceId: string,
    jobId: string,
    outcome: "succeeded" | "partial" | "failed" | "cancelled",
  ) => Promise<void>;
}): Promise<{
  committed: boolean;
  outcome?: "succeeded" | "partial" | "failed" | "cancelled";
}> {
  const assertCurrentCapability = () =>
    assertServiceCapability(input.capability, "intelligence.jobs.run");
  assertCurrentCapability();
  const locked = await input.repository.lockResearchTerminalExecution(
    input.tx,
    input.execution,
  );
  // The call above waits for parent, workspace-state, and exact job locks.
  assertCurrentCapability();
  if (!locked) return { committed: false };
  if (
    locked.workspace_id !== input.execution.workspaceId ||
    locked.id !== input.execution.jobId ||
    locked.requested_by !== input.execution.requestedBy ||
    locked.provider !== input.execution.provider ||
    locked.type !== input.execution.type ||
    locked.billing_reference !== input.execution.reservationId ||
    locked.attempt !== input.execution.attempt ||
    locked.fencing_token !== input.execution.fencingToken ||
    locked.state !== "running"
  )
    return { committed: false };

  const beforeWrite = assertCurrentCapability;
  if (locked.owner_user_id !== input.execution.requestedBy) {
    const committed = await input.repository.cancelRevokedResearchExecution(
      input.tx,
      {
        ...input.execution,
        beforeWrite,
      },
    );
    if (!committed) return { committed: false };
    await input.audit(
      input.tx,
      input.execution.workspaceId,
      input.execution.jobId,
      "cancelled",
    );
    return { committed: true, outcome: "cancelled" };
  }

  if (!input.results) {
    const committed = await input.repository.failClaimedResearchExecution(
      input.tx,
      {
        ...input.execution,
        reason: input.failureReason ?? "provider_error",
        beforeWrite,
      },
    );
    if (!committed) return { committed: false };
    await input.audit(
      input.tx,
      input.execution.workspaceId,
      input.execution.jobId,
      "failed",
    );
    return { committed: true, outcome: "failed" };
  }

  const saved = await input.repository.finishResearchJob(input.tx, {
    workspaceId: input.execution.workspaceId,
    jobId: input.execution.jobId,
    type: input.execution.type,
    fencingToken: input.execution.fencingToken,
    requestedBy: input.execution.requestedBy,
    provider: input.execution.provider,
    reservationId: input.execution.reservationId,
    attempt: input.execution.attempt,
    results: input.results,
    digestSecret: input.digestSecret,
    billingState: "unknown",
    currentConfigRevision: input.execution.currentConfigRevision,
    beforeWrite,
  });
  if (!saved.committed) {
    if (saved.cancelled) {
      await input.audit(
        input.tx,
        input.execution.workspaceId,
        input.execution.jobId,
        "cancelled",
      );
      return { committed: true, outcome: "cancelled" };
    }
    return { committed: false };
  }
  await input.audit(
    input.tx,
    input.execution.workspaceId,
    input.execution.jobId,
    saved.outcome ?? "succeeded",
  );
  return { committed: true, outcome: saved.outcome ?? "succeeded" };
}

export async function expireResearchTerminal(input: {
  capability: ServiceCapability;
  tx: AppTxExecutor;
  repository: IntelligenceRepository;
  execution: ClaimedResearchExecution;
  audit: (
    tx: AppTxExecutor,
    workspaceId: string,
    jobId: string,
    outcome: "succeeded" | "partial" | "failed" | "cancelled",
  ) => Promise<void>;
}): Promise<boolean> {
  const beforeWrite = () =>
    assertServiceCapability(input.capability, "intelligence.jobs.run");
  beforeWrite();
  const locked = await input.repository.lockResearchTerminalExecution(
    input.tx,
    input.execution,
  );
  beforeWrite();
  if (
    !locked ||
    locked.workspace_id !== input.execution.workspaceId ||
    locked.id !== input.execution.jobId ||
    locked.requested_by !== input.execution.requestedBy ||
    locked.provider !== input.execution.provider ||
    locked.type !== input.execution.type ||
    locked.billing_reference !== input.execution.reservationId ||
    locked.attempt !== input.execution.attempt ||
    locked.fencing_token !== input.execution.fencingToken ||
    locked.state !== "running"
  )
    return false;
  const expired = await input.repository.expireClaimedResearchExecution(
    input.tx,
    { ...input.execution, beforeWrite },
  );
  if (!expired) return false;
  await input.audit(
    input.tx,
    input.execution.workspaceId,
    input.execution.jobId,
    "failed",
  );
  return true;
}
