import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { createPilotPublicationWorker } from "./pilot-publication-worker";

beforeEach(() => {
  vi.stubEnv("INTERNAL_JOB_TOKEN", "controlled-worker-purpose".padEnd(64, "x"));
  vi.stubEnv(
    "INTERNAL_JOB_SCOPES",
    "publishing.jobs.run,intelligence.jobs.run",
  );
});
afterEach(() => vi.unstubAllEnvs());
describe("publication runner capability, deadline and cancellation boundary", () => {
  it("rejects forged and genuine foreign purposes before discovery", async () => {
    const discover = vi.fn(async () => []),
      run = createPilotPublicationWorker({ discover, runOne: vi.fn() });
    for (const cap of [
      { purpose: "publishing.jobs.run" } as ServiceCapability,
      serviceCapabilityForCli("intelligence.jobs.run"),
    ])
      await expect(run(cap)).rejects.toThrow();
    expect(discover).not.toHaveBeenCalled();
  });
  it("stops an already-aborted invocation before discovery", async () => {
    const discover = vi.fn(async () => []),
      runOne = vi.fn(),
      run = createPilotPublicationWorker({ discover, runOne });
    expect(
      await run(
        serviceCapabilityForCli("publishing.jobs.run"),
        {},
        { signal: AbortSignal.abort() },
      ),
    ).toMatchObject({ scanned: 0, budgetExhausted: true });
    expect(discover).not.toHaveBeenCalled();
    expect(runOne).not.toHaveBeenCalled();
  });
  it("stops before dispatch when discovery consumes the finite invocation budget", async () => {
    const runOne = vi.fn(),
      run = createPilotPublicationWorker({
        discover: async () => {
          await new Promise((resolve) => setTimeout(resolve, 110));
          return [
            { workspaceId: "persisted-only", operationId: "persisted-only" },
          ];
        },
        runOne,
      });
    expect(
      await run(serviceCapabilityForCli("publishing.jobs.run"), {
        maxRuntimeMs: 100,
      }),
    ).toMatchObject({ scanned: 0, budgetExhausted: true });
    expect(runOne).not.toHaveBeenCalled();
  });
});
