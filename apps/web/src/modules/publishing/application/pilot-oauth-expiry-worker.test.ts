import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  createPilotOAuthExpiryWorker,
  PilotOAuthExpiryBudgetError,
  type PilotOAuthExpiryLocator,
} from "./pilot-oauth-expiry-worker";

beforeEach(() => {
  vi.stubEnv(
    "INTERNAL_JOB_TOKEN",
    "owned-expiry-progress-unit-token".padEnd(64, "x"),
  );
  vi.stubEnv("INTERNAL_JOB_SCOPES", "publishing.jobs.run");
});
afterEach(() => vi.unstubAllEnvs());
const locator = (): PilotOAuthExpiryLocator => ({
  workspaceId: randomUUID(),
  flowId: randomUUID(),
  revision: "1",
  expiresAt: "2026-11-15T00:00:00.123456Z",
});
describe("bounded expiry scan checkpoint orchestration", () => {
  it("checkpoints every attempted row including blocked cleanup that rolled back", async () => {
    const rows = [locator(), locator(), locator()],
      close = vi
        .fn()
        .mockRejectedValueOnce(new Error("known_proof_blocked"))
        .mockResolvedValueOnce("closed")
        .mockResolvedValueOnce("unchanged"),
      checkpoint = vi.fn().mockResolvedValue(undefined),
      finish = vi.fn().mockResolvedValue(undefined);
    const run = createPilotOAuthExpiryWorker({
        discover: async () => rows,
        close,
        checkpoint,
        finish,
      }),
      capability = serviceCapabilityForCli("publishing.jobs.run");
    expect(await run(capability)).toEqual({
      scanned: 3,
      closed: 1,
      unchanged: 1,
      blocked: 1,
      budgetExhausted: false,
    });
    expect(checkpoint.mock.calls.map(([, row]) => row.flowId)).toEqual(
      rows.map((row) => row.flowId),
    );
    expect(finish).toHaveBeenCalledOnce();
  });
  it("stops on checkpoint failure instead of treating coordination failure as another blocked flow", async () => {
    const close = vi.fn().mockResolvedValue("closed"),
      checkpoint = vi.fn().mockRejectedValue(new Error("checkpoint_failed")),
      finish = vi.fn().mockResolvedValue(undefined),
      run = createPilotOAuthExpiryWorker({
        discover: async () => [locator(), locator()],
        close,
        checkpoint,
        finish,
      });
    await expect(
      run(serviceCapabilityForCli("publishing.jobs.run")),
    ).rejects.toThrow("checkpoint_failed");
    expect(close).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledOnce();
  });
  it("does not checkpoint an unfinished deadline-exhausted attempt", async () => {
    const close = vi.fn().mockRejectedValue(new PilotOAuthExpiryBudgetError()),
      checkpoint = vi.fn(),
      run = createPilotOAuthExpiryWorker({
        discover: async () => [locator(), locator()],
        close,
        checkpoint,
        finish: async () => {},
      });
    expect(
      await run(serviceCapabilityForCli("publishing.jobs.run")),
    ).toMatchObject({
      scanned: 1,
      closed: 0,
      blocked: 0,
      budgetExhausted: true,
    });
    expect(checkpoint).not.toHaveBeenCalled();
  });
  it("keeps actual closure counts when the checkpoint consumes the remaining budget", async () => {
    const run = createPilotOAuthExpiryWorker({
      discover: async () => [locator(), locator()],
      close: async () => "closed",
      checkpoint: async () => {
        throw new PilotOAuthExpiryBudgetError();
      },
      finish: async () => {},
    });
    expect(
      await run(serviceCapabilityForCli("publishing.jobs.run")),
    ).toMatchObject({ scanned: 1, closed: 1, budgetExhausted: true });
  });
  it("does not mask the original checkpoint failure with a failed lease release", async () => {
    const run = createPilotOAuthExpiryWorker({
      discover: async () => [locator()],
      close: async () => "blocked",
      checkpoint: async () => {
        throw new Error("original_checkpoint_failure");
      },
      finish: async () => {
        throw new Error("release_failed");
      },
    });
    await expect(
      run(serviceCapabilityForCli("publishing.jobs.run")),
    ).rejects.toThrow("original_checkpoint_failure");
  });
  it("checks the real service purpose and pre-aborted budget before discovery", async () => {
    const discover = vi.fn(),
      run = createPilotOAuthExpiryWorker({
        discover,
        close: async () => "blocked",
        checkpoint: async () => {},
        finish: async () => {},
      }),
      capability = serviceCapabilityForCli("publishing.jobs.run"),
      controller = new AbortController();
    controller.abort();
    expect(
      await run(capability, {}, { signal: controller.signal }),
    ).toMatchObject({ scanned: 0, budgetExhausted: true });
    expect(discover).not.toHaveBeenCalled();
    vi.stubEnv("INTERNAL_JOB_SCOPES", "");
    await expect(run(capability)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(discover).not.toHaveBeenCalled();
  });
});
