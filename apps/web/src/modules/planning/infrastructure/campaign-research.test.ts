import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { createCampaignResearchService } from "./campaign-research";

const mocks = vi.hoisted(() => ({
  authority: vi.fn(),
  audit: vi.fn(async () => {}),
}));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: mocks.authority,
}));
vi.mock("@/lib/audit", () => ({
  appendAudit: mocks.audit,
  registerAuditActions: vi.fn(),
}));
const context = {
  workspaceId: "10000000-0000-4000-8000-000000000001",
  actor: { userId: "20000000-0000-4000-8000-000000000001" },
  role: "owner",
} as WorkspaceContext;
const campaignId = "30000000-0000-4000-8000-000000000001",
  opportunityId = "40000000-0000-4000-8000-000000000001";
const resolved = {
  opportunityId,
  opportunityVersion: 1,
  insightId: "insight",
  insightVersion: 2,
  audienceId: "audience",
  audienceVersion: 3,
  generation: 4,
  sources: [{ evidenceId: "evidence", revision: 5 }],
};
function fixture() {
  const calls: string[] = [];
  const row = {
    id: campaignId,
    version: 1,
    research_epoch: 0,
    audience_id: "audience",
    audience_snapshot: { version: 3 },
    archived_at: null,
    use_version: null as number | null,
    opportunity_id: null as string | null,
    opportunity_version: null as number | null,
    insight_id: null as string | null,
    insight_version: null as number | null,
    use_audience_id: null as string | null,
    audience_version: null as number | null,
    state: null as string | null,
  };
  let marker: object | null = null;
  let receipt: { key: string; input_hash: string; result: unknown } | null =
    null;
  const tx = {
    execute: vi.fn(async (statement: SQL) => {
      const q = new PgDialect().sqlToQuery(statement);
      calls.push(q.sql);
      if (q.sql.includes("FROM planning_campaigns c")) return [{ ...row }];
      if (q.sql.includes("SELECT input_hash,result"))
        return receipt?.key === q.params[3] ? [receipt] : [];
      if (q.sql.includes("INSERT INTO planning_idempotency"))
        receipt = {
          key: String(q.params[3]),
          input_hash: String(q.params[4]),
          result: null,
        };
      if (q.sql.includes("UPDATE planning_idempotency"))
        receipt!.result = JSON.parse(String(q.params[0]));
      if (q.sql.includes("SET is_current=false")) row.use_version = null;
      if (q.sql.includes("INSERT INTO planning_campaign_research_uses"))
        Object.assign(row, {
          use_version: row.research_epoch,
          opportunity_id: opportunityId,
          opportunity_version: 1,
          insight_id: "insight",
          insight_version: 2,
          use_audience_id: "audience",
          audience_version: 3,
          state: "current",
        });
      if (q.sql.includes("FROM planning_campaign_research_use_sources"))
        return [{ evidence_id: "evidence", revision: 5 }];
      if (q.sql.includes("UPDATE planning_campaigns")) {
        row.research_epoch++;
        row.version++;
      }
      if (
        q.sql.includes("INSERT INTO planning_campaign_research_review_bindings")
      )
        marker = {
          selected_use_version: q.params[3],
          research_epoch: q.params[4],
        };
      if (q.sql.includes("SELECT research_epoch,selected_use_version"))
        return marker ? [marker] : [];
      return [];
    }),
  } as unknown as AppTx;
  return {
    tx,
    calls,
    row,
    setMarker: (value: object | null) => {
      marker = value;
    },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.authority.mockResolvedValue(context);
});
it("creates explicit no-link binding only for original tx/campaign and denies missing marker", async () => {
  const f = fixture(),
    service = createCampaignResearchService();
  const draft = await service.prepareReview(f.tx, context, campaignId);
  expect(draft).toEqual({ researchEpoch: 0, selectedUseVersion: null });
  expect(await service.verifyReview(f.tx, context, campaignId, "brief")).toBe(
    false,
  );
  await expect(
    service.persistReview({} as AppTx, context, campaignId, "brief", draft),
  ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  await expect(
    service.persistReview(f.tx, context, "foreign", "brief", draft),
  ).rejects.toThrow();
  await service.persistReview(f.tx, context, campaignId, "brief", draft);
  expect(await service.verifyReview(f.tx, context, campaignId, "brief")).toBe(
    true,
  );
  await expect(
    service.persistReview(f.tx, context, campaignId, "brief", draft),
  ).rejects.toThrow();
});
it("detach advances epoch before retiring uses and denies old no-link approval", async () => {
  const f = fixture(),
    service = createCampaignResearchService();
  f.setMarker({ research_epoch: 0, selected_use_version: null });
  await service.change(f.tx, context, {
    campaignId,
    expectedCampaignVersion: 1,
    idempotencyKey: "detach-key",
  });
  expect(mocks.authority).toHaveBeenCalledWith(
    f.tx,
    context.actor,
    context.workspaceId,
    "owner",
  );
  expect(f.row.research_epoch).toBe(1);
  expect(
    f.calls.findIndex((x) => x.includes("research_epoch=research_epoch+1")),
  ).toBeLessThan(f.calls.findIndex((x) => x.includes("SET is_current=false")));
  expect(
    await service.verifyReview(f.tx, context, campaignId, "oldbrief"),
  ).toBe(false);
});
it("unbound resolver or producer audience mismatch prevents writes", async () => {
  const f = fixture(),
    input = {
      campaignId,
      expectedCampaignVersion: 1,
      idempotencyKey: "key",
      opportunityId,
      expectedOpportunityVersion: 1,
    };
  await expect(
    createCampaignResearchService().change(f.tx, context, input),
  ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  await expect(
    createCampaignResearchService({
      resolveAudienceOpportunity: async () => ({
        ...resolved,
        audienceVersion: 99,
      }),
    }).change(f.tx, context, input),
  ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  expect(
    f.calls.some((x) =>
      x.includes("INSERT INTO planning_campaign_research_uses"),
    ),
  ).toBe(false);
});
it("owner rejection precedes any consumer SQL", async () => {
  const f = fixture();
  mocks.authority.mockRejectedValue(new Error("owner required"));
  await expect(
    createCampaignResearchService().change(f.tx, context, {
      campaignId,
      expectedCampaignVersion: 1,
      idempotencyKey: "key",
    }),
  ).rejects.toThrow("owner required");
  expect(f.calls).toEqual([]);
});

it("link captures exact lineage; replay checks current availability and changed body conflicts", async () => {
  const f = fixture(),
    resolver = {
      resolveAudienceOpportunity: vi.fn(async () => {
        f.calls.push("PRODUCER");
        return resolved;
      }),
    };
  const service = createCampaignResearchService(resolver),
    input = {
      campaignId,
      expectedCampaignVersion: 1,
      idempotencyKey: "link-key",
      opportunityId,
      expectedOpportunityVersion: 1,
    };
  const first = await service.change(f.tx, context, input);
  expect(first.use).toMatchObject({
    version: 1,
    opportunityId,
    insightVersion: 2,
    available: true,
  });
  expect(f.calls.indexOf("PRODUCER")).toBeLessThan(
    f.calls.findIndex((q) => q.includes("FOR UPDATE OF c")),
  );
  expect(JSON.stringify(first)).not.toMatch(/claim|url|provider|sourceText/);
  expect(await service.change(f.tx, context, input)).toEqual(first);
  expect(
    f.calls.filter((q) =>
      q.includes("INSERT INTO planning_campaign_research_uses"),
    ),
  ).toHaveLength(1);
  await expect(
    service.change(f.tx, context, { ...input, expectedOpportunityVersion: 2 }),
  ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  f.row.state = "revoked";
  expect((await service.change(f.tx, context, input)).use).toMatchObject({
    state: "revoked",
    available: false,
  });
});

it("actual patchCampaign A B A keeps selected research stale until explicit revalidation", async () => {
  const { PlanningPostgresRepository } = await import("./postgres-repository");
  const f = fixture();
  const audA = "50000000-0000-4000-8000-000000000001",
    audB = "50000000-0000-4000-8000-000000000002";
  f.row.audience_id = audA;
  const service = createCampaignResearchService({
    resolveAudienceOpportunity: async () => ({ ...resolved, audienceId: audA }),
  });
  await service.change(f.tx, context, {
    campaignId,
    expectedCampaignVersion: 1,
    idempotencyKey: "initial-link",
    opportunityId,
    expectedOpportunityVersion: 1,
  });
  // The original generic controlled fixture inserts use_audience_id='audience';
  // align its persisted identity with the actual resolved UUID for this case.
  f.row.use_audience_id = audA;
  f.setMarker({ research_epoch: 1, selected_use_version: 1 });
  const patchStatements: string[] = [];
  const campaignImage = () => ({
    ...f.row,
    workspace_id: context.workspaceId,
    state: "draft",
    current_step: 1,
    review_brief_id: null,
    objective_text: "Goal",
    objective_version: 1,
    spoken_captions: false,
  });
  const repo = new PlanningPostgresRepository({
    async query(statement: string, params: unknown[] = []) {
      patchStatements.push(statement);
      if (statement.includes("INSERT INTO planning_idempotency"))
        return { rows: [{ key: "owned" }] };
      if (statement.includes("FROM planning_campaigns WHERE"))
        return { rows: [campaignImage()] };
      if (statement.startsWith("UPDATE planning_campaigns SET audience_id")) {
        f.row.audience_id = String(params[2]);
        f.row.audience_snapshot = JSON.parse(String(params[3]));
        f.row.version++;
        return { rows: [campaignImage()] };
      }
      if (statement.startsWith("UPDATE planning_campaign_research_uses"))
        f.row.state = "stale";
      return { rows: [] };
    },
  } as never);
  for (const [index, audienceId] of [audA, audB, audA].entries()) {
    await repo.patchCampaign({
      workspaceId: context.workspaceId,
      campaignId,
      actorId: context.actor.userId,
      expectedVersion: f.row.version,
      idempotencyKey: `actual-patch-${index}`,
      patch: { audienceId },
      resolveAudience: async (id: string) => ({
        id,
        name: "Owned audience",
        version: 3,
      }),
    });
    if (index === 1)
      expect(
        (await service.read(f.tx, context, campaignId)).use?.available,
      ).toBe(false);
  }
  expect(
    patchStatements.filter((x) =>
      x.startsWith("UPDATE planning_campaigns SET audience_id"),
    ),
  ).toHaveLength(3);
  expect(
    patchStatements.filter((x) =>
      x.startsWith("UPDATE planning_campaign_research_uses"),
    ),
  ).toHaveLength(2);
  expect(f.row.version).toBe(5);
  expect(f.row.research_epoch).toBe(1);
  expect(f.row.state).toBe("stale");
  expect((await service.read(f.tx, context, campaignId)).use?.available).toBe(
    false,
  );
  await expect(
    service.verifyReview(f.tx, context, campaignId, "original-brief"),
  ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  const relink = await service.change(f.tx, context, {
    campaignId,
    expectedCampaignVersion: 5,
    idempotencyKey: "explicit-revalidation",
    opportunityId,
    expectedOpportunityVersion: 1,
  });
  expect(relink.researchEpoch).toBe(2);
  expect(relink.use).toMatchObject({ version: 2, state: "current" });
  f.row.use_audience_id = audA;
  expect(
    await service.verifyReview(f.tx, context, campaignId, "original-brief"),
  ).toBe(false);
});
