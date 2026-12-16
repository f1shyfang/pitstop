import { PgDialect } from "drizzle-orm/pg-core";
import { expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "../infrastructure/drizzle-repository";
import {
  createIntelligenceHandlers,
  type IntelligenceRuntime,
} from "./handlers";

const ws = "10000000-0000-4000-8000-000000000001";
const id = "10000000-0000-4000-8000-000000000002";
const actor = {
  userId: "10000000-0000-4000-8000-000000000003",
  clerkUserId: "owned-fixture",
  sessionId: "owned-session",
};
function fixture() {
  const queries: string[] = [];
  const dialect = new PgDialect();
  const tx: AppTxExecutor = {
    async execute(query) {
      const q = dialect.sqlToQuery(query);
      queries.push(q.sql);
      if (q.sql.includes("FROM intelligence_audience_opportunities"))
        return [
          {
            id,
            version: 1,
            status: "active",
            audience_id: id,
            audience_version: 1,
            insight_id: id,
            insight_version: 1,
          },
        ] as never;
      return [];
    },
  };
  const repository = new IntelligenceRepository(async (_ws, run) => run(tx));
  const appendAudit = vi.fn(async () => {});
  const guardMutation = vi.fn();
  const withWorkspace = vi.fn(
    async (
      _actor: unknown,
      _ws: string,
      _required: unknown,
      run: (
        ctx: unknown,
        tx: AppTxExecutor,
        current: WorkspaceContext,
      ) => Promise<unknown>,
    ) =>
      run({ workspaceId: ws, userId: actor.userId, role: "owner" }, tx, {
        workspaceId: ws,
        actor,
        role: "owner",
      } as WorkspaceContext),
  );
  const runtime = {
    repository,
    requireActor: vi.fn(async () => actor),
    withWorkspace,
    guardMutation,
    appendAudit,
    idempotencySecret: "a".repeat(32),
  } as unknown as IntelligenceRuntime;
  return {
    handler: createIntelligenceHandlers(runtime),
    appendAudit,
    guardMutation,
    withWorkspace,
    queries,
  };
}
it("GET preserves metadata but reports unavailable without a downstream binding", async () => {
  const f = fixture();
  const response = await f.handler.opportunities(
    new Request("https://local.test/api"),
    ws,
    id,
  );
  expect(response.status).toBe(200);
  expect((await response.json()).data).toMatchObject({ id, available: false });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(f.withWorkspace.mock.calls[0][2]).toBe("member");
  expect(f.guardMutation).not.toHaveBeenCalled();
});
it("POST authenticates owner and fails closed before opportunity insertion while unbound", async () => {
  const f = fixture();
  const response = await f.handler.opportunities(
    new Request("https://local.test/api", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "owned-opportunity-key",
      },
      body: JSON.stringify({
        audienceId: id,
        expectedAudienceVersion: 1,
        insightId: id,
        expectedInsightVersion: 1,
      }),
    }),
    ws,
  );
  expect(response.status).toBe(503);
  expect(f.withWorkspace.mock.calls[0][2]).toBe("owner");
  expect(f.guardMutation).toHaveBeenCalledOnce();
  expect(f.appendAudit).not.toHaveBeenCalled();
  expect(
    f.queries.some((q) =>
      q.includes("INSERT INTO intelligence_audience_opportunities"),
    ),
  ).toBe(false);
});
it("rejects caller lineage or claim fields instead of silently dropping them", async () => {
  const f = fixture();
  const response = await f.handler.opportunities(
    new Request("https://local.test/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audienceId: id,
        expectedAudienceVersion: 1,
        insightId: id,
        expectedInsightVersion: 1,
        sources: [],
        claim: "not accepted",
      }),
    }),
    ws,
  );
  expect(response.status).toBe(400);
  expect(f.withWorkspace).not.toHaveBeenCalled();
});
it("rejects a revalidation without exact producer versions", async () => {
  const f = fixture();
  const response = await f.handler.opportunities(
    new Request("https://local.test/api", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "revalidate", expectedVersion: 1 }),
    }),
    ws,
    id,
  );
  expect(response.status).toBe(400);
});
