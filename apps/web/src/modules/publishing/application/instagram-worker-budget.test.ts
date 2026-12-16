import { afterEach, expect, it, vi } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  assertPublicationBudget,
  PublicationBudgetError,
} from "./pilot-publication-contract";
import { createPilotPublicationWorker } from "./pilot-publication-worker";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
it("does not renew original physical publication budget when the wall clock moves backwards", async () => {
  const wall = Date.now(),
    budget = {
      deadlineAtMs: wall + 150,
      monotonicDeadlineAtMs: performance.now() + 150,
    };
  vi.spyOn(Date, "now").mockReturnValue(wall - 1000);
  await new Promise((done) => setTimeout(done, 180));
  expect(() => assertPublicationBudget(budget)).toThrow(PublicationBudgetError);
});
it("retains one batch deadline across operations, stops later dispatch and cleans original signal", async () => {
  vi.stubEnv("INTERNAL_JOB_SCOPES", "publishing.jobs.run");
  vi.stubEnv("INTERNAL_JOB_TOKEN", "controlled-original-budget-token-32chars");
  const capability = serviceCapabilityForCli("publishing.jobs.run"),
    wall = Date.now();
  let calls = 0,
    signal: AbortSignal | undefined;
  const run = createPilotPublicationWorker({
    discover: async () => [
      { workspaceId: "first", operationId: "first" },
      { workspaceId: "second", operationId: "second" },
    ],
    runOne: async (_cap, _locator, budget) => {
      calls++;
      signal = budget.signal;
      vi.spyOn(Date, "now").mockReturnValue(wall - 1000);
      await new Promise((done) => setTimeout(done, 150));
      return "unchanged";
    },
  });
  const result = await run(capability, { maxJobs: 2, maxRuntimeMs: 100 });
  expect(calls).toBe(1);
  expect(result).toMatchObject({
    scanned: 1,
    unchanged: 1,
    budgetExhausted: true,
  });
  expect(signal?.aborted).toBe(true);
});
it("rejects invalid physical deadline before any dispatch", () => {
  expect(() =>
    assertPublicationBudget({
      deadlineAtMs: Date.now() + 1000,
      monotonicDeadlineAtMs: NaN,
    }),
  ).toThrow(PublicationBudgetError);
});
