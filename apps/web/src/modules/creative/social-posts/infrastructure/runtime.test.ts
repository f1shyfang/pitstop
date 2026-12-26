import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServiceCapability } from "@/lib/jobs/service";
import { socialServices, socialWorkerRuntime } from "./runtime";

describe("social service composition", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  it("fails closed on cold and repeated construction without live probes", async () => {
    const transport = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("no network"));
    vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", "");
    vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "60");
    vi.stubEnv("SOCIAL_DEPLOYMENT_ID", "local");
    vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "v");
    vi.stubEnv("SOCIAL_POLICY_VERSION", "v");
    for (const build of [
      socialServices,
      socialServices,
      (await import("./runtime")).socialServices,
    ]) {
      expect(() => build("x")).toThrow("FOUNDATION_UNAVAILABLE");
      expect(() => build("linkedin")).toThrow("FOUNDATION_UNAVAILABLE");
    }
    expect(transport).not.toHaveBeenCalled();
  });
  it("requires an authenticated service capability before consulting policy", () => {
    expect(() =>
      socialWorkerRuntime(
        { purpose: "creative.jobs.run" } as ServiceCapability,
        "x",
      ),
    ).toThrow("Service purpose");
  });
});
