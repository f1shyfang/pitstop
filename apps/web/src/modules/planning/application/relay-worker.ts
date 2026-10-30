import "server-only";
import { IdentityError } from "@/lib/api/errors";
import type { BrandConsumerSnapshotV2 } from "@/modules/brand/domain/consumer-snapshot";
import {
  validateAngleDescription,
  validateAngleName,
} from "../domain/contracts";
import {
  type RelayGateway,
  RelayGatewayError,
  type RelayOperation,
} from "../infrastructure/relay-gateway";
import { classifyDispatchFailure } from "./attempt-safety";

export type RelayJob = {
  requestId: string;
  workspaceId: string;
  initiatorId: string;
  attemptId: string;
  attemptNumber: number;
  kind: "chat" | "angle_suggestion";
  input: unknown;
  brandSnapshot?: BrandConsumerSnapshotV2 | null;
  leaseToken: string;
  leaseExpiresAt: Date;
  providerOperationId?: string | null;
};

export interface RelayJobStore {
  recoverExpired(limit: number): Promise<number>;
  claim(limit: number, leaseMs: number): Promise<RelayJob[]>;
  claimReconciliation(limit: number, leaseMs: number): Promise<RelayJob[]>;
  authorize(job: RelayJob): Promise<"allowed" | "denied" | "unavailable">;
  /** Persist the Billing reservation in the fenced attempt before the write-ahead dispatch marker. */
  recordReservation(job: RelayJob, reservationId: string): Promise<boolean>;
  markDispatchPossible(job: RelayJob): Promise<boolean>;
  recordOperation(job: RelayJob, operationId: string): Promise<void>;
  recordAttemptFailure(
    job: RelayJob,
    phase: "confirmed_no_execution" | "unknown",
    errorCode: string,
  ): Promise<void>;
  finish(
    job: RelayJob,
    operation: RelayOperation,
    validated: ValidatedRelayOutput,
  ): Promise<boolean>;
  scheduleReconcile(
    job: RelayJob,
    operationId: string,
    runAt: Date,
  ): Promise<void>;
  recordInvalidCompletion(
    job: RelayJob,
    operationId: string,
    errorCode: string,
  ): Promise<void>;
  queueSettlement(
    job: RelayJob,
    input:
      | {
          action: "capture";
          reservationId: string;
          deliveryReference: string;
          units: number;
        }
      | { action: "release"; reservationId: string; reason: string }
      | { action: "retain"; reservationId: string },
  ): Promise<void>;
  pendingSettlements(limit: number): Promise<RelaySettlement[]>;
  finishSettlement(
    input: RelaySettlement,
    outcome: "succeeded" | "unknown",
  ): Promise<void>;
  setTerminal(
    job: RelayJob,
    state: "denied" | "unavailable",
    code: string,
  ): Promise<void>;
}

export type RelaySettlement = {
  id: string;
  initiatorId: string;
  workspaceId: string;
  requestId: string;
  attemptId: string;
  reservationId: string;
  action: "capture" | "release" | "retain";
  deliveryReference: string | null;
  units: number | null;
  reason: string | null;
  leaseToken: string;
};

export interface PlanningBillingPort {
  reserve(input: {
    workspaceId: string;
    requestId: string;
    attemptId: string;
    idempotencyKey: string;
  }): Promise<{ reservationId: string } | { unavailable: true }>;
  capture(input: {
    reservationId: string;
    deliveryReference: string;
    units: number;
  }): Promise<void>;
  release(input: { reservationId: string; reason: string }): Promise<void>;
  retainForReconciliation(input: {
    reservationId: string;
    requestId: string;
  }): Promise<void>;
}

export type ValidatedRelayOutput =
  | {
      kind: "chat";
      text: string;
      proposal?: {
        objectiveText?: string;
        audienceId?: string;
        angleIds?: string[];
      };
    }
  | {
      kind: "angle_suggestion";
      suggestions: Array<{ name: string; description: string }>;
    };

export function capturedPromotionHasExpired(
  snapshot: BrandConsumerSnapshotV2,
  at: Date,
): boolean {
  const lastDay = snapshot.promotion?.lastDay;
  return Boolean(
    lastDay &&
      Number.isFinite(at.getTime()) &&
      at.toISOString().slice(0, 10) > lastDay,
  );
}

function isExpectedWorkspaceDenial(error: unknown): boolean {
  return error instanceof IdentityError && error.code === "NOT_FOUND";
}

export function validateRelayOutput(
  kind: RelayJob["kind"],
  value: unknown,
): ValidatedRelayOutput {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("INVALID_PROVIDER_RESULT");
  const output = value as Record<string, unknown>;
  if (kind === "chat") {
    if (
      typeof output.text !== "string" ||
      !output.text.trim() ||
      [...output.text].length > 16_000
    )
      throw new Error("INVALID_PROVIDER_RESULT");
    if (output.proposal !== undefined) {
      if (
        !output.proposal ||
        typeof output.proposal !== "object" ||
        Array.isArray(output.proposal)
      )
        throw new Error("INVALID_PROVIDER_RESULT");
      const proposal = output.proposal as Record<string, unknown>;
      if (
        Object.keys(proposal).some(
          (key) => !["objectiveText", "audienceId", "angleIds"].includes(key),
        )
      )
        throw new Error("INVALID_PROVIDER_RESULT");
      if (
        proposal.objectiveText !== undefined &&
        (typeof proposal.objectiveText !== "string" ||
          [...proposal.objectiveText].length > 2000)
      )
        throw new Error("INVALID_PROVIDER_RESULT");
      if (
        proposal.audienceId !== undefined &&
        typeof proposal.audienceId !== "string"
      )
        throw new Error("INVALID_PROVIDER_RESULT");
      if (
        proposal.angleIds !== undefined &&
        (!Array.isArray(proposal.angleIds) ||
          proposal.angleIds.length > 50 ||
          proposal.angleIds.some((id) => typeof id !== "string"))
      )
        throw new Error("INVALID_PROVIDER_RESULT");
      return {
        kind,
        text: output.text,
        proposal: proposal as {
          objectiveText?: string;
          audienceId?: string;
          angleIds?: string[];
        },
      };
    }
    return { kind, text: output.text };
  }
  if (!Array.isArray(output.suggestions) || output.suggestions.length !== 5)
    throw new Error("INVALID_PROVIDER_RESULT");
  const suggestions = output.suggestions.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error("INVALID_PROVIDER_RESULT");
    const suggestion = item as Record<string, unknown>;
    const { name, normalizedName } = validateAngleName(suggestion.name);
    const description = validateAngleDescription(suggestion.description, false);
    return { name, normalizedName, description };
  });
  if (new Set(suggestions.map((item) => item.normalizedName)).size !== 5)
    throw new Error("INVALID_PROVIDER_RESULT");
  return {
    kind,
    suggestions: suggestions.map(({ name, description }) => ({
      name,
      description,
    })),
  };
}

/** A server-only bounded invocation. A root-owned scheduler must call this; route handlers never fire jobs inline. */
export async function runRelayBatch(input: {
  store: RelayJobStore;
  billing: PlanningBillingPort;
  gateway: RelayGateway | null;
  maxJobs?: number;
  now?: () => Date;
}): Promise<{
  recovered: number;
  claimed: number;
  reconciled: number;
  completed: number;
  unavailable: number;
  failed: number;
}> {
  const maxJobs = Math.max(1, Math.min(input.maxJobs ?? 5, 5));
  const recovered = await input.store.recoverExpired(maxJobs);
  const jobs = await input.store.claim(maxJobs, 120_000);
  let completed = 0;
  let unavailable = 0;
  let failed = 0;
  let reconciled = 0;
  for (const job of jobs) {
    if (!input.gateway) {
      try {
        await input.store.setTerminal(
          job,
          "unavailable",
          "GATEWAY_UNAVAILABLE",
        );
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
      unavailable++;
      continue;
    }
    let authorization: "allowed" | "denied" | "unavailable";
    try {
      authorization = await input.store.authorize(job);
    } catch (error) {
      if (isExpectedWorkspaceDenial(error)) continue;
      throw error;
    }
    if (authorization !== "allowed") {
      const state = authorization === "denied" ? "denied" : "unavailable";
      try {
        await input.store.setTerminal(
          job,
          state,
          authorization === "denied"
            ? "ENTITLEMENT_DENIED"
            : "DEPENDENCY_UNAVAILABLE",
        );
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
      if (state === "unavailable") unavailable++;
      continue;
    }
    if (
      job.brandSnapshot &&
      capturedPromotionHasExpired(
        job.brandSnapshot,
        (input.now ?? (() => new Date()))(),
      )
    ) {
      try {
        await input.store.setTerminal(
          job,
          "unavailable",
          "BRAND_PROMOTION_EXPIRED",
        );
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
      unavailable++;
      continue;
    }
    let reservation: Awaited<ReturnType<PlanningBillingPort["reserve"]>>;
    try {
      reservation = await input.billing.reserve({
        workspaceId: job.workspaceId,
        requestId: job.requestId,
        attemptId: job.attemptId,
        idempotencyKey: `${job.requestId}:${job.attemptNumber}`,
      });
    } catch {
      try {
        await input.store.setTerminal(
          job,
          "unavailable",
          "BILLING_UNAVAILABLE",
        );
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
      unavailable++;
      continue;
    }
    if ("unavailable" in reservation) {
      try {
        await input.store.setTerminal(
          job,
          "unavailable",
          "BILLING_UNAVAILABLE",
        );
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
      unavailable++;
      continue;
    }
    let reservationRecorded: boolean;
    try {
      reservationRecorded = await input.store.recordReservation(
        job,
        reservation.reservationId,
      );
    } catch (error) {
      if (isExpectedWorkspaceDenial(error)) continue;
      throw error;
    }
    if (!reservationRecorded) {
      // A failed fence means no dispatch occurred. The reservation remains auditable and
      // is released through the durable settlement outbox below.
      try {
        await input.store.queueSettlement(job, {
          action: "release",
          reservationId: reservation.reservationId,
          reason: "DISPATCH_NOT_STARTED",
        });
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
      failed++;
      continue;
    }
    if (
      job.brandSnapshot &&
      capturedPromotionHasExpired(
        job.brandSnapshot,
        (input.now ?? (() => new Date()))(),
      )
    ) {
      try {
        await input.store.setTerminal(
          job,
          "unavailable",
          "BRAND_PROMOTION_EXPIRED",
        );
        await input.store.queueSettlement(job, {
          action: "release",
          reservationId: reservation.reservationId,
          reason: "BRAND_PROMOTION_EXPIRED",
        });
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
      unavailable++;
      continue;
    }
    let dispatchMarked: boolean;
    try {
      dispatchMarked = await input.store.markDispatchPossible(job);
    } catch (error) {
      if (isExpectedWorkspaceDenial(error)) continue;
      throw error;
    }
    if (!dispatchMarked) {
      try {
        await input.store.queueSettlement(job, {
          action: "release",
          reservationId: reservation.reservationId,
          reason: "DISPATCH_NOT_STARTED",
        });
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
      failed++;
      continue;
    }
    let operation: Awaited<ReturnType<RelayGateway["dispatch"]>>;
    try {
      operation = await input.gateway.dispatch({
        requestId: job.requestId,
        attemptId: job.attemptId,
        kind: job.kind,
        input:
          job.brandSnapshot == null
            ? job.input
            : { intent: job.input, brandSnapshot: job.brandSnapshot },
        idempotencyKey: `${job.requestId}:${job.attemptNumber}`,
      });
    } catch (error) {
      if (isExpectedWorkspaceDenial(error)) continue;
      const relayError = error instanceof RelayGatewayError ? error : null;
      const state = classifyDispatchFailure(
        "dispatch_possible",
        relayError?.evidence,
      );
      try {
        await input.store.recordAttemptFailure(
          job,
          state.attempt === "confirmed_no_execution"
            ? "confirmed_no_execution"
            : "unknown",
          state.error,
        );
        if (state.attempt === "confirmed_no_execution") {
          await input.store.queueSettlement(job, {
            action: "release",
            reservationId: reservation.reservationId,
            reason: state.error,
          });
        } else {
          await input.store.queueSettlement(job, {
            action: "retain",
            reservationId: reservation.reservationId,
          });
        }
      } catch (storeError) {
        if (isExpectedWorkspaceDenial(storeError)) continue;
        throw storeError;
      }
      failed++;
      continue;
    }
    try {
      await input.store.recordOperation(job, operation.operationId);
      if (operation.state === "pending") {
        await input.store.scheduleReconcile(
          job,
          operation.operationId,
          job.leaseExpiresAt,
        );
        await input.store.queueSettlement(job, {
          action: "retain",
          reservationId: reservation.reservationId,
        });
        continue;
      }
      if (operation.state === "confirmed_no_execution") {
        await input.store.recordAttemptFailure(
          job,
          "confirmed_no_execution",
          "PROVIDER_CONFIRMED_NO_EXECUTION",
        );
        await input.store.queueSettlement(job, {
          action: "release",
          reservationId: reservation.reservationId,
          reason: "CONFIRMED_NO_EXECUTION",
        });
        failed++;
        continue;
      }
      if (operation.state === "unknown") {
        await input.store.recordAttemptFailure(
          job,
          "unknown",
          "OUTCOME_UNKNOWN",
        );
        await input.store.queueSettlement(job, {
          action: "retain",
          reservationId: reservation.reservationId,
        });
        failed++;
        continue;
      }
      let validated: ValidatedRelayOutput;
      try {
        validated = validateRelayOutput(job.kind, operation.output);
      } catch {
        await input.store.recordInvalidCompletion(
          job,
          operation.operationId,
          "INVALID_PROVIDER_RESULT",
        );
        await input.store.queueSettlement(job, {
          action: "retain",
          reservationId: reservation.reservationId,
        });
        failed++;
        continue;
      }
      if (!operation.billableDelivery)
        throw new Error("BILLABLE_DELIVERY_MISSING");
      const committed = await input.store.finish(job, operation, validated);
      if (committed) completed++;
      else {
        await input.store.queueSettlement(job, {
          action: "retain",
          reservationId: reservation.reservationId,
        });
        failed++;
      }
    } catch (error) {
      if (isExpectedWorkspaceDenial(error)) continue;
      throw error;
    }
  }
  const settlements = await input.store.pendingSettlements(maxJobs * 2);
  for (const settlement of settlements) {
    try {
      if (settlement.action === "capture") {
        if (!settlement.deliveryReference || settlement.units === null)
          throw new Error("SETTLEMENT_EVIDENCE_MISSING");
        await input.billing.capture({
          reservationId: settlement.reservationId,
          deliveryReference: settlement.deliveryReference,
          units: settlement.units,
        });
      } else if (settlement.action === "release") {
        await input.billing.release({
          reservationId: settlement.reservationId,
          reason: settlement.reason ?? "CONFIRMED_NO_EXECUTION",
        });
      } else {
        await input.billing.retainForReconciliation({
          reservationId: settlement.reservationId,
          requestId: settlement.requestId,
        });
      }
    } catch {
      try {
        await input.store.finishSettlement(settlement, "unknown");
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
      continue;
    }
    try {
      await input.store.finishSettlement(settlement, "succeeded");
    } catch (error) {
      if (isExpectedWorkspaceDenial(error)) continue;
      throw error;
    }
  }
  if (input.gateway) {
    const recoveryJobs = await input.store.claimReconciliation(
      maxJobs,
      120_000,
    );
    reconciled = recoveryJobs.length;
    for (const job of recoveryJobs) {
      let authorization: "allowed" | "denied" | "unavailable";
      try {
        authorization = await input.store.authorize(job);
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
      if (authorization !== "allowed") {
        // Keep ambiguous work blocked until current authority returns; changing it
        // to a retryable denied/unavailable state could duplicate a charged call.
        if (job.providerOperationId) {
          try {
            await input.store.scheduleReconcile(
              job,
              job.providerOperationId,
              new Date(Date.now() + 60_000),
            );
          } catch (error) {
            if (isExpectedWorkspaceDenial(error)) continue;
            throw error;
          }
        }
        continue;
      }
      if (!job.providerOperationId) {
        try {
          await input.store.recordAttemptFailure(
            job,
            "unknown",
            "OUTCOME_UNKNOWN",
          );
        } catch (error) {
          if (isExpectedWorkspaceDenial(error)) continue;
          throw error;
        }
        failed++;
        continue;
      }
      let operation: Awaited<ReturnType<RelayGateway["reconcile"]>>;
      try {
        operation = await input.gateway.reconcile(job.providerOperationId);
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        try {
          await input.store.recordAttemptFailure(
            job,
            "unknown",
            "OUTCOME_UNKNOWN",
          );
        } catch (storeError) {
          if (isExpectedWorkspaceDenial(storeError)) continue;
          throw storeError;
        }
        failed++;
        continue;
      }
      try {
        if (operation.state === "pending" || operation.state === "unknown") {
          await input.store.scheduleReconcile(
            job,
            job.providerOperationId,
            new Date(Date.now() + 60_000),
          );
          await input.store.queueSettlement(job, {
            action: "retain",
            reservationId: "__attempt_reservation__",
          });
        } else if (operation.state === "confirmed_no_execution") {
          await input.store.recordAttemptFailure(
            job,
            "confirmed_no_execution",
            "PROVIDER_CONFIRMED_NO_EXECUTION",
          );
          await input.store.queueSettlement(job, {
            action: "release",
            reservationId: "__attempt_reservation__",
            reason: "CONFIRMED_NO_EXECUTION",
          });
          failed++;
        } else {
          let validated: ValidatedRelayOutput;
          try {
            validated = validateRelayOutput(job.kind, operation.output);
          } catch {
            await input.store.recordAttemptFailure(
              job,
              "unknown",
              "OUTCOME_UNKNOWN",
            );
            failed++;
            continue;
          }
          if (await input.store.finish(job, operation, validated)) completed++;
        }
      } catch (error) {
        if (isExpectedWorkspaceDenial(error)) continue;
        throw error;
      }
    }
  }
  return {
    recovered,
    claimed: jobs.length,
    reconciled,
    completed,
    unavailable,
    failed,
  };
}
