import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  tx: {},
  actor: {
    userId: "10000000-0000-4000-8000-000000000002",
    clerkUserId: "route-owner",
    sessionId: "route-session",
  },
  admit: vi.fn(),
  competitorAdmit: vi.fn(),
  radar: vi.fn(),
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
    radarSnapshot = harness.radar;
  },
}));
vi.mock("./pilot-research-admission", () => ({
  admitPilotSourceResearch: harness.admit,
  admitPilotCompetitorResearch: harness.competitorAdmit,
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
    vi.stubEnv(
      "INTELLIGENCE_ERASURE_HMAC_KEYRING",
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
    harness.radar.mockResolvedValue({
      status: "never_researched",
      observations: [],
    });
    harness.competitorAdmit.mockResolvedValue({
      id: "10000000-0000-4000-8000-000000000003",
      type: "competitor_ads",
      state: "queued",
      deduplicated: false,
    });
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
  it("routes competitor admission on the same current transaction before legacy readiness", async () => {
    const { POST } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/research-jobs/route"
    );
    const workspaceId = "10000000-0000-4000-8000-000000000001",
      ids = [
        "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1",
        "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee2",
      ];
    const expectedVersions = Object.fromEntries(
      ids.map((id, i) => [id, i + 1]),
    );
    vi.stubEnv("META_AD_LIBRARY_ACCESS_TOKEN", "");
    vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", "");
    const response = await POST(
      new Request(
        `http://localhost/api/intelligence/workspaces/${workspaceId}/research-jobs`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "competitor-route-request-0001",
          },
          body: JSON.stringify({
            type: "competitor_ads",
            competitorIds: ids,
            expectedVersions,
          }),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(response.status).toBe(202);
    expect(harness.competitorAdmit).toHaveBeenCalledWith(
      expect.objectContaining({
        tx: harness.tx,
        current: expect.objectContaining({ workspaceId, actor: harness.actor }),
        requestKey: "competitor-route-request-0001",
        command: {
          type: "competitor_ads",
          competitorIds: ids,
          expectedVersions,
        },
        config: expect.objectContaining({ metaReady: false }),
      }),
    );
    expect(harness.admit).not.toHaveBeenCalled();
  });
  it("exposes an independent competitor capability while legacy billing and synthesis stay unavailable", async () => {
    vi.stubEnv("META_AD_LIBRARY_ACCESS_TOKEN", "synthetic-meta-token");
    vi.stubEnv("META_AD_LIBRARY_API_VERSION", "v23.0");
    vi.stubEnv("META_AD_LIBRARY_COUNTRIES", "AU");
    vi.stubEnv("META_AD_LIBRARY_RIGHTS_CONFIRMED", "true");
    vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", "b".repeat(64));
    vi.stubEnv("TAVILY_API_KEY", "");
    const { GET } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/capabilities/route"
    );
    const workspaceId = "10000000-0000-4000-8000-000000000001";
    const response = await GET(
      new Request(
        `http://localhost/api/intelligence/workspaces/${workspaceId}/capabilities`,
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.research.competitorAds).toEqual({
      available: true,
      unavailableReasons: [],
    });
    expect(data.research.sourceDiscovery.customer_sources.available).toBe(
      false,
    );
    expect(data.research.billing).toBe(false);
    expect(data.research.privateClaimSharing).toBe(false);
    expect(data.research.analysis).toBe(false);
    const radar = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/radar/route"
    );
    expect(
      (
        await radar.GET(
          new Request(
            `http://localhost/api/intelligence/workspaces/${workspaceId}/radar`,
          ),
          { params: Promise.resolve({ workspaceId }) },
        )
      ).status,
    ).toBe(200);
    expect(harness.radar).toHaveBeenCalledWith(
      harness.tx,
      workspaceId,
      true,
      undefined,
    );
  });
});
