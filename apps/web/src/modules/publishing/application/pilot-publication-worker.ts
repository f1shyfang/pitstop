import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import {
  assertPublicationBudget,
  type PublicationBatchInput,
  type PublicationBudget,
  PublicationBudgetError,
  publicationBatchSchema,
} from "./pilot-publication-contract";
export type PublicationLocator = Readonly<{
  workspaceId: string;
  operationId: string;
}>;
export function createPilotPublicationWorker(
  deps: Readonly<{
    discover: (
      capability: ServiceCapability,
      limit: number,
      budget: PublicationBudget,
    ) => Promise<readonly PublicationLocator[]>;
    runOne: (
      capability: ServiceCapability,
      locator: PublicationLocator,
      budget: PublicationBudget,
    ) => Promise<"advanced" | "unchanged" | "attention">;
  }>,
) {
  return async (
    capability: ServiceCapability,
    raw: PublicationBatchInput = {},
    options: { signal?: AbortSignal } = {},
  ) => {
    assertServiceCapability(capability, "publishing.jobs.run");
    const input = publicationBatchSchema.parse(raw),
      budget = { deadlineAtMs: Date.now() + input.maxRuntimeMs, ...options },
      result = {
        scanned: 0,
        advanced: 0,
        unchanged: 0,
        attention: 0,
        budgetExhausted: false,
      };
    try {
      assertPublicationBudget(budget);
      for (const locator of await deps.discover(
        capability,
        input.maxJobs,
        budget,
      )) {
        assertPublicationBudget(budget);
        result.scanned++;
        const state = await deps.runOne(capability, locator, budget);
        result[state]++;
      }
    } catch (error) {
      if (error instanceof PublicationBudgetError)
        result.budgetExhausted = true;
      else throw error;
    }
    return result;
  };
}
