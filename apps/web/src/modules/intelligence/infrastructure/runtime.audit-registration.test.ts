import { afterEach, describe, expect, it, vi } from "vitest";

const auditHarness = vi.hoisted(() => ({
  registrations: [] as string[],
  returnedIds: [] as string[],
}));

vi.mock("@/lib/api/route", () => ({ guardMutation: vi.fn() }));
vi.mock("@/lib/auth/actor", () => ({ requireActor: vi.fn() }));
vi.mock("@/lib/auth/workspace", () => ({ withWorkspaceMutation: vi.fn() }));
vi.mock("@/lib/audit", () => {
  const registeredActions = new Set<string>();
  return {
    registerAuditActions(domain: string, definitions: Record<string, unknown>) {
      auditHarness.registrations.push(domain);
      for (const suffix of Object.keys(definitions))
        registeredActions.add(`${domain}.${suffix}`);
    },
    async appendAudit(_tx: unknown, event: { action: string }) {
      if (!registeredActions.has(event.action))
        throw new Error("unknown_audit_action");
    },
    async appendAuditReturningId(_tx: unknown, event: { action: string }) {
      if (!registeredActions.has(event.action))
        throw new Error("unknown_audit_action");
      const id = "10000000-0000-4000-8000-000000000099";
      auditHarness.returnedIds.push(`${event.action}:${id}`);
      return id;
    },
  };
});

describe("Intelligence audit action registration", () => {
  afterEach(() => {
    vi.resetModules();
    auditHarness.registrations = [];
    auditHarness.returnedIds = [];
  });

  it("re-registers actions after a module reload resets Identity's local registry", async () => {
    const globalState = globalThis as typeof globalThis & {
      __intelligenceAuditActionsRegistered?: boolean;
    };
    const priorFlag = globalState.__intelligenceAuditActionsRegistered;
    globalState.__intelligenceAuditActionsRegistered = true;
    try {
      vi.resetModules();
      await import("./runtime");
      expect(auditHarness.registrations).toEqual(["billing", "intelligence"]);

      vi.resetModules();
      const { getIntelligenceRuntime } = await import("./runtime");
      expect(auditHarness.registrations).toEqual([
        "billing",
        "intelligence",
        "billing",
        "intelligence",
      ]);
      const runtime = getIntelligenceRuntime();
      if (!runtime) throw new Error("runtime_unavailable");
      await runtime.appendAudit({} as never, {
        workspaceId: "10000000-0000-4000-8000-000000000001",
        actorUserId: "10000000-0000-4000-8000-000000000002",
        action: "competitor.created",
        targetType: "competitor",
        targetId: "10000000-0000-4000-8000-000000000003",
        outcome: "created",
      });
      await runtime.appendAudit({} as never, {
        workspaceId: "10000000-0000-4000-8000-000000000001",
        actorUserId: "10000000-0000-4000-8000-000000000002",
        action: "research.cancel_requested",
        targetType: "research_job",
        targetId: "10000000-0000-4000-8000-000000000003",
        outcome: "requested",
      });
      if (!runtime.appendAuditReturningId)
        throw new Error("audit-returning binding missing");
      const auditId = await runtime.appendAuditReturningId({} as never, {
        workspaceId: "10000000-0000-4000-8000-000000000001",
        actorUserId: "10000000-0000-4000-8000-000000000002",
        action: "competitor.created",
        targetType: "competitor",
        targetId: "10000000-0000-4000-8000-000000000003",
        outcome: "created",
      });
      expect(auditId).toBe("10000000-0000-4000-8000-000000000099");
      expect(auditHarness.returnedIds).toEqual([
        "intelligence.competitor.created:10000000-0000-4000-8000-000000000099",
      ]);
    } finally {
      if (priorFlag === undefined)
        delete globalState.__intelligenceAuditActionsRegistered;
      else globalState.__intelligenceAuditActionsRegistered = priorFlag;
    }
  });
});
