import "server-only";
import type { CampaignSnapshot } from "../domain/advertising";
import type {
  AdvertisingProvider,
  ProviderDispatchContext,
  ProviderDispatchStep,
  ProviderStepResult,
} from "../domain/provider";
import {
  MAX_RUN_MS,
  MAX_RUN_OPERATIONS,
  OPERATION_LEASE_MS,
} from "./operations";

export type RunnerStep = {
  ordinal: number;
  kind: string;
  state: "prepared" | "dispatching" | "confirmed" | "rejected" | "unknown";
  request: ProviderDispatchStep;
  providerId: string | null;
  parentProviderId: string | null;
  fence: number;
};

export type RunnerOperation = {
  id: string;
  workspaceId: string;
  campaignId: string;
  actorId: string;
  intentGeneration: number;
  kind: "create_paused" | "activate";
  state:
    | "queued"
    | "running"
    | "reconciliation_required"
    | "accepted"
    | "rejected"
    | "manual_resolution_required";
  fence: number;
  snapshot: CampaignSnapshot | Record<string, unknown>;
  snapshotHash: string;
  dependencyVersions?: Record<string, unknown>;
  accountRevision: number;
  connectionRevision: number;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  dispatchStartedAt: Date | null;
  outcome?: Record<string, unknown> | null;
  steps: RunnerStep[];
  reconciliationOnly?: boolean;
};

export type RunnerRepository = {
  claim(input: {
    workerId: string;
    now: Date;
    leaseMs: number;
  }): Promise<RunnerOperation | null>;
  heartbeat(input: {
    operation: RunnerOperation;
    workerId: string;
    now: Date;
    leaseMs: number;
  }): Promise<boolean>;
  reserve(input: {
    operation: RunnerOperation;
    step: RunnerStep;
    workerId: string;
    now: Date;
  }): Promise<boolean>;
  record(input: {
    operation: RunnerOperation;
    step: RunnerStep;
    workerId: string;
    result: ProviderStepResult;
    now: Date;
  }): Promise<boolean>;
  finish(input: {
    operation: RunnerOperation;
    workerId: string;
    state:
      | "accepted"
      | "reconciliation_required"
      | "rejected"
      | "manual_resolution_required";
    outcome: Record<string, unknown>;
    safeError?: string;
    reconcileDelayMs?: number;
    now: Date;
  }): Promise<boolean>;
  quarantineExpired?(input: { now: Date; limit: number }): Promise<number>;
};

export type RunnerAuthorization = (input: {
  workspaceId: string;
  actorId: string;
  campaignId: string;
  operationId: string;
  snapshot: CampaignSnapshot | Record<string, unknown>;
  dependencyVersions?: Record<string, unknown>;
  accountRevision: number;
  connectionRevision: number;
  signal: AbortSignal;
}) => Promise<{ allowed: boolean; token?: string; safeReason?: string }>;

export type PausedVerification = (input: {
  provider: AdvertisingProvider;
  token: string;
  snapshot: CampaignSnapshot;
  dependencyVersions?: Record<string, unknown>;
  providerIds: ReadonlyMap<string, string>;
  signal: AbortSignal;
}) => Promise<{
  confirmedPaused: boolean;
  safeReason?: string;
  evidence?: Record<string, unknown>;
}>;

export type ActivationVerification = (input: {
  operation: RunnerOperation;
  provider: AdvertisingProvider;
  token: string;
  completedStepOrdinals: number[];
  nextStep: RunnerStep;
  signal: AbortSignal;
}) => Promise<{
  eligible: boolean;
  safeReason?: string;
  evidence?: Record<string, unknown>;
}>;

export type ActivatedVerification = (input: {
  operation: RunnerOperation;
  provider: AdvertisingProvider;
  token: string;
  signal: AbortSignal;
}) => Promise<{
  confirmedActive: boolean;
  safeReason?: string;
  evidence?: Record<string, unknown>;
}>;

export type ReadOnlyReconciliation = (input: {
  operation: RunnerOperation;
  provider: AdvertisingProvider;
  token: string;
  signal: AbortSignal;
}) => Promise<{
  state: "accepted" | "no_effect" | "unresolved" | "manual_resolution_required";
  safeReason?: string;
  evidence?: Record<string, unknown>;
  providerEnforcedFenceOrExpiry?: boolean;
  originalDispatcherQuiesced?: boolean;
  authoritativeNoEffects?: boolean;
}>;

export type RunnerInput = {
  repository: RunnerRepository;
  provider: AdvertisingProvider;
  authorize: RunnerAuthorization;
  verifyPaused: PausedVerification;
  verifyActivation?: ActivationVerification;
  verifyActivated?: ActivatedVerification;
  reconcile?: ReadOnlyReconciliation;
  dispatchContext?: (
    operation: RunnerOperation,
    signal: AbortSignal,
  ) => ProviderDispatchContext;
  workerId: string;
  now?: () => Date;
  maxOperations?: number;
  maxDurationMs?: number;
};

/**
 * Server-only bounded worker. Database reservations and results are separate
 * repository calls; no transaction remains open across provider I/O. Anything
 * that may have crossed the dispatch boundary becomes reconciliation-only.
 */
export async function runAdvertisingOperations(input: RunnerInput) {
  const now = input.now ?? (() => new Date());
  const startedAt = now().getTime();
  const monotonicStartedAt = performance.now();
  const maxOps = Math.max(
    1,
    Math.min(input.maxOperations ?? MAX_RUN_OPERATIONS, MAX_RUN_OPERATIONS),
  );
  const maxMs = Math.max(
    1,
    Math.min(input.maxDurationMs ?? MAX_RUN_MS, MAX_RUN_MS),
  );
  const deadlineSignal = AbortSignal.timeout(maxMs);
  const remainingBudgetMs = () =>
    Math.min(
      maxMs - (now().getTime() - startedAt),
      maxMs - (performance.now() - monotonicStartedAt),
    );
  const results: Array<{
    operationId: string;
    state: string;
    detail?: string;
  }> = [];
  const finish = async (
    finishInput: Parameters<RunnerRepository["finish"]>[0],
  ) => {
    const persisted = await input.repository.finish(finishInput);
    if (!persisted)
      throw new Error("Advertising operation finish was not persisted.");
  };

  for (
    let count = 0;
    count < maxOps && now().getTime() - startedAt < maxMs;
    count += 1
  ) {
    const operation = await input.repository.claim({
      workerId: input.workerId,
      now: now(),
      leaseMs: OPERATION_LEASE_MS,
    });
    if (!operation) break;
    if (
      operation.kind === "activate" &&
      (!input.verifyActivation || !input.verifyActivated)
    ) {
      await finish({
        operation,
        workerId: input.workerId,
        state: "manual_resolution_required",
        outcome: {
          reason:
            "Activation runner is not enabled for this provider contract.",
        },
        safeError: "Activation provider contract is unavailable.",
        now: now(),
      });
      results.push({
        operationId: operation.id,
        state: "manual_resolution_required",
      });
      continue;
    }
    const snapshot = operation.snapshot as CampaignSnapshot;
    const auth = await input.authorize({
      workspaceId: operation.workspaceId,
      actorId: operation.actorId,
      campaignId: operation.campaignId,
      operationId: operation.id,
      snapshot,
      dependencyVersions: operation.dependencyVersions,
      accountRevision: operation.accountRevision,
      connectionRevision: operation.connectionRevision,
      signal: deadlineSignal,
    });
    if (!auth.allowed || !auth.token) {
      if (operation.reconciliationOnly) {
        await finish({
          operation,
          workerId: input.workerId,
          state: "reconciliation_required",
          outcome: {
            ...(operation.outcome ?? {}),
            authorizationUnavailable: true,
          },
          safeError:
            auth.safeReason ??
            "Authorization or provider access is unavailable; the uncertain outcome remains blocked.",
          reconcileDelayMs: 30_000,
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: "reconciliation_required",
        });
        continue;
      }
      await finish({
        operation,
        workerId: input.workerId,
        state: "rejected",
        outcome: {
          reason:
            auth.safeReason ?? "Fresh authorization or prerequisites failed.",
        },
        safeError:
          auth.safeReason ??
          "Authorization or prerequisites changed before dispatch.",
        now: now(),
      });
      results.push({ operationId: operation.id, state: "rejected" });
      continue;
    }
    if (operation.reconciliationOnly) {
      if (!input.reconcile) {
        await finish({
          operation,
          workerId: input.workerId,
          state: "manual_resolution_required",
          outcome: {
            reason: "Read-only reconciliation contract is unavailable.",
          },
          safeError: "This operation requires manual provider reconciliation.",
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: "manual_resolution_required",
        });
        continue;
      }
      const previousAttempts = Number(
        operation.outcome?.reconcileAttempts ?? 0,
      );
      if (previousAttempts >= 10) {
        await finish({
          operation,
          workerId: input.workerId,
          state: "manual_resolution_required",
          outcome: {
            ...(operation.outcome ?? {}),
            reconcileAttempts: previousAttempts,
          },
          safeError:
            "Automatic reconciliation limit reached; manual provider review is required.",
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: "manual_resolution_required",
        });
        continue;
      }
      const result = await input.reconcile({
        operation,
        provider: input.provider,
        token: auth.token,
        signal: deadlineSignal,
      });
      if (result.state === "accepted") {
        await finish({
          operation,
          workerId: input.workerId,
          state: "accepted",
          outcome: { reconciled: true, evidence: result.evidence ?? null },
          now: now(),
        });
        results.push({ operationId: operation.id, state: "accepted" });
        continue;
      }
      if (result.state === "no_effect") {
        const safeProof =
          result.providerEnforcedFenceOrExpiry === true ||
          (result.originalDispatcherQuiesced === true &&
            result.authoritativeNoEffects === true);
        if (safeProof) {
          await finish({
            operation,
            workerId: input.workerId,
            state: "rejected",
            outcome: {
              reconciled: true,
              provenNoEffect: true,
              evidence: result.evidence ?? null,
            },
            safeError: result.safeReason,
            now: now(),
          });
          results.push({ operationId: operation.id, state: "rejected" });
          continue;
        }
      }
      const attempts = previousAttempts + 1;
      const state =
        result.state === "manual_resolution_required" || attempts >= 10
          ? "manual_resolution_required"
          : "reconciliation_required";
      const delay = Math.min(
        30 * 60_000,
        30_000 * 2 ** Math.min(attempts - 1, 6),
      );
      await finish({
        operation,
        workerId: input.workerId,
        state,
        outcome: {
          reconciled: true,
          reconcileAttempts: attempts,
          reason: result.safeReason ?? "Provider outcome remains unknown.",
          evidence: result.evidence ?? null,
        },
        safeError:
          result.safeReason ??
          "Provider absence alone cannot prove that a delayed request will not arrive.",
        reconcileDelayMs: delay,
        now: now(),
      });
      results.push({ operationId: operation.id, state });
      continue;
    }

    const providerIds = new Map<string, string>();
    let priorEffect = false;
    let stopped = false;
    for (const step of operation.steps.sort((a, b) => a.ordinal - b.ordinal)) {
      if (now().getTime() - startedAt >= maxMs - 20_000) {
        const state = priorEffect ? "reconciliation_required" : "rejected";
        await finish({
          operation,
          workerId: input.workerId,
          state,
          outcome: {
            reason: "Invocation budget reached before the next provider step.",
            priorEffect,
          },
          safeError:
            "The bounded runner window ended before another provider write.",
          now: now(),
        });
        results.push({ operationId: operation.id, state });
        stopped = true;
        break;
      }
      if (step.state !== "prepared") {
        await finish({
          operation,
          workerId: input.workerId,
          state: "reconciliation_required",
          outcome: {
            reason: "A prior dispatch reservation already exists.",
            ordinal: step.ordinal,
          },
          safeError: "A reserved provider step needs reconciliation.",
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: "reconciliation_required",
        });
        stopped = true;
        break;
      }
      const fresh = await input.authorize({
        workspaceId: operation.workspaceId,
        actorId: operation.actorId,
        campaignId: operation.campaignId,
        operationId: operation.id,
        snapshot,
        dependencyVersions: operation.dependencyVersions,
        accountRevision: operation.accountRevision,
        connectionRevision: operation.connectionRevision,
        signal: deadlineSignal,
      });
      if (!fresh.allowed || !fresh.token) {
        await finish({
          operation,
          workerId: input.workerId,
          state: priorEffect ? "reconciliation_required" : "rejected",
          outcome: {
            reason: fresh.safeReason ?? "Fresh dispatch check failed.",
            priorEffect,
          },
          safeError:
            fresh.safeReason ??
            "Authorization or a launch prerequisite changed.",
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: priorEffect ? "reconciliation_required" : "rejected",
        });
        stopped = true;
        break;
      }
      const heartbeat = await input.repository.heartbeat({
        operation,
        workerId: input.workerId,
        now: now(),
        leaseMs: OPERATION_LEASE_MS,
      });
      if (!heartbeat) {
        await finish({
          operation,
          workerId: input.workerId,
          state: "reconciliation_required",
          outcome: {
            reason: "Lease ownership expired before the external request.",
            ordinal: step.ordinal,
          },
          safeError:
            "Operation ownership could not be renewed; reconcile before continuing.",
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: "reconciliation_required",
        });
        stopped = true;
        break;
      }
      if (operation.kind === "activate") {
        const eligibility = await input.verifyActivation?.({
          operation,
          provider: input.provider,
          token: fresh.token,
          completedStepOrdinals: operation.steps
            .filter((candidate) => candidate.state === "confirmed")
            .map((candidate) => candidate.ordinal),
          nextStep: step,
          signal: deadlineSignal,
        });
        if (!eligibility?.eligible) {
          const safeError =
            eligibility?.safeReason ??
            "Fresh hierarchy, status, budget, schedule or dependency verification failed.";
          await finish({
            operation,
            workerId: input.workerId,
            state: priorEffect ? "reconciliation_required" : "rejected",
            outcome: {
              reason: safeError,
              beforeOrdinal: step.ordinal,
              evidence: eligibility?.evidence ?? null,
            },
            safeError,
            now: now(),
          });
          results.push({
            operationId: operation.id,
            state: priorEffect ? "reconciliation_required" : "rejected",
          });
          stopped = true;
          break;
        }
      }
      const boundaryAuth =
        operation.kind === "activate"
          ? await input.authorize({
              workspaceId: operation.workspaceId,
              actorId: operation.actorId,
              campaignId: operation.campaignId,
              operationId: operation.id,
              snapshot,
              dependencyVersions: operation.dependencyVersions,
              accountRevision: operation.accountRevision,
              connectionRevision: operation.connectionRevision,
              signal: deadlineSignal,
            })
          : fresh;
      if (!boundaryAuth.allowed || !boundaryAuth.token) {
        const safeError =
          boundaryAuth.safeReason ??
          "Launch authority or prerequisites changed at the dispatch boundary.";
        await finish({
          operation,
          workerId: input.workerId,
          state: priorEffect ? "reconciliation_required" : "rejected",
          outcome: {
            reason: safeError,
            beforeOrdinal: step.ordinal,
            priorEffect,
          },
          safeError,
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: priorEffect ? "reconciliation_required" : "rejected",
        });
        stopped = true;
        break;
      }
      const dispatchToken = boundaryAuth.token;
      const finalHeartbeat = await input.repository.heartbeat({
        operation,
        workerId: input.workerId,
        now: now(),
        leaseMs: OPERATION_LEASE_MS,
      });
      if (!finalHeartbeat) {
        await finish({
          operation,
          workerId: input.workerId,
          state: "reconciliation_required",
          outcome: {
            reason: "Lease expired during final provider verification.",
            ordinal: step.ordinal,
          },
          safeError:
            "Operation ownership could not be renewed; reconcile before continuing.",
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: "reconciliation_required",
        });
        stopped = true;
        break;
      }
      if (now().getTime() - startedAt >= maxMs) {
        const state = priorEffect ? "reconciliation_required" : "rejected";
        await finish({
          operation,
          workerId: input.workerId,
          state,
          outcome: {
            reason:
              "Invocation budget expired during final provider verification.",
            ordinal: step.ordinal,
            priorEffect,
          },
          safeError:
            "The provider step was not reserved because the bounded runner window expired.",
          now: now(),
        });
        results.push({ operationId: operation.id, state });
        stopped = true;
        break;
      }
      const reserved = await input.repository.reserve({
        operation,
        step,
        workerId: input.workerId,
        now: now(),
      });
      if (!reserved) {
        await finish({
          operation,
          workerId: input.workerId,
          state: "reconciliation_required",
          outcome: {
            reason: "Could not prove current step ownership.",
            ordinal: step.ordinal,
          },
          safeError: "Step ownership changed; reconcile before continuing.",
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: "reconciliation_required",
        });
        stopped = true;
        break;
      }
      let response: ProviderStepResult;
      try {
        // Reservation can block on another transaction. Its successful commit
        // does not extend this invocation's budget or authorize a late HTTP call.
        const remaining = remainingBudgetMs();
        if (remaining <= 0 || deadlineSignal.aborted) {
          response = {
            state: "unknown",
            safeError:
              "The invocation deadline ended after reservation; no provider call was started, and the reservation requires reconciliation.",
          };
        } else {
          const transportSignal = AbortSignal.any([
            deadlineSignal,
            AbortSignal.timeout(Math.max(1, Math.ceil(remaining))),
          ]);
          const context = input.dispatchContext?.(operation, transportSignal);
          if (remainingBudgetMs() <= 0 || transportSignal.aborted) {
            response = {
              state: "unknown",
              safeError:
                "The invocation deadline ended before provider transport; the existing reservation remains unresolved.",
            };
          } else {
            response = await input.provider.dispatchStep(
              dispatchToken,
              step.request,
              providerIds,
              context,
              transportSignal,
            );
          }
        }
      } catch {
        response = {
          state: "unknown",
          safeError:
            "Provider response was not received; reconcile before further writes.",
        };
      }
      const persisted = await input.repository.record({
        operation,
        step,
        workerId: input.workerId,
        result: response,
        now: now(),
      });
      if (!persisted) {
        results.push({
          operationId: operation.id,
          state: "reconciliation_required",
          detail:
            "A stale worker result was retained as non-authoritative evidence.",
        });
        stopped = true;
        break;
      }
      if (response.state !== "confirmed") {
        const state =
          priorEffect || response.state === "unknown"
            ? "reconciliation_required"
            : "rejected";
        await finish({
          operation,
          workerId: input.workerId,
          state,
          outcome: {
            reason: response.safeError ?? response.state,
            ordinal: step.ordinal,
            priorEffect,
          },
          safeError:
            response.safeError ??
            (state === "reconciliation_required"
              ? "Provider effect is not fully resolved."
              : "Provider definitively rejected the first step."),
          now: now(),
        });
        results.push({ operationId: operation.id, state });
        stopped = true;
        break;
      }
      step.state = "confirmed";
      step.providerId = response.providerId ?? null;
      step.parentProviderId = response.parentProviderId ?? null;
      priorEffect = true;
      providerIds.set(step.request.providerKey, response.providerId ?? "");
      if (!response.providerId) {
        await finish({
          operation,
          workerId: input.workerId,
          state: "reconciliation_required",
          outcome: {
            reason: "Provider confirmation lacked a remote identifier.",
            ordinal: step.ordinal,
          },
          safeError: "Provider accepted a step without a usable identifier.",
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: "reconciliation_required",
        });
        stopped = true;
        break;
      }
    }
    if (stopped) continue;
    if (operation.kind === "activate") {
      const verification = await input.verifyActivated?.({
        operation,
        provider: input.provider,
        token: auth.token,
        signal: deadlineSignal,
      });
      if (
        now().getTime() - startedAt >= maxMs ||
        !verification?.confirmedActive
      ) {
        await finish({
          operation,
          workerId: input.workerId,
          state: "reconciliation_required",
          outcome: {
            reason:
              verification?.safeReason ??
              "Complete active hierarchy readback is missing.",
            evidence: verification?.evidence ?? null,
          },
          safeError:
            verification?.safeReason ??
            "Activation outcome requires read-only reconciliation.",
          now: now(),
        });
        results.push({
          operationId: operation.id,
          state: "reconciliation_required",
        });
        continue;
      }
      await finish({
        operation,
        workerId: input.workerId,
        state: "accepted",
        outcome: {
          providerStatus: "ACTIVE",
          evidence: verification.evidence ?? null,
        },
        now: now(),
      });
      results.push({ operationId: operation.id, state: "accepted" });
      continue;
    }
    const verification = await input.verifyPaused({
      provider: input.provider,
      token: auth.token,
      snapshot: snapshot as CampaignSnapshot,
      dependencyVersions: operation.dependencyVersions,
      providerIds,
      signal: deadlineSignal,
    });
    if (now().getTime() - startedAt >= maxMs || !verification.confirmedPaused) {
      await finish({
        operation,
        workerId: input.workerId,
        state: "reconciliation_required",
        outcome: {
          reason:
            verification.safeReason ??
            "Paused hierarchy verification did not confirm exact membership and status.",
          evidence: verification.evidence ?? null,
        },
        safeError:
          verification.safeReason ??
          "Provider acceptance and paused status are not fully verified.",
        now: now(),
      });
      results.push({
        operationId: operation.id,
        state: "reconciliation_required",
      });
      continue;
    }
    await finish({
      operation,
      workerId: input.workerId,
      state: "accepted",
      outcome: {
        providerStatus: "PAUSED",
        providerIds: Object.fromEntries(providerIds),
        verification: verification.evidence ?? null,
      },
      now: now(),
    });
    results.push({ operationId: operation.id, state: "accepted" });
  }
  return { processed: results.length, results, bounded: true };
}
