import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import {
  type PilotOAuthExpiryRequest,
  type PilotOAuthExpiryResult,
  pilotOAuthExpiryRequestSchema,
} from "./pilot-oauth-recovery-contract";

export type PilotOAuthExpiryLocator = Readonly<{
  workspaceId: string;
  flowId: string;
  revision: string;
  expiresAt: string;
}>;
export type PilotOAuthExpiryBudget = Readonly<{
  deadlineAtMs: number;
  signal?: AbortSignal;
}>;
export class PilotOAuthExpiryBudgetError extends Error {
  constructor() {
    super("OAuth expiry worker budget exhausted.");
    this.name = "PilotOAuthExpiryBudgetError";
  }
}
export function assertPilotOAuthExpiryBudget(
  budget: PilotOAuthExpiryBudget,
): number {
  const remaining = Math.floor(budget.deadlineAtMs - Date.now());
  if (budget.signal?.aborted || remaining <= 0)
    throw new PilotOAuthExpiryBudgetError();
  return remaining;
}
type Dependencies = Readonly<{
  discover: (
    capability: ServiceCapability,
    limit: number,
    budget: PilotOAuthExpiryBudget,
  ) => Promise<readonly PilotOAuthExpiryLocator[]>;
  close: (
    capability: ServiceCapability,
    locator: PilotOAuthExpiryLocator,
    budget: PilotOAuthExpiryBudget,
  ) => Promise<"closed" | "unchanged" | "blocked">;
  checkpoint: (
    capability: ServiceCapability,
    locator: PilotOAuthExpiryLocator,
    budget: PilotOAuthExpiryBudget,
  ) => Promise<void>;
  finish: (
    capability: ServiceCapability,
    budget: PilotOAuthExpiryBudget,
  ) => Promise<void>;
}>;
export function createPilotOAuthExpiryWorker(deps: Dependencies) {
  return async function run(
    capability: ServiceCapability,
    raw: PilotOAuthExpiryRequest = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<PilotOAuthExpiryResult> {
    assertServiceCapability(capability, "publishing.jobs.run");
    const input = pilotOAuthExpiryRequestSchema.parse(raw);
    const budget = {
      deadlineAtMs: Date.now() + input.maxRuntimeMs,
      ...(options.signal ? { signal: options.signal } : {}),
    };
    const result = {
      scanned: 0,
      closed: 0,
      unchanged: 0,
      blocked: 0,
      budgetExhausted: false,
    };
    try {
      let candidates: readonly PilotOAuthExpiryLocator[];
      try {
        assertPilotOAuthExpiryBudget(budget);
        candidates = await deps.discover(capability, input.maxFlows, budget);
      } catch (error) {
        if (error instanceof PilotOAuthExpiryBudgetError) {
          result.budgetExhausted = true;
          return result;
        }
        throw error;
      }
      for (const locator of candidates) {
        assertServiceCapability(capability, "publishing.jobs.run");
        let state: "closed" | "unchanged" | "blocked";
        try {
          assertPilotOAuthExpiryBudget(budget);
          result.scanned++;
          state = await deps.close(capability, locator, budget);
        } catch (error) {
          if (error instanceof PilotOAuthExpiryBudgetError) {
            result.budgetExhausted = true;
            break;
          }
          state = "blocked";
        }
        result[state]++;
        // A failed checkpoint is operational failure, never another blocked
        // flow. Stop; the next healthy lease replays only uncheckpointed work.
        try {
          await deps.checkpoint(capability, locator, budget);
        } catch (error) {
          if (error instanceof PilotOAuthExpiryBudgetError) {
            result.budgetExhausted = true;
            break;
          }
          throw error;
        }
      }
      return result;
    } finally {
      try {
        await deps.finish(capability, budget);
      } catch {
        // Checkpoints already committed or the original failure propagates.
        // Failure to release cannot advance the cursor; its bounded lease expires.
      }
    }
  };
}
