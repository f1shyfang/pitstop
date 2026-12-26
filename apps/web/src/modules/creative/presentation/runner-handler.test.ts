import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requireServiceCapability } from "@/lib/jobs/service";
import { createCreativeRunnerHandler } from "./runner-handler";

const token = "test".repeat(10);
const setup = () => {
  const media = vi.fn(async () => ({ claimed: 1, completed: 1 }));
  const social = vi.fn(async () => ({ claimed: 1, completed: 0 }));
  const handler = createCreativeRunnerHandler({
    authorize: async (request) =>
      requireServiceCapability(request, "creative.jobs.run"),
    runner: { runBatch: media },
    runSocialBatch: social,
  });
  return {
    media,
    social,
    post: (body: unknown, credential = token) =>
      handler(
        new Request("http://localhost/api/internal/creative/runner", {
          method: "POST",
          headers: { authorization: `Bearer ${credential}` },
          body: JSON.stringify(body),
        }),
      ),
  };
};
beforeEach(() => {
  vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
  vi.stubEnv("INTERNAL_JOB_TOKEN", token);
});
afterEach(() => vi.unstubAllEnvs());
it("requires the exact service scope before touching either queue", async () => {
  const t = setup();
  expect((await t.post({ limit: 1 }, "bad")).status).toBe(401);
  vi.stubEnv("INTERNAL_JOB_SCOPES", "brand.jobs.run");
  expect((await t.post({ limit: 1 })).status).toBe(403);
  expect(t.media).not.toHaveBeenCalled();
  expect(t.social).not.toHaveBeenCalled();
});
it("rejects a client-selected tenant or oversized limit", async () => {
  const t = setup();
  expect((await t.post({ limit: 21 })).status).toBe(400);
  expect((await t.post({ workspaceId: "foreign" })).status).toBe(400);
  expect(t.social).not.toHaveBeenCalled();
});
it("splits the scheduler budget and returns aggregate counters only", async () => {
  const t = setup();
  const response = await t.post({ limit: 4 });
  expect(await response.json()).toMatchObject({
    data: { claimed: 2, completed: 1 },
  });
  expect(t.media).toHaveBeenCalledWith(3);
  expect(t.social).toHaveBeenCalledWith(
    expect.objectContaining({ purpose: "creative.jobs.run" }),
    2,
  );
});
it("runs media during a social outage and hides failure details", async () => {
  const t = setup();
  t.social.mockRejectedValueOnce(new Error("private"));
  const response = await t.post({ limit: 4 });
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("private");
  expect(t.media).toHaveBeenCalledWith(2);
});

it("alternates a single slot and hands unused slots to the other queue", async () => {
  const t = setup();
  for (let i = 0; i < 4; i++) {
    expect(await (await t.post({ limit: 1 })).json()).toMatchObject({
      data: { claimed: 1 },
    });
  }
  expect(t.media).toHaveBeenCalledTimes(2);
  expect(t.social).toHaveBeenCalledTimes(2);
  t.social.mockResolvedValueOnce({ claimed: 0, completed: 0 });
  expect(await (await t.post({ limit: 1 })).json()).toMatchObject({
    data: { claimed: 1, completed: 1 },
  });
  t.media.mockResolvedValueOnce({ claimed: 0, completed: 0 });
  expect(await (await t.post({ limit: 1 })).json()).toMatchObject({
    data: { claimed: 1, completed: 0 },
  });
});
