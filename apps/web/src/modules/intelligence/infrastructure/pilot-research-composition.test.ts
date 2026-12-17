import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import type {
  AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import {
  createPilotCompetitorRuntime,
  createPilotSourceRuntime,
} from "./pilot-research-composition";

const mocks = vi.hoisted(() => ({
  competitor: vi.fn(),
  source: vi.fn(),
  admitCompetitor: vi.fn(),
  admitSource: vi.fn(),
  audit: vi.fn(),
  ports: {},
}));
vi.mock("./competitor-configuration", () => ({
  readCompetitorConfiguration: mocks.competitor,
}));
vi.mock("./public-source-configuration", () => ({
  readPublicSourceConfiguration: mocks.source,
}));
vi.mock("./pilot-research-admission", () => ({
  admitPilotCompetitorResearch: mocks.admitCompetitor,
  admitPilotSourceResearch: mocks.admitSource,
}));
vi.mock("@/lib/audit", () => ({
  appendAudit: mocks.audit,
  registerAuditActions: vi.fn(),
}));
vi.mock("@/modules/billing/infrastructure/pilot-runtime", () => ({
  createPilotResearchRuntime: () => mocks.ports,
}));
vi.mock("./pilot-research-evidence", () => ({
  createIntelligencePilotResearchEvidenceVerifier: () => ({}),
}));
const keyring = parseResearchKeyring(
  JSON.stringify({
    active: Buffer.alloc(32, 59).toString("base64url"),
    retained: [],
  }),
);
const workspaceId = "10000000-0000-4000-8000-000000000001",
  jobId = "10000000-0000-4000-8000-000000000003";
const current = {
  workspaceId,
  actor: {
    userId: "10000000-0000-4000-8000-000000000002",
    clerkUserId: "controlled-owner",
    sessionId: "controlled",
  },
  role: "owner",
} as WorkspaceContext;
function fixture(
  type = "competitor_ads",
  options: { final?: boolean; requested?: boolean; write?: boolean } = {},
) {
  const cfg = {
    ready: false,
    unavailableReasons: ["competitor_policy_not_configured"],
    config: {
      metaReady: false,
      tavilyReady: false,
      analysisReady: false,
      workerReady: false,
      privacyReady: false,
      maxCompetitors: 10,
    },
    revision: "c".repeat(64),
    keyring: keyring as typeof keyring | null,
    meta: {
      apiVersion: undefined as string | undefined,
      countries: [] as string[],
    },
  };
  mocks.competitor.mockReturnValue(cfg);
  mocks.source.mockReturnValue({
    ...cfg,
    unavailableReasons: ["tavily_not_configured"],
  });
  const queries: string[] = [];
  const tx = {
    execute: vi.fn(async (statement: SQL) => {
      const query = new PgDialect().sqlToQuery(statement);
      queries.push(query.sql);
      expect(query.params).toContain(workspaceId);
      expect(query.params).toContain(jobId);
      if (query.sql.includes("SELECT j.id"))
        return [
          {
            id: jobId,
            state: options.final ? "cancelled" : "queued",
            type,
            accounting_protocol:
              type === "legacy" ? "legacy" : "pilot_research_v1",
            final_revision_id: options.final ? jobId : null,
            cancel_requested: options.requested ?? false,
          },
        ];
      return options.write ? [{ job_id: jobId }] : [];
    }),
  } as unknown as AppTxExecutor;
  const status = vi.fn(async () => ({
    id: jobId,
    type,
    state: options.final ? "cancelled" : "queued",
    cancelRequested: Boolean(options.requested || options.write),
  }));
  const repository = {
    researchStatus: status,
  } as unknown as IntelligenceRepository;
  return {
    cfg,
    tx,
    repository,
    status,
    queries,
    runtime: createPilotCompetitorRuntime(repository),
    sources: createPilotSourceRuntime(repository),
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.admitCompetitor.mockResolvedValue({
    id: jobId,
    type: "competitor_ads",
    state: "queued",
    deduplicated: true,
  });
});
describe("configured Pilot competitor binding", () => {
  it("delegates exact-key replay on the same AppTx without gating on readiness", async () => {
    const f = fixture();
    const command = { type: "competitor_ads" as const, competitorIds: [jobId] };
    expect(
      await f.runtime.admit(f.tx, current, command, "retained-key-00000001"),
    ).toMatchObject({ deduplicated: true });
    expect(mocks.admitCompetitor).toHaveBeenCalledWith(
      expect.objectContaining({
        tx: f.tx,
        current,
        command,
        requestKey: "retained-key-00000001",
        keyring,
        ports: mocks.ports,
        config: f.cfg.config,
        apiVersion: "",
        countries: [],
      }),
    );
    expect(mocks.admitSource).not.toHaveBeenCalled();
  });
  it("keeps configuration capabilities and source admission independent", async () => {
    const f = fixture();
    f.cfg.ready = true;
    f.cfg.unavailableReasons = [];
    expect(f.runtime.capabilities()).toEqual({
      available: true,
      unavailableReasons: [],
    });
    expect(f.sources.capabilities().customer_sources.available).toBe(false);
    await expect(
      f.sources.admit(
        f.tx,
        current,
        { type: "competitor_ads", competitorIds: [jobId] },
        "request-key-00001",
      ),
    ).rejects.toThrow("research_type_unavailable");
    await expect(
      f.runtime.admit(
        f.tx,
        current,
        { type: "customer_sources", query: "source query" },
        "request-key-00001",
      ),
    ).rejects.toThrow("research_type_unavailable");
  });
  it("fails closed when retained request key material is unavailable", async () => {
    const f = fixture();
    f.cfg.keyring = null;
    await expect(
      f.runtime.admit(
        f.tx,
        current,
        { type: "competitor_ads", competitorIds: [jobId] },
        "retained-key-00000001",
      ),
    ).rejects.toThrow("research_keyring_unavailable");
    expect(mocks.admitCompetitor).not.toHaveBeenCalled();
  });
  it.each(["customer_sources", "trend_sources", "competitor_ads"])(
    "records genuine %s cancellation intent without reading configuration",
    async (type) => {
      const f = fixture(type, { write: true });
      mocks.competitor.mockImplementation(() => {
        throw Error("no configuration");
      });
      mocks.source.mockImplementation(() => {
        throw Error("no configuration");
      });
      expect(
        await f.runtime.requestCancellation(f.tx, current, jobId),
      ).toMatchObject({ state: "queued", cancelRequested: true });
      expect(mocks.audit).toHaveBeenCalledWith(
        f.tx,
        expect.objectContaining({
          action: "intelligence.research.cancel_requested",
          actorUserId: current.actor.userId,
          targetId: jobId,
          metadata: { outcome: "requested" },
        }),
      );
      expect(mocks.competitor).not.toHaveBeenCalled();
      expect(mocks.source).not.toHaveBeenCalled();
    },
  );
  it("retains an observed cancellation flag after settlement without another audit", async () => {
    const f = fixture("competitor_ads", { final: true, requested: true });
    expect(
      await f.runtime.requestCancellation(f.tx, current, jobId),
    ).toMatchObject({ state: "cancelled", cancelRequested: true });
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("does not invent a cancellation for an already settled successful job", async () => {
    const f = fixture("competitor_ads", { final: true });
    expect(
      await f.runtime.requestCancellation(f.tx, current, jobId),
    ).toMatchObject({ cancelRequested: false });
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("leaves legacy cancellation to its existing protocol", async () => {
    const f = fixture("legacy");
    expect(
      await f.runtime.requestCancellation(f.tx, current, jobId),
    ).toBeNull();
    expect(f.queries).toHaveLength(1);
    expect(f.status).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
