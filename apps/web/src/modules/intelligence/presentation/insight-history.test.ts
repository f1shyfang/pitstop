import { expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import {
  createIntelligenceHandlers,
  type IntelligenceRuntime,
} from "./handlers";

const workspaceId = "10000000-0000-4000-8000-000000000001",
  actorId = "10000000-0000-4000-8000-000000000002";
function fixture(secret: string | undefined = "ordinary-content-key") {
  const repo = {
    lockWorkspace: vi.fn(async () => {}),
    listInsights: vi.fn(async () => [{ id: "legacy" }]),
    getInsight: vi.fn(async () => ({ id: "detail" })),
    listInsightHistory: vi.fn(async () => [
      {
        id: "10000000-0000-4000-8000-000000000003",
        cursorTime: "2026-12-16T00:00:00.123456Z",
        title: "Current",
      },
      {
        id: "10000000-0000-4000-8000-000000000004",
        cursorTime: "2026-12-16T00:00:00.123455Z",
        title: "Older",
      },
    ]),
  };
  const actor = {
    userId: actorId,
    clerkUserId: "controlled-owner",
    sessionId: "controlled-session",
  };
  const withWorkspace = vi.fn(
    async (
      _actor: unknown,
      _ws: string,
      _role: unknown,
      run: (ctx: unknown, tx: unknown, current: WorkspaceContext) => unknown,
    ) =>
      run({ workspaceId }, {}, {
        workspaceId,
        actor,
        role: "member",
      } as WorkspaceContext),
  );
  const guardMutation = vi.fn();
  const runtime = {
    repository: repo,
    requireActor: vi.fn(async () => actor),
    withWorkspace,
    guardMutation,
    idempotencySecret: secret,
  } as unknown as IntelligenceRuntime;
  return {
    handler: createIntelligenceHandlers(runtime),
    repo,
    withWorkspace,
    guardMutation,
  };
}
it("opts into member-readable history without research readiness and preserves default arrays/detail", async () => {
  const f = fixture();
  const response = await f.handler.insights(
    new Request("https://local.test/insights?view=customer&limit=1"),
    workspaceId,
  );
  expect(response.status).toBe(200);
  expect((await response.json()).data).toMatchObject({
    items: [{ title: "Current" }],
    nextCursor: expect.any(String),
  });
  expect(f.withWorkspace.mock.calls[0][2]).toBe("member");
  expect(f.guardMutation).not.toHaveBeenCalled();
  expect(f.repo.listInsights).not.toHaveBeenCalled();
  const plain = await f.handler.insights(
    new Request("https://local.test/insights"),
    workspaceId,
  );
  expect((await plain.json()).data).toEqual([{ id: "legacy" }]);
  const detail = await f.handler.insights(
    new Request("https://local.test/insights/id"),
    workspaceId,
    "id",
  );
  expect((await detail.json()).data).toEqual({ id: "detail" });
});
it("fails closed for invalid parameters and missing ordinary signing key without changing default reads", async () => {
  const f = fixture();
  const bad = await f.handler.insights(
    new Request("https://local.test/insights?view=customer&cursor=bad"),
    workspaceId,
  );
  expect(bad.status).toBe(422);
  expect(f.repo.listInsightHistory).not.toHaveBeenCalled();
  const unavailable = fixture("");
  expect(
    (
      await unavailable.handler.insights(
        new Request("https://local.test/insights?view=customer"),
        workspaceId,
      )
    ).status,
  ).toBe(503);
  expect(
    (
      await unavailable.handler.insights(
        new Request("https://local.test/insights"),
        workspaceId,
      )
    ).status,
  ).toBe(200);
});
it.each([
  "view=customer&view=trend",
  "view=trend&limit=1&limit=2",
  "view=trend&cursor=x&cursor=x",
  "view=all",
  "limit=2",
  "view=customer&limit=101",
  "view=customer&cursor=bogus",
])(
  "rejects unsafe history parameters %s before repository access",
  async (query) => {
    const f = fixture();
    expect(
      (
        await f.handler.insights(
          new Request(`https://local.test/insights?${query}`),
          workspaceId,
        )
      ).status,
    ).toBe(422);
    expect(f.repo.listInsightHistory).not.toHaveBeenCalled();
  },
);
it("marks only the missing history key for deliberate bounded read-only recovery", async () => {
  const f = fixture("");
  const response = await f.handler.insights(
    new Request("https://local.test/insights?view=customer"),
    workspaceId,
  );
  expect(response.status).toBe(503);
  expect((await response.json()).error.fields).toEqual({
    history: "key_unavailable",
  });
  expect(
    (
      await f.handler.insights(
        new Request("https://local.test/insights"),
        workspaceId,
      )
    ).status,
  ).toBe(200);
});
