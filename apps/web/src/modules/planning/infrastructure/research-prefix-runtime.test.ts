import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  events: [] as string[],
  stop: Error("controlled prefix stop"),
  tx: null as unknown,
}));
const workspaceId = "10000000-0000-4000-8000-000000000001",
  actorId = "20000000-0000-4000-8000-000000000001";
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => ({
    userId: "20000000-0000-4000-8000-000000000001",
  }),
}));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspace: vi.fn(),
  requireWorkspaceInTransaction: vi.fn(),
  withWorkspaceMutation: async (
    actor: unknown,
    workspaceId: string,
    _role: string,
    run: (tx: unknown, context: unknown) => unknown,
  ) => run(harness.tx, { workspaceId, actor, role: "owner" }),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => {
    throw Error("unexpected database acquisition");
  },
}));
vi.mock("@/lib/api/route", () => ({ guardMutation: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  registerAuditActions: vi.fn(),
  appendAudit: vi.fn(),
}));
vi.mock("@/modules/intelligence/infrastructure/drizzle-repository", () => ({
  IntelligenceRepository: class {
    async lockWorkspace() {
      harness.events.push("intelligence-prefix");
      throw harness.stop;
    }
  },
}));
beforeEach(() => {
  harness.events = [];
  harness.tx = {
    execute: async (statement: SQL) => {
      const q = new PgDialect().sqlToQuery(statement);
      harness.events.push(
        q.sql.includes("planning_idempotency")
          ? "planning-idempotency"
          : "other-sql",
      );
      return [];
    },
  };
});
it.each([
  { segments: ["audiences"], body: { label: "Synthetic audience" } },
  {
    segments: ["audiences", "30000000-0000-4000-8000-000000000001", "archive"],
    body: { expectedVersion: 1 },
  },
])(
  "actual audience mutation dispatch takes Intelligence prefix before any Planning receipt: $segments",
  async ({ segments, body }) => {
    const { createPlanningIdentityPorts } = await import("./identity-runtime");
    await expect(
      createPlanningIdentityPorts().dispatch({
        method: "POST",
        segments,
        body,
        query: new URLSearchParams(),
        idempotencyKey: "40000000-0000-4000-8000-000000000001",
        scope: {
          workspaceId,
          actorId,
          role: "owner",
          timezone: "UTC",
          capabilities: new Set([
            "planning.read",
            "planning.edit",
            "planning.approve",
          ]),
        },
      }),
    ).rejects.toBe(harness.stop);
    expect(harness.events).toEqual(["intelligence-prefix"]);
  },
);
