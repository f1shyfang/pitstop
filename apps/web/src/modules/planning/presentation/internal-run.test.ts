import { describe, expect, it, vi } from "vitest";
import {
  createPlanningInternalRunHandler,
  type PlanningJobCapability,
} from "./internal-run";

describe("Planning internal runner route", () => {
  it("authorizes the runner purpose before parsing or claiming jobs", async () => {
    const authorize = vi.fn(async () => {
      throw Object.assign(new Error("bad token"), {
        status: 401,
        code: "UNAUTHENTICATED",
      });
    });
    const run = vi.fn();
    const handler = createPlanningInternalRunHandler({ authorize, run });
    const response = await handler(
      new Request("https://app.test/api/planning/internal/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(401);
    expect(authorize).toHaveBeenCalledWith(
      expect.any(Request),
      "planning.jobs.run",
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects an ordinary editor and bounds runner controls", async () => {
    const run = vi.fn(async (_capability, controls) => controls);
    const handler = createPlanningInternalRunHandler({
      authorize: async (_request, purpose) =>
        ({ purpose }) as unknown as PlanningJobCapability,
      run,
    });
    const bad = await handler(
      new Request("https://app.test/api/planning/internal/run", {
        method: "GET",
      }),
    );
    expect(bad.status).toBe(405);
    const tooMany = await handler(
      new Request("https://app.test/api/planning/internal/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ maxJobs: 6 }),
      }),
    );
    expect(tooMany.status).toBe(422);
    expect(run).not.toHaveBeenCalled();
  });
});
