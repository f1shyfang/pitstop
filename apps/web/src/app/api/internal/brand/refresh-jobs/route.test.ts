import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runner: { run: vi.fn() },
  getComposition: vi.fn(),
}));

vi.mock("../../../../../lib/api/route", () => ({
  identityRoute: (handler: (request: Request) => Promise<unknown>) => handler,
}));
vi.mock("../../../../../modules/brand/presentation/runtime", () => ({
  getBrandComposition: mocks.getComposition,
}));

import { POST } from "./route";

describe("internal Brand refresh runner route", () => {
  beforeEach(() => {
    mocks.runner.run.mockReset().mockResolvedValue({
      claimed: 0,
      succeeded: 0,
      failed: 0,
      fenced: 0,
    });
    mocks.getComposition.mockReset().mockReturnValue({
      refreshRunner: mocks.runner,
    });
  });

  it("forwards only the one-job invocation control", async () => {
    await POST(
      new Request("https://internal.test/api/internal/brand/refresh-jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ maxJobs: 1 }),
      }),
    );
    expect(mocks.runner.run).toHaveBeenCalledOnce();
    expect(mocks.runner.run).toHaveBeenCalledWith(expect.any(Request), 1);
  });

  it("rejects a larger caller-selected batch", async () => {
    await expect(
      POST(
        new Request("https://internal.test/api/internal/brand/refresh-jobs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ maxJobs: 2 }),
        }),
      ),
    ).rejects.toThrow();
    expect(mocks.runner.run).not.toHaveBeenCalled();
  });

  it("returns unavailable before invoking work when no runner is configured", async () => {
    mocks.getComposition.mockReturnValue({});
    await expect(
      POST(
        new Request("https://internal.test/api/internal/brand/refresh-jobs", {
          method: "POST",
        }),
      ),
    ).rejects.toThrow("Brand job runner is not configured.");
    expect(mocks.runner.run).not.toHaveBeenCalled();
  });
});
