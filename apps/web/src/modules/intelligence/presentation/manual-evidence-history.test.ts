import { expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { IntelligenceError } from "../domain/errors";
import {
  createIntelligenceHandlers,
  type IntelligenceRuntime,
} from "./handlers";

const workspaceId = "10000000-0000-4000-8000-000000000001",
  actorId = "10000000-0000-4000-8000-000000000002";
function fixture(secret: string | undefined = "ordinary-content-key") {
  const repo = {
    lockWorkspace: vi.fn(async () => {}),
    listEvidence: vi.fn(async () => [{ id: "legacy" }]),
    getEvidence: vi.fn(async () => ({ id: "detail" })),
    listManualEvidenceHistory: vi.fn(async () => [
      {
        id: "10000000-0000-4000-8000-000000000003",
        cursorTime: "2026-12-16T00:00:00.123456Z",
        excerpt: "Manual",
      },
      {
        id: "10000000-0000-4000-8000-000000000004",
        cursorTime: "2026-12-16T00:00:00.123455Z",
        excerpt: "Older",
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
  const response = await f.handler.evidence(
    new Request("https://local.test/evidence?view=manual&limit=1"),
    workspaceId,
  );
  expect(response.status).toBe(200);
  expect((await response.json()).data).toMatchObject({
    items: [{ excerpt: "Manual" }],
    nextCursor: expect.any(String),
  });
  expect(f.withWorkspace.mock.calls[0][2]).toBe("member");
  expect(f.guardMutation).not.toHaveBeenCalled();
  expect(f.repo.listEvidence).not.toHaveBeenCalled();
  const plain = await f.handler.evidence(
    new Request("https://local.test/evidence"),
    workspaceId,
  );
  expect((await plain.json()).data).toEqual([{ id: "legacy" }]);
  const detail = await f.handler.evidence(
    new Request("https://local.test/evidence/id"),
    workspaceId,
    "id",
  );
  expect((await detail.json()).data).toEqual({ id: "detail" });
});
it("does not label ordinary history outages as a lost signing key", async () => {
  const f = fixture();
  f.repo.listManualEvidenceHistory.mockRejectedValueOnce(
    new IntelligenceError("unavailable", "temporary_outage"),
  );
  const response = await f.handler.evidence(
    new Request("https://local.test/evidence?view=manual"),
    workspaceId,
  );
  expect(response.status).toBe(503);
  expect((await response.json()).error.fields).toBeUndefined();
});
it("fails closed for invalid parameters and missing ordinary signing key without changing default reads", async () => {
  const f = fixture();
  const bad = await f.handler.evidence(
    new Request("https://local.test/evidence?view=manual&cursor=bad"),
    workspaceId,
  );
  expect(bad.status).toBe(422);
  expect(f.repo.listManualEvidenceHistory).not.toHaveBeenCalled();
  const unavailable = fixture("");
  const history = await unavailable.handler.evidence(
    new Request("https://local.test/evidence?view=manual"),
    workspaceId,
  );
  expect(history.status).toBe(503);
  expect((await history.json()).error.fields).toEqual({
    history: "key_unavailable",
  });
  expect(unavailable.repo.listManualEvidenceHistory).not.toHaveBeenCalled();
  expect(
    (
      await unavailable.handler.evidence(
        new Request("https://local.test/evidence"),
        workspaceId,
      )
    ).status,
  ).toBe(200);
});
