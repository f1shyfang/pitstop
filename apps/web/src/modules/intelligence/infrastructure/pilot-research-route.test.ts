import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  tx: {},
  actor: {
    userId: "10000000-0000-4000-8000-000000000002",
    clerkUserId: "route-owner",
    sessionId: "route-session",
  },
  admit: vi.fn(),
}));
vi.mock("@/lib/api/route", () => ({ guardMutation: vi.fn() }));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => harness.actor,
}));
vi.mock("@/lib/auth/workspace", () => ({
  withWorkspaceMutation: async (
    actor: unknown,
    workspaceId: string,
    _required: string,
    run: (tx: unknown, current: unknown) => unknown,
  ) => run(harness.tx, { actor, workspaceId, role: "owner" }),
}));
vi.mock("@/lib/audit", () => ({
  registerAuditActions: vi.fn(),
  appendAudit: vi.fn(),
  appendAuditReturningId: vi.fn(),
}));
vi.mock("./drizzle-repository", () => ({
  IntelligenceRepository: class {
    lockWorkspace = vi.fn();
    lockReceiptScope = vi.fn();
    findReceipt = vi.fn(async () => null);
  },
}));
vi.mock("./pilot-research-admission", () => ({
  admitPilotSourceResearch: harness.admit,
}));

describe("source research through the default public route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv(
      "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
      "route-test-digest-key".padEnd(40, "x"),
    );
    vi.stubEnv(
      "INTELLIGENCE_RESEARCH_HMAC_KEYRING",
      JSON.stringify({
        active: Buffer.alloc(32, 9).toString("base64url"),
        retained: [],
      }),
    );
    vi.stubEnv("INTELLIGENCE_RUNNER_ENABLED", "true");
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      "route-test-internal-token".padEnd(40, "x"),
    );
    vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
    vi.stubEnv("TAVILY_API_KEY", "route-test-tavily-key");
    // Controlled prerequisite identifying a synthetic reviewed policy, not live approval.
    vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", "a".repeat(64));
    harness.admit.mockResolvedValue({
      id: "10000000-0000-4000-8000-000000000003",
      type: "customer_sources",
      state: "queued",
      deduplicated: false,
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("routes an owner source request to pilot admission on the current AppTx", async () => {
    const { POST } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/research-jobs/route"
    );
    const workspaceId = "10000000-0000-4000-8000-000000000001";
    const response = await POST(
      new Request(
        "http://localhost/api/intelligence/workspaces/" +
          workspaceId +
          "/research-jobs",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "source-route-request-0001",
          },
          body: JSON.stringify({
            type: "customer_sources",
            query: "customer source question",
          }),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(response.status).toBe(202);
    expect(harness.admit).toHaveBeenCalledWith(
      expect.objectContaining({
        tx: harness.tx,
        current: expect.objectContaining({ workspaceId, actor: harness.actor }),
        requestKey: "source-route-request-0001",
      }),
    );
  });
});
