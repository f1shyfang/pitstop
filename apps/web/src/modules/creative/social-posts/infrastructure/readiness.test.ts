import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { checkSocialStorage, socialHealth } from "./readiness";

const now = 1000000;
const row = {
  workspace: "a",
  deployment: "deploy",
  model: "v",
  plan: "social-text-v1",
  settlement: "p",
  approved: 100,
  worker: now - 500,
  consumer: now - 50,
  expires: now + 1000,
  text: true,
  rag: false,
};
const execute = vi.fn();
const tx = { execute } as unknown as AppTx;
describe("social health evidence", () => {
  beforeEach(() => {
    vi.stubEnv("SOCIAL_DEPLOYMENT_ID", "deploy");
    vi.stubEnv("SOCIAL_POLICY_VERSION", "policy");
    vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "p");
    vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "2");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    execute.mockReset();
  });
  it.each([
    { workspace: "b" },
    { deployment: "old" },
    { model: "old" },
    { settlement: "other" },
    { plan: "previous" },
    { approved: now + 1 },
    { worker: now + 1 },
    { consumer: now + 1 },
    { worker: now - 2000 },
    { consumer: now - 2000 },
    { expires: now },
    { worker: "invalid" },
  ])("rejects mismatched or stale %o", async (change) => {
    execute.mockResolvedValue([{ ...row, ...change }]);
    expect(await socialHealth(tx, "a", "v", now)).toBeNull();
  });
  it("rechecks approval for each request without carrying a workspace grant forward", async () => {
    execute
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ ...row, text: false, rag: true }])
      .mockResolvedValueOnce([]);
    expect((await socialHealth(tx, "a", "v", now))?.enabledModes).toEqual([
      "brand_only",
    ]);
    expect((await socialHealth(tx, "a", "v", now))?.enabledModes).toEqual([
      "rag",
    ]);
    expect(await socialHealth(tx, "a", "v", now)).toBeNull();
  });
  it("refuses unconfigured health and unreachable storage", async () => {
    vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "");
    await expect(socialHealth(tx, "a", "v", now)).rejects.toMatchObject({
      status: 503,
    });
    expect(execute).not.toHaveBeenCalled();
    execute.mockRejectedValue(new Error("missing table"));
    await expect(checkSocialStorage(tx)).rejects.toThrow("missing table");
  });
});
