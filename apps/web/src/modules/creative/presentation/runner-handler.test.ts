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

it("rejects a shared single slot without touching either queue, even on cold start", async () => {
  for (let i = 0; i < 3; i++) {
    const t = setup();
    expect((await t.post({ limit: 1 })).status).toBe(400);
    expect(t.media).not.toHaveBeenCalled();
    expect(t.social).not.toHaveBeenCalled();
  }
});

it.each([2, 3, 9, 20])(
  "gives both busy queues capacity across fresh handlers with limit %i",
  async (limit) => {
    for (let i = 0; i < 3; i++) {
      const t = setup();
      const share = Math.ceil(limit / 2);
      t.social.mockResolvedValueOnce({ claimed: share, completed: 0 });
      t.media.mockResolvedValueOnce({ claimed: limit - share, completed: 0 });
      expect(await (await t.post({ limit })).json()).toMatchObject({
        data: { claimed: limit },
      });
      expect(t.social).toHaveBeenCalledWith(expect.anything(), share);
      expect(t.media).toHaveBeenCalledWith(limit - share);
    }
  },
);

it("lets the media queue use an empty social share", async () => {
  const t = setup();
  t.social.mockResolvedValueOnce({ claimed: 0, completed: 0 });
  expect((await t.post({ limit: 2 })).status).toBe(200);
  expect(t.media).toHaveBeenCalledWith(2);
});

it("reserves the whole social allocation on ambiguous failure", async () => {
  const t = setup();
  t.social.mockRejectedValueOnce(new Error("after commit"));
  expect((await t.post({ limit: 3 })).status).toBe(500);
  expect(t.media).toHaveBeenCalledWith(1);
});
