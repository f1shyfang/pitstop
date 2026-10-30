import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { getCreativeRuntime, run } = vi.hoisted(() => ({
  getCreativeRuntime: vi.fn(),
  run: vi.fn(),
}));
vi.mock("@/modules/creative/infrastructure/runtime", () => ({
  getCreativeRuntime,
  creativeUnavailableResponse: () =>
    Response.json({ error: "unavailable" }, { status: 503 }),
}));

import { maxDuration, POST } from "./route";

const token = "media-recovery-route-fixture-token-01234567890123456789";
beforeEach(() => {
  vi.stubEnv("INTERNAL_JOB_TOKEN", token);
  vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
  run
    .mockReset()
    .mockResolvedValue({
      visited: 1,
      ready: 0,
      cleaned: 1,
      deferred: 0,
      failed: 0,
    });
  getCreativeRuntime
    .mockReset()
    .mockReturnValue({ media: { recovery: { run } } });
});
afterEach(() => vi.unstubAllEnvs());

describe("internal media recovery invocation", () => {
  it("authenticates before resolving runtime", async () => {
    const response = await POST(
      new Request("https://test.invalid/api/internal/creative/media-recovery", {
        method: "POST",
      }),
    );
    expect(response.status).toBe(401);
    expect(getCreativeRuntime).not.toHaveBeenCalled();
  });
  it("runs one claimed row within the route duration budget", async () => {
    const response = await POST(
      new Request("https://test.invalid/api/internal/creative/media-recovery", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(response.status).toBe(200);
    expect(run).toHaveBeenCalledExactlyOnceWith({ limit: 1 });
    expect(maxDuration).toBe(90);
  });
  it("rejects disabled service purpose", async () => {
    vi.stubEnv("INTERNAL_JOB_SCOPES", "brand.jobs.run");
    const response = await POST(
      new Request("https://test.invalid/api/internal/creative/media-recovery", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(response.status).toBe(403);
    expect(getCreativeRuntime).not.toHaveBeenCalled();
  });
});
