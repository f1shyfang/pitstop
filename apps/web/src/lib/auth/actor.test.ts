import { beforeEach, expect, it, vi } from "vitest";
import { requireActor } from "./actor";

const mocks = vi.hoisted(() => ({
  moduleLoads: 0,
  auth: vi.fn(),
  limit: vi.fn(),
  getDb: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => {
  mocks.moduleLoads += 1;
  return { auth: mocks.auth, currentUser: vi.fn() };
});
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));

beforeEach(() => {
  mocks.auth.mockReset();
  mocks.limit.mockReset();
  mocks.getDb.mockReset().mockReturnValue({
    select: () => ({
      from: () => ({ where: () => ({ limit: mocks.limit }) }),
    }),
  });
});

it("keeps Clerk lazy and authorizes simultaneous actor resolutions independently", async () => {
  expect(mocks.moduleLoads).toBe(0);
  mocks.auth
    .mockResolvedValueOnce({ userId: "clerk-a", sessionId: "session-a" })
    .mockResolvedValueOnce({ userId: "clerk-b", sessionId: "session-b" });
  const firstId = "10000000-0000-4000-8000-000000000001";
  const secondId = "10000000-0000-4000-8000-000000000002";
  mocks.limit
    .mockResolvedValueOnce([{ id: firstId }])
    .mockResolvedValueOnce([{ id: secondId }]);

  const actors = await Promise.all([requireActor(), requireActor()]);

  expect(mocks.moduleLoads).toBe(1);
  expect(mocks.auth).toHaveBeenCalledTimes(2);
  expect(mocks.limit).toHaveBeenCalledTimes(2);
  expect(actors).toEqual([
    { userId: firstId, clerkUserId: "clerk-a", sessionId: "session-a" },
    { userId: secondId, clerkUserId: "clerk-b", sessionId: "session-b" },
  ]);
});

it("rejects a concurrent unauthenticated request without borrowing another session", async () => {
  mocks.auth
    .mockResolvedValueOnce({ userId: "clerk-a", sessionId: "session-a" })
    .mockResolvedValueOnce({ userId: null, sessionId: null });
  mocks.limit.mockResolvedValueOnce([
    { id: "10000000-0000-4000-8000-000000000001" },
  ]);

  const results = await Promise.allSettled([requireActor(), requireActor()]);

  expect(results[0]).toMatchObject({ status: "fulfilled" });
  expect(results[1]).toMatchObject({
    status: "rejected",
    reason: { code: "UNAUTHENTICATED" },
  });
  expect(mocks.auth).toHaveBeenCalledTimes(2);
  expect(mocks.getDb).toHaveBeenCalledOnce();
});
