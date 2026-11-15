import "server-only";
import { sql } from "drizzle-orm";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { createPilotPublishingConnectionFactory } from "@/modules/billing/infrastructure/pilot-publishing-connection-runtime";
import {
  assertPilotOAuthExpiryBudget,
  createPilotOAuthExpiryWorker,
  type PilotOAuthExpiryBudget,
  PilotOAuthExpiryBudgetError,
} from "../application/pilot-oauth-expiry-worker";
import type { PilotOAuthExpiryRequest } from "../application/pilot-oauth-recovery-contract";
import {
  checkpointPilotOAuthExpiryProgress,
  claimPilotOAuthExpiryProgress,
  type PilotOAuthExpiryProgressLease,
  releasePilotOAuthExpiryProgress,
} from "./pilot-oauth-expiry-progress";
import { closeKnownExpiredPilotOAuthInTransaction } from "./pilot-oauth-expiry-terminal";
import {
  bindingFromPilotFlow,
  PilotOAuthRepository,
} from "./pilot-oauth-repository";

function postgresCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  if ("code" in error && typeof error.code === "string") return error.code;
  return "cause" in error ? postgresCode(error.cause) : undefined;
}
async function budgeted<T>(
  database: AppDb,
  capability: ServiceCapability,
  budget: PilotOAuthExpiryBudget,
  run: (tx: AppTx) => Promise<T>,
): Promise<T> {
  assertServiceCapability(capability, "publishing.jobs.run");
  assertPilotOAuthExpiryBudget(budget);
  let lockBudgetIsDeadline = false;
  try {
    return await database.transaction(async (tx) => {
      const remaining = assertPilotOAuthExpiryBudget(budget);
      lockBudgetIsDeadline = remaining <= 1000;
      await tx.execute(
        sql`SELECT set_config('statement_timeout',${String(remaining)},true),set_config('lock_timeout',${String(Math.min(remaining, 1000))},true)`,
      );
      return run(tx);
    });
  } catch (error) {
    const code = postgresCode(error);
    if (
      code === "57014" ||
      (code === "55P03" &&
        (lockBudgetIsDeadline ||
          budget.signal?.aborted ||
          Date.now() >= budget.deadlineAtMs))
    )
      throw new PilotOAuthExpiryBudgetError();
    throw error;
  }
}
/** Mounted capability-first runtime. Durable progress coordinates bounded
 * scans; only the original terminal producer/factory can close a flow. */
export function createPilotOAuthExpiryRuntime(database: AppDb) {
  const factory = createPilotPublishingConnectionFactory();
  const leases = new WeakMap<
    PilotOAuthExpiryBudget,
    PilotOAuthExpiryProgressLease
  >();
  return createPilotOAuthExpiryWorker({
    discover: async (capability, limit, budget) => {
      const lease = await budgeted(database, capability, budget, (tx) =>
        claimPilotOAuthExpiryProgress(
          tx,
          capability,
          limit,
          Math.min(31_000, assertPilotOAuthExpiryBudget(budget) + 1000),
        ),
      );
      if (!lease) return [];
      leases.set(budget, lease);
      return lease.candidates;
    },
    checkpoint: async (capability, locator, budget) => {
      const lease = leases.get(budget);
      if (!lease) throw new Error("expiry_progress_lease_missing");
      lease.version = await budgeted(database, capability, budget, (tx) =>
        checkpointPilotOAuthExpiryProgress(tx, capability, lease, locator),
      );
    },
    finish: async (capability, budget) => {
      const lease = leases.get(budget);
      if (!lease) return;
      try {
        await budgeted(database, capability, budget, (tx) =>
          releasePilotOAuthExpiryProgress(tx, capability, lease),
        );
      } finally {
        leases.delete(budget);
      }
    },
    close: (capability, locator, budget) =>
      budgeted(database, capability, budget, async (tx) => {
        const flow = await new PilotOAuthRepository(
          tx,
          locator.workspaceId,
        ).flow(locator.flowId);
        if (
          !flow ||
          flow.revision !== locator.revision ||
          flow.terminalResultId ||
          !["pending", "selecting"].includes(flow.status)
        )
          return "unchanged";
        return factory.withOriginalTerminalInTransaction(
          tx,
          capability,
          bindingFromPilotFlow(flow),
          async (scope) => {
            assertPilotOAuthExpiryBudget(budget);
            return closeKnownExpiredPilotOAuthInTransaction(
              tx,
              capability,
              scope,
              flow,
              budget,
            );
          },
        );
      }),
  });
}
export function runDefaultPilotOAuthExpiryBatch(
  capability: ServiceCapability,
  input: PilotOAuthExpiryRequest = {},
  options: { signal?: AbortSignal } = {},
) {
  assertServiceCapability(capability, "publishing.jobs.run");
  return createPilotOAuthExpiryRuntime(getDb())(capability, input, options);
}
export function runPilotOAuthExpiryFromCli(
  input: PilotOAuthExpiryRequest = {},
) {
  const capability = serviceCapabilityForCli("publishing.jobs.run");
  return runDefaultPilotOAuthExpiryBatch(capability, input);
}
