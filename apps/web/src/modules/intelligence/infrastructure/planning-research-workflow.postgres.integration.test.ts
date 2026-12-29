import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { BrandService } from "@/modules/brand/application/brand-service";
import { createCreativeReadyAssociationAdapter } from "@/modules/brand/infrastructure/creative-ready-association-adapter";
import { DrizzleBrandMediaRepository } from "@/modules/brand/infrastructure/drizzle-brand-media-repository";
import {
  type BrandDatabase,
  DrizzleBrandRepository,
} from "@/modules/brand/infrastructure/drizzle-brand-repository";
import { capturePlanningBrandSnapshot } from "@/modules/planning/application/brand-snapshot";
import { createCampaignReviewService } from "@/modules/planning/application/campaign-review";
import { createPlanningCampaignAuditRecorder } from "@/modules/planning/infrastructure/audit-actions";
import { createCampaignResearchService } from "@/modules/planning/infrastructure/campaign-research";
import { createPlanningReviewReferences } from "@/modules/planning/infrastructure/campaign-review-references";
import {
  createPlanningSqlConnection,
  rowsFromExecution,
} from "@/modules/planning/infrastructure/planning-sql-connection";
import { PlanningPostgresRepository } from "@/modules/planning/infrastructure/postgres-repository";
import { createAudienceOpportunityService } from "../application/audience-opportunities";
import { createOpportunityRepository } from "./audience-opportunity-repository";
import type { AppTxExecutor } from "./drizzle-repository";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";
import { deliverPlanningInvalidation } from "./planning-invalidation-coordinator";

let listPlanningOrganicAccountsInTransaction: typeof import("@/modules/publishing/composition").listPlanningOrganicAccountsInTransaction;
let createPlanningSchedulingCampaignResolver: typeof import("@/modules/publishing/scheduling-composition").createPlanningSchedulingCampaignResolver;
const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw new Error("explicit research database URL required");
const native = url ? describe : describe.skip;
const executor = (tx: AppTx) => tx as unknown as AppTxExecutor;
function planning(tx: AppTx, context?: WorkspaceContext) {
  const c = createPlanningSqlConnection((q) => tx.execute(q));
  c.appTx = tx;
  return new PlanningPostgresRepository(
    c,
    context ? createPlanningCampaignAuditRecorder(tx, context) : undefined,
  );
}
// Controlled retention policy only: no default activation or operational proof.
function services(h: ResearchFixture) {
  const opportunities = createAudienceOpportunityService(
    createOpportunityRepository(h.repo),
    { async requireReady() {} },
  );
  return {
    opportunities,
    research: createCampaignResearchService(opportunities),
    scheduling: createPlanningSchedulingCampaignResolver(opportunities),
  };
}
async function drain(h: ResearchFixture, workspaceId: string) {
  const events =
    await h.client`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${workspaceId} AND destination='planning' AND acknowledged_at IS NULL ORDER BY generation,id`;
  for (const e of events)
    await h.db.transaction((tx) =>
      deliverPlanningInvalidation(tx, h.cap, { workspaceId, eventId: e.id }),
    );
  return events.map((e) => String(e.id));
}
async function authorized<T>(
  h: ResearchFixture,
  owner: WorkspaceContext,
  run: (tx: AppTx, current: WorkspaceContext) => Promise<T>,
  repeatable = false,
) {
  return h.db.transaction(async (tx) => {
    // The fixture wraps transaction options; preserve real isolation explicitly before reads.
    if (repeatable)
      await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`);
    return run(
      tx,
      await requireWorkspaceInTransaction(
        tx,
        owner.actor,
        owner.workspaceId,
        "owner",
      ),
    );
  });
}
type ResearchFacts = {
  evidence: string;
  insight: string;
  audience: string;
  otherAudience: string;
};
type OwnerFixture = Awaited<ReturnType<ResearchFixture["ownerFixture"]>>;
type CampaignRef = { id: string; version: number };
async function researchFacts(
  h: ResearchFixture,
  f: OwnerFixture,
  service: ReturnType<typeof services>,
) {
  const facts: ResearchFacts = await authorized(h, f.owner, async (tx) => {
    const e = await h.repo.createManualEvidence(executor(tx), f.workspaceId, {
      excerpt: "Private cited observation; never copy into a campaign",
    });
    const i = await h.repo.createManualInsight(executor(tx), f.workspaceId, {
      kind: "customer",
      title: "Owner hypothesis",
      body: "Manual interpretation, not verified review",
      sources: [{ evidenceId: e.id, revision: 1 }],
    });
    if (typeof i.id !== "string") throw new Error("missing insight id");
    await h.repo.acceptInsight(executor(tx), f.workspaceId, i.id, 1);
    const a = await h.repo.replaceAudiences(executor(tx), f.workspaceId, 1, [
      { name: "Native audience A" },
      { name: "Native audience B" },
    ]);
    return {
      evidence: e.id,
      insight: i.id,
      audience: a.items[0].id,
      otherAudience: a.items[1].id,
    };
  });
  await drain(h, f.workspaceId);
  const opportunity = await authorized(h, f.owner, (tx, c) =>
    service.opportunities.linkAudienceOpportunity(executor(tx), c, {
      audienceId: facts.audience,
      expectedAudienceVersion: 1,
      insightId: facts.insight,
      expectedInsightVersion: 2,
    }),
  );
  await drain(h, f.workspaceId);
  return { facts, opportunity };
}
async function configureCampaign(
  h: ResearchFixture,
  f: OwnerFixture,
  facts: ResearchFacts,
  campaign: CampaignRef,
) {
  // SQL seeds only external connected-account prerequisites; no OAuth, usable
  // ciphertext or provider request. Actual capability projection reads the rows.
  const account = randomUUID(),
    credential = randomUUID();
  await h.client.begin(async (tx) => {
    await tx`INSERT INTO publishing_credential_vault(id,workspace_id,provider,purpose,subject_ref,key_id,sealed_payload,expires_at) VALUES(${credential},${f.workspaceId},'youtube','publishing',${account},'native-planning',decode(repeat('00',32),'hex'),now()+interval '1 day')`;
    await tx`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,granted_scopes,mode_capabilities,credential_id) VALUES(${account},${f.workspaceId},'youtube',${account},'Controlled account',ARRAY['https://www.googleapis.com/auth/youtube.upload'],'{"youtube_shorts":true}',${credential})`;
  });
  const configured = await authorized(h, f.owner, async (tx) => {
    const repo = planning(tx),
      angles: string[] = [];
    for (let n = 0; n < 5; n++) {
      const a = await repo.insertManualAngle({
        workspaceId: f.workspaceId,
        actorId: f.actor.userId,
        audienceId: facts.audience,
        name: `Angle ${n}`,
        normalizedName: `angle ${n}`,
        description: `Owner angle ${n}`,
      });
      if (!a.angle) throw new Error("missing angle");
      angles.push(a.angle.id);
    }
    // Current YouTube publication needs both upload and read permission.
    // Prove the real projection rejects the legacy upload-only fixture first.
    const uploadOnly = await listPlanningOrganicAccountsInTransaction(
      tx,
      f.actor as Actor,
      f.workspaceId,
    );
    expect(uploadOnly.items.find((a) => a.id === account)).toMatchObject({
      connected: true,
      usable: false,
    });
    await tx.execute(sql`
      UPDATE publishing_accounts
         SET granted_scopes=ARRAY[
           'https://www.googleapis.com/auth/youtube.upload',
           'https://www.googleapis.com/auth/youtube.readonly'
         ],revision=revision+1,updated_at=clock_timestamp()
       WHERE workspace_id=${f.workspaceId}::uuid AND id=${account}::uuid
    `);
    const accounts = await listPlanningOrganicAccountsInTransaction(
        tx,
        f.actor as Actor,
        f.workspaceId,
      ),
      selected = accounts.items.find((a) => a.id === account);
    if (!selected?.usable)
      throw new Error(
        "controlled upload-and-read account prerequisite not usable",
      );
    const audienceSelected = await repo.patchCampaign({
      workspaceId: f.workspaceId,
      actorId: f.actor.userId,
      campaignId: campaign.id,
      idempotencyKey: randomUUID(),
      expectedVersion: campaign.version,
      resolveAudience: async (id) =>
        (await h.repo.getAudience(executor(tx), f.workspaceId, id)).item,
      patch: { audienceId: facts.audience },
    });
    return repo.patchCampaign({
      workspaceId: f.workspaceId,
      actorId: f.actor.userId,
      campaignId: campaign.id,
      idempotencyKey: randomUUID(),
      expectedVersion: audienceSelected.version,
      resolveAudience: async (id) =>
        (await h.repo.getAudience(executor(tx), f.workspaceId, id)).item,
      resolveOrganicAccounts: async (refs) => {
        for (const r of refs) {
          const a = accounts.items.find((a) => a.id === r.id);
          if (!a?.usable || a.version !== r.sourceVersion)
            throw new Error("account mismatch");
        }
      },
      patch: {
        objectiveText: "Owner campaign objective",
        objectiveVersion: 1,
        channel: "organic",
        format: "video",
        pace: "daily",
        spokenCaptions: false,
        angleIds: angles,
        accountRefs: [
          { kind: "organic", id: account, sourceVersion: selected.version },
        ],
      },
    });
  });
  return configured;
}
async function seedCampaign(
  h: ResearchFixture,
  f: OwnerFixture,
  campaign: CampaignRef,
) {
  const service = services(h);
  const { facts, opportunity } = await researchFacts(h, f, service);
  const configured = await configureCampaign(h, f, facts, campaign);
  return {
    ...f,
    ...facts,
    opportunity,
    campaign: configured.id,
    campaignVersion: configured.version,
    ...service,
  };
}
async function seed(h: ResearchFixture) {
  const f = await h.ownerFixture({ includePlanning: true });
  const campaign = await authorized(h, f.owner, (tx, c) =>
    planning(tx, c).createCampaign({
      workspaceId: f.workspaceId,
      actorId: f.actor.userId,
      idempotencyKey: randomUUID(),
    }),
  );
  return seedCampaign(h, f, campaign);
}
type Fixture = Awaited<ReturnType<typeof seed>>;
async function link(
  h: ResearchFixture,
  f: Fixture,
  key = randomUUID(),
  version = f.campaignVersion,
) {
  return authorized(h, f.owner, (tx, c) =>
    f.research.change(tx, c, {
      campaignId: f.campaign,
      expectedCampaignVersion: version,
      idempotencyKey: key,
      opportunityId: f.opportunity.id,
      expectedOpportunityVersion: f.opportunity.version,
    }),
  );
}
function references(h: ResearchFixture, f: Fixture) {
  const actual = createPlanningReviewReferences(
    f.actor as Actor,
    "review",
    f.opportunities,
  );
  return {
    ...actual,
    // Actual Brand adapter/repositories, supplied fixture DB instead of global getDb.
    captureBrandSnapshot: (
      tx: AppTx,
      _scope: unknown,
      ref: Parameters<typeof capturePlanningBrandSnapshot>[2],
      c: WorkspaceContext,
    ) =>
      capturePlanningBrandSnapshot(tx, c, ref, new Date(), {
        brand: new BrandService(
          new DrizzleBrandRepository(h.db as unknown as BrandDatabase),
        ),
        mediaRepository: new DrizzleBrandMediaRepository(),
        readyAssociation: createCreativeReadyAssociationAdapter(),
      }),
  };
}
async function review(
  h: ResearchFixture,
  f: Fixture,
  version: number,
  key = randomUUID(),
) {
  return authorized(
    h,
    f.owner,
    (tx, c) =>
      createCampaignReviewService(references(h, f)).submitReview({
        tx,
        repository: planning(tx),
        scope: { workspaceId: f.workspaceId, actorId: f.actor.userId },
        campaignId: f.campaign,
        expectedVersion: version,
        idempotencyKey: key,
        brandRef: { kind: "current", expectedKnowledgeRevision: 0 },
        authorizedWorkspace: c,
      }),
    true,
  );
}
async function approve(
  h: ResearchFixture,
  f: Fixture,
  briefId: string,
  version: number,
  key = randomUUID(),
) {
  return authorized(
    h,
    f.owner,
    (tx) =>
      createCampaignReviewService(references(h, f)).approve({
        tx,
        repository: planning(tx),
        scope: { workspaceId: f.workspaceId, actorId: f.actor.userId },
        campaignId: f.campaign,
        briefId,
        expectedVersion: version,
        idempotencyKey: key,
      }),
    true,
  );
}

function boundedWait<T>(promise: Promise<T>, label: string) {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`bounded_gate_${label}`)),
        2500,
      );
      timer.unref();
    }),
  ]);
}
type SameTxObservation = {
  linked: Awaited<ReturnType<typeof link>>;
  read: Awaited<ReturnType<Fixture["research"]["read"]>>;
  sources: { evidence_id: string; revision: number }[];
};
type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
/** INT-BIND-05: the citations a Planning use retains are the insight's sources. */
async function retainedSources(
  h: ResearchFixture,
  f: Fixture,
  useVersion: number,
) {
  const retained =
    await h.client`SELECT evidence_id,revision FROM planning_campaign_research_use_sources WHERE workspace_id=${f.workspaceId} AND campaign_id=${f.campaign} AND use_version=${useVersion} ORDER BY evidence_id,revision`;
  const insight =
    await h.client`SELECT evidence_id,revision FROM intelligence_insight_sources WHERE workspace_id=${f.workspaceId} AND insight_id=${f.insight} ORDER BY evidence_id,revision`;
  expect([...retained]).toEqual([...insight]);
  expect([...retained]).toEqual([{ evidence_id: f.evidence, revision: 1 }]);
}
/** INT-BIND-01..05 against real rows, prefixes and guards in the fixture schema. */
async function bindingRace(
  h: ResearchFixture,
  f: Fixture,
  mode: "fresh" | "upgraded",
) {
  // INT-BIND-01/03: the campaign mutation and its binding share one AppTx, the
  // same-AppTx read observes them, and aborting persists none of them.
  const key = randomUUID();
  let sameTx: SameTxObservation | undefined;
  await expect(
    authorized(h, f.owner, async (tx, c) => {
      const linked = await f.research.change(tx, c, {
        campaignId: f.campaign,
        expectedCampaignVersion: f.campaignVersion,
        idempotencyKey: key,
        opportunityId: f.opportunity.id,
        expectedOpportunityVersion: f.opportunity.version,
      });
      if (!linked.use) throw new Error("missing_same_tx_use");
      const read = await f.research.read(tx, c, f.campaign);
      const sources = rowsFromExecution<{
        evidence_id: string;
        revision: number;
      }>(
        await tx.execute(
          sql`SELECT evidence_id,revision FROM planning_campaign_research_use_sources WHERE workspace_id=${f.workspaceId}::uuid AND campaign_id=${f.campaign}::uuid AND use_version=${linked.use.version} ORDER BY evidence_id,revision`,
        ),
      );
      sameTx = { linked, read, sources };
      throw new Error(`owned_binding_rollback_${mode}`);
    }),
  ).rejects.toThrow(`owned_binding_rollback_${mode}`);
  if (!sameTx) throw new Error("missing_same_tx_observation");
  expect(sameTx.linked.use).toMatchObject({
    version: 1,
    state: "current",
    available: true,
  });
  expect(sameTx.linked.researchEpoch).toBe(1);
  expect(sameTx.read.use).toMatchObject({
    version: 1,
    state: "current",
    available: true,
  });
  expect(sameTx.read.researchEpoch).toBe(1);
  expect(sameTx.sources).toEqual([{ evidence_id: f.evidence, revision: 1 }]);
  const [rolledBack] =
    await h.client`SELECT (SELECT count(*)::int FROM planning_campaign_research_uses u WHERE u.workspace_id=${f.workspaceId} AND u.campaign_id=${f.campaign}) AS uses,(SELECT count(*)::int FROM planning_campaign_research_use_sources s WHERE s.workspace_id=${f.workspaceId} AND s.campaign_id=${f.campaign}) AS sources,(SELECT research_epoch FROM planning_campaigns c WHERE c.workspace_id=${f.workspaceId} AND c.id=${f.campaign}) AS epoch,(SELECT count(*)::int FROM planning_idempotency WHERE workspace_id=${f.workspaceId} AND operation='campaign.research.change' AND key=${key}) AS receipts`;
  expect(rolledBack).toEqual({ uses: 0, sources: 0, epoch: 0, receipts: 0 });

  // INT-BIND-04: the same key retries after the rollback and replays exactly,
  // without allocating a second epoch or a second use.
  const committed = await link(h, f, key);
  expect(committed.use).toMatchObject({
    version: 1,
    state: "current",
    available: true,
  });
  expect(committed.researchEpoch).toBe(1);
  expect(await link(h, f, key)).toEqual(committed);
  await retainedSources(h, f, 1);

  // INT-BIND-02: an invalidation writer cannot interleave with a same-AppTx
  // read; it waits on the shared prefix and only applies once that read commits.
  const gate = Promise.withResolvers<void>(),
    entered = Promise.withResolvers<number>(),
    writerPid = Promise.withResolvers<number>();
  const readerWork = async (tx: AppTx) => {
    const c = await requireWorkspaceInTransaction(
      tx,
      f.actor as Actor,
      f.workspaceId,
      "owner",
    );
    const read = await f.research.read(tx, c, f.campaign);
    expect(read.use).toMatchObject({
      version: 1,
      state: "current",
      available: true,
    });
    return read;
  };
  const correctionWork = async (tx: AppTx) => {
    await requireWorkspaceInTransaction(
      tx,
      f.actor as Actor,
      f.workspaceId,
      "owner",
    );
    await h.repo.correctManualEvidence(
      executor(tx),
      f.workspaceId,
      f.evidence,
      1,
      { excerpt: `Corrected during the ${mode} binding race` },
    );
    return true;
  };
  const run = (work: (tx: AppTx) => Promise<unknown>, held: boolean) =>
    h.db.transaction(async (tx) => {
      const [pid] = rowsFromExecution<{ pid: number }>(
        await tx.execute(sql`SELECT pg_backend_pid() AS pid`),
      );
      if (!held) writerPid.resolve(Number(pid.pid));
      const result = await work(tx);
      if (held) {
        entered.resolve(Number(pid.pid));
        await boundedWait(gate.promise, "release");
      }
      return result;
    });
  const reader = run(readerWork, true).then(
    (value) => ({ ok: true as const, value }),
    (error) => ({ ok: false as const, error }),
  );
  let writer: Promise<Settled<unknown>> | undefined;
  try {
    const readerPid = await boundedWait(entered.promise, "reader_entered");
    writer = run(correctionWork, false).then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    const blockedPid = await boundedWait(writerPid.promise, "writer_pid");
    let blocked = false;
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const [row] =
        await h.client`SELECT ${readerPid}::int=ANY(pg_blocking_pids(${blockedPid}::int)) AS blocked`;
      if (row.blocked) {
        blocked = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(blocked).toBe(true);
    gate.resolve();
    expect((await reader).ok).toBe(true);
    expect((await writer).ok).toBe(true);
  } finally {
    gate.resolve();
    await reader;
    if (writer) await writer;
  }

  // The real delivery stales the retained use once and retains its citations.
  const eventIds = await drain(h, f.workspaceId);
  expect(eventIds.length).toBeGreaterThan(0);
  await retainedSources(h, f, 1);
  const [use] =
    await h.client`SELECT version,state,is_current,source_generation,invalidated_generation FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId} AND campaign_id=${f.campaign}`;
  expect(use).toMatchObject({ version: 1, state: "stale", is_current: true });
  expect(Number(use.invalidated_generation)).toBeGreaterThanOrEqual(
    Number(use.source_generation),
  );
  const [correction] =
    await h.client`SELECT r.checked_count,r.stale_count,r.revoked_count,o.acknowledged_at FROM planning_intelligence_invalidation_receipts r JOIN intelligence_invalidation_outbox o ON o.workspace_id=r.workspace_id AND o.id=r.event_id WHERE r.workspace_id=${f.workspaceId} AND o.evidence_id=${f.evidence} AND o.event_type='corrected'`;
  expect(correction).toMatchObject({
    checked_count: 1,
    stale_count: 1,
    revoked_count: 0,
  });
  expect(correction.acknowledged_at).not.toBeNull();
  for (const eventId of eventIds) {
    expect(
      await h.db.transaction((tx) =>
        deliverPlanningInvalidation(tx, h.cap, {
          workspaceId: f.workspaceId,
          eventId,
        }),
      ),
    ).toBe(false);
    const [again] =
      await h.client`SELECT count(*)::int AS n FROM planning_intelligence_invalidation_receipts WHERE workspace_id=${f.workspaceId} AND event_id=${eventId}`;
    expect(again.n).toBe(1);
  }
  const stale = await authorized(h, f.owner, (tx, c) =>
    f.research.read(tx, c, f.campaign),
  );
  expect(stale.use).toMatchObject({
    version: 1,
    state: "stale",
    available: false,
  });

  // Failure case: corrected evidence cannot be rebound to the same campaign.
  const [current] =
    await h.client`SELECT version,research_epoch FROM planning_campaigns WHERE workspace_id=${f.workspaceId} AND id=${f.campaign}`;
  expect(Number(current.research_epoch)).toBe(1);
  await expect(
    authorized(h, f.owner, (tx, c) =>
      f.research.change(tx, c, {
        campaignId: f.campaign,
        expectedCampaignVersion: Number(current.version),
        idempotencyKey: randomUUID(),
        opportunityId: f.opportunity.id,
        expectedOpportunityVersion: f.opportunity.version,
      }),
    ),
  ).rejects.toMatchObject({
    code: "conflict",
    message: "opportunity_not_current",
  });
  const [afterFailure] =
    await h.client`SELECT version,research_epoch FROM planning_campaigns WHERE workspace_id=${f.workspaceId} AND id=${f.campaign}`;
  expect(afterFailure).toEqual(current);
  const [uses] =
    await h.client`SELECT count(*)::int AS n FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId} AND campaign_id=${f.campaign}`;
  expect(uses.n).toBe(1);
}

native("manual research to actual Planning and Publishing adapters", () => {
  let h: ResearchFixture;
  beforeAll(async () => {
    if (!url) throw new Error("explicit database URL required");
    h = await openResearchFixture(url, 31);
    vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "native-planning");
    vi.stubEnv(
      "PUBLISHING_KEYRING_KEYS",
      JSON.stringify({
        "native-planning": Buffer.alloc(32, 7).toString("base64"),
      }),
    );
    vi.stubEnv("GOOGLE_CLIENT_ID", "controlled-no-provider");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "controlled-no-provider");
    vi.stubEnv("APP_ORIGIN", "http://127.0.0.1:1");
    // Eager unused Billing composition creates a lazy client; never point it at a real database.
    vi.stubEnv("DATABASE_URL", "postgresql://unused@127.0.0.1:1/unused");
    ({ listPlanningOrganicAccountsInTransaction } = await import(
      "@/modules/publishing/composition"
    ));
    ({ createPlanningSchedulingCampaignResolver } = await import(
      "@/modules/publishing/scheduling-composition"
    ));
  }, 120000);
  afterAll(async () => {
    await (await import("@/lib/db")).closeDb();
    if (h) await h.close();
  });
  it("persists manual lineage, real review marker, approval and scheduling reference", async () => {
    const f = await seed(h),
      linked = await link(h, f),
      submitted = await review(h, f, linked.campaignVersion);
    await approve(h, f, submitted.briefId, Number(submitted.campaign.version));
    const scheduled = await authorized(
      h,
      f.owner,
      (tx, c) => f.scheduling(tx, c, f.campaign),
      true,
    );
    expect(scheduled.briefId).toBe(submitted.briefId);
    const [lineage] =
      await h.client`SELECT u.insight_id,s.evidence_id,s.revision,b.selected_use_version,b.research_epoch FROM planning_campaign_research_uses u JOIN planning_campaign_research_use_sources s ON (s.workspace_id,s.campaign_id,s.use_version)=(u.workspace_id,u.campaign_id,u.version) JOIN planning_campaign_research_review_bindings b ON b.workspace_id=u.workspace_id AND b.campaign_id=u.campaign_id WHERE u.workspace_id=${f.workspaceId} AND b.brief_id=${submitted.briefId}`;
    expect(lineage).toMatchObject({
      insight_id: f.insight,
      evidence_id: f.evidence,
      revision: 1,
      selected_use_version: 1,
      research_epoch: 1,
    });
    const [brief] =
      await h.client`SELECT snapshot FROM planning_briefs WHERE workspace_id=${f.workspaceId} AND id=${submitted.briefId}`;
    expect(JSON.stringify(brief.snapshot)).not.toContain(
      "Private cited observation",
    );
    expect(JSON.stringify(brief.snapshot)).not.toContain(
      "Manual interpretation",
    );
  });
  it("replays exact link without a new epoch and rejects changed-body reuse", async () => {
    const f = await seed(h),
      key = randomUUID(),
      first = await link(h, f, key);
    expect(await link(h, f, key)).toEqual(first);
    await expect(
      authorized(h, f.owner, (tx, c) =>
        f.research.change(tx, c, {
          campaignId: f.campaign,
          expectedCampaignVersion: f.campaignVersion,
          idempotencyKey: key,
        }),
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    const [count] =
      await h.client`SELECT count(*)::int AS n FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId}`;
    expect(count.n).toBe(1);
  });
  it("rejects stale campaign CAS without persisting a use", async () => {
    const f = await seed(h);
    await expect(
      link(h, f, randomUUID(), f.campaignVersion + 1),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    const [count] =
      await h.client`SELECT count(*)::int AS n FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId}`;
    expect(count.n).toBe(0);
  });
  it("keeps default retention readiness unavailable", async () => {
    const f = await seed(h),
      unbound = createAudienceOpportunityService(
        createOpportunityRepository(h.repo),
      );
    await expect(
      authorized(h, f.owner, (tx, c) =>
        unbound.resolveAudienceOpportunity(executor(tx), c, {
          id: f.opportunity.id,
          version: 1,
          destination: "planning",
        }),
      ),
    ).rejects.toMatchObject({
      code: "unavailable",
      message: "planning_consumer_unbound",
    });
  });
  it("requires real owner authority and tenant-bound campaign identity", async () => {
    const f = await seed(h),
      other = await h.ownerFixture();
    await expect(
      authorized(h, other.owner, (tx, c) =>
        f.research.change(tx, c, {
          campaignId: f.campaign,
          expectedCampaignVersion: f.campaignVersion,
          idempotencyKey: randomUUID(),
        }),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const actor = {
      ...f.actor,
      userId: randomUUID(),
      clerkUserId: `native-member-${randomUUID()}`,
    };
    await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${actor.userId},${actor.clerkUserId})`;
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${actor.userId})`;
    await expect(
      h.db.transaction(async (tx) => {
        const member = await requireWorkspaceInTransaction(
          tx,
          actor as Actor,
          f.workspaceId,
          "member",
        );
        return f.research.change(tx, member, {
          campaignId: f.campaign,
          expectedCampaignVersion: f.campaignVersion,
          idempotencyKey: randomUUID(),
        });
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Workspace owner access required.",
    });
  });
  it("correction immediately denies old scheduling; real delivery stales retained use and ACKs once", async () => {
    const f = await seed(h),
      linked = await link(h, f),
      submitted = await review(h, f, linked.campaignVersion);
    await approve(h, f, submitted.briefId, Number(submitted.campaign.version));
    await authorized(h, f.owner, (tx) =>
      h.repo.correctManualEvidence(executor(tx), f.workspaceId, f.evidence, 1, {
        excerpt: "Corrected manual observation",
      }),
    );
    await expect(
      authorized(h, f.owner, (tx, c) => f.scheduling(tx, c, f.campaign), true),
    ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    const eventIds = await drain(h, f.workspaceId);
    expect(eventIds.length).toBeGreaterThan(0);
    for (const eventId of eventIds)
      expect(
        await h.db.transaction((tx) =>
          deliverPlanningInvalidation(tx, h.cap, {
            workspaceId: f.workspaceId,
            eventId,
          }),
        ),
      ).toBe(false);
    const [use] =
      await h.client`SELECT state,is_current,version FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId}`;
    expect(use).toEqual({ state: "stale", is_current: true, version: 1 });
    const receipts =
      await h.client`SELECT r.id,r.checked_count,r.stale_count,r.revoked_count,o.consumer_receipt_id,o.acknowledged_at FROM planning_intelligence_invalidation_receipts r JOIN intelligence_invalidation_outbox o ON o.workspace_id=r.workspace_id AND o.id=r.event_id WHERE r.workspace_id=${f.workspaceId}`;
    expect(
      receipts.some((r) => r.stale_count === 1 && r.checked_count === 1),
    ).toBe(true);
    for (const r of receipts) {
      expect(r.consumer_receipt_id).toBe(r.id);
      expect(r.acknowledged_at).not.toBeNull();
    }
  });
  it("no-link review does not revive after attach then detach", async () => {
    const f = await seed(h),
      submitted = await review(h, f, f.campaignVersion),
      approvalKey = randomUUID();
    const approved = await approve(
      h,
      f,
      submitted.briefId,
      Number(submitted.campaign.version),
      approvalKey,
    );
    const linked = await link(h, f, randomUUID(), Number(approved.version));
    const detached = await authorized(h, f.owner, (tx, c) =>
      f.research.change(tx, c, {
        campaignId: f.campaign,
        expectedCampaignVersion: linked.campaignVersion,
        idempotencyKey: randomUUID(),
      }),
    );
    expect(detached.researchEpoch).toBe(2);
    expect(detached.use).toBeNull();
    await expect(
      approve(
        h,
        f,
        submitted.briefId,
        Number(submitted.campaign.version),
        approvalKey,
      ),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    const revised = await authorized(h, f.owner, (tx) =>
      planning(tx).transitionCampaign({
        workspaceId: f.workspaceId,
        actorId: f.actor.userId,
        campaignId: f.campaign,
        expectedVersion: detached.campaignVersion,
        idempotencyKey: randomUUID(),
        action: "revise",
      }),
    );
    const fresh = await review(h, f, revised.version);
    await approve(h, f, fresh.briefId, Number(fresh.campaign.version));
    const [old] =
      await h.client`SELECT selected_use_version,research_epoch FROM planning_campaign_research_review_bindings WHERE workspace_id=${f.workspaceId} AND brief_id=${submitted.briefId}`;
    expect(old).toEqual({ selected_use_version: null, research_epoch: 0 });
  });
  it("holds pending producer invalidation unavailable before first link", async () => {
    const f = await seed(h);
    await authorized(h, f.owner, (tx, c) =>
      f.opportunities.revalidateAudienceOpportunity(executor(tx), c, {
        opportunityId: f.opportunity.id,
        expectedVersion: 1,
        audienceId: f.audience,
        expectedAudienceVersion: 1,
        insightId: f.insight,
        expectedInsightVersion: 2,
      }),
    );
    await expect(
      link(h, { ...f, opportunity: { ...f.opportunity, version: 2 } }),
    ).rejects.toMatchObject({
      code: "unavailable",
      message: "planning_invalidation_pending",
    });
    const events = await drain(h, f.workspaceId);
    expect(events.length).toBeGreaterThan(0);
    expect(
      (await link(h, { ...f, opportunity: { ...f.opportunity, version: 2 } }))
        .use?.version,
    ).toBe(1);
  });
  it("redaction cleanup survives initiating-owner removal and revokes every retained version", async () => {
    const f = await seed(h),
      first = await link(h, f);
    const detached = await authorized(h, f.owner, (tx, c) =>
      f.research.change(tx, c, {
        campaignId: f.campaign,
        expectedCampaignVersion: first.campaignVersion,
        idempotencyKey: randomUUID(),
      }),
    );
    await link(h, f, randomUUID(), detached.campaignVersion);
    await authorized(h, f.owner, (tx) =>
      h.repo.scrubEvidence(executor(tx), f.workspaceId, f.evidence, 1),
    );
    const successor = await h.ownerFixture();
    await h.client.begin(async (tx) => {
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${successor.actor.userId})`;
      await tx`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId} WHERE id=${f.workspaceId}`;
      await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${f.actor.userId}`;
    });
    await expect(
      authorized(h, f.owner, async () => true),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const eventIds = await drain(h, f.workspaceId);
    expect(eventIds.length).toBeGreaterThan(0);
    const uses =
      await h.client`SELECT version,state,is_current FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId} ORDER BY version`;
    expect([...uses]).toEqual([
      { version: 1, state: "revoked", is_current: false },
      { version: 3, state: "revoked", is_current: true },
    ]);
    const [c] =
      await h.client`SELECT research_epoch FROM planning_campaigns WHERE workspace_id=${f.workspaceId} AND id=${f.campaign}`;
    expect(c.research_epoch).toBe(3);
    const [content] =
      await h.client`SELECT excerpt FROM intelligence_evidence_revisions WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence}`;
    expect(content.excerpt).toBeNull();
    const audits =
      await h.client`SELECT actor_kind,actor_user_id,target_id FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND action='intelligence.research.invalidation_delivered'`;
    for (const id of eventIds)
      expect(audits.filter((a) => a.target_id === id)).toEqual([
        expect.objectContaining({
          actor_kind: "system",
          actor_user_id: null,
          target_id: id,
        }),
      ]);
  });
  for (const boundary of ["receipt", "ack", "audit"] as const) {
    it(`rolls back real SQL business/receipt/ACK/audit on ${boundary} failure`, async () => {
      const f = await seed(h);
      await link(h, f);
      await authorized(h, f.owner, (tx) =>
        h.repo.correctManualEvidence(
          executor(tx),
          f.workspaceId,
          f.evidence,
          1,
          { excerpt: "Correction pending delivery" },
        ),
      );
      const [event] =
        await h.client`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId} AND destination='planning' AND acknowledged_at IS NULL ORDER BY generation,id`;
      expect(event).toBeDefined();
      const table =
        boundary === "receipt"
          ? "planning_intelligence_invalidation_receipts"
          : boundary === "ack"
            ? "intelligence_invalidation_outbox"
            : "identity_audit_events";
      const name = `owned_failure_${randomUUID().replaceAll("-", "")}`;
      const when =
        boundary === "ack"
          ? "BEFORE UPDATE OF acknowledged_at"
          : "BEFORE INSERT";
      await h.client.unsafe(
        `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.workspace_id='${f.workspaceId}'::uuid THEN RAISE EXCEPTION 'owned_${boundary}_failure' USING ERRCODE='P0001'; END IF; RETURN NEW; END $$`,
      );
      await h.client.unsafe(
        `CREATE TRIGGER ${name} ${when} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}()`,
      );
      try {
        let failure: unknown;
        try {
          await h.db.transaction((tx) =>
            deliverPlanningInvalidation(tx, h.cap, {
              workspaceId: f.workspaceId,
              eventId: event.id,
            }),
          );
        } catch (error) {
          failure = error;
        }
        const causes: unknown[] = [];
        let current = failure;
        while (
          current &&
          typeof current === "object" &&
          !causes.includes(current)
        ) {
          causes.push(current);
          current = "cause" in current ? current.cause : null;
        }
        expect(causes).toContainEqual(
          expect.objectContaining({
            code: "P0001",
            message: `owned_${boundary}_failure`,
          }),
        );
        const [state] =
          await h.client`SELECT state FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId}`;
        expect(state.state).toBe("current");
        const [outbox] =
          await h.client`SELECT acknowledged_at,consumer_receipt_id FROM intelligence_invalidation_outbox WHERE id=${event.id}`;
        expect(outbox).toEqual({
          acknowledged_at: null,
          consumer_receipt_id: null,
        });
        const [receipts] =
          await h.client`SELECT count(*)::int AS n FROM planning_intelligence_invalidation_receipts WHERE event_id=${event.id}`;
        expect(receipts.n).toBe(0);
        const [audits] =
          await h.client`SELECT count(*)::int AS n FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND target_id=${event.id} AND action='intelligence.research.invalidation_delivered'`;
        expect(audits.n).toBe(0);
      } finally {
        await h.client.unsafe(`DROP TRIGGER ${name} ON ${table}`);
        await h.client.unsafe(`DROP FUNCTION ${name}()`);
      }
      expect(
        await h.db.transaction((tx) =>
          deliverPlanningInvalidation(tx, h.cap, {
            workspaceId: f.workspaceId,
            eventId: event.id,
          }),
        ),
      ).toBe(true);
    });
  }
  it("reconciles an acknowledged commit whose caller response was lost without duplicate receipt or audit", async () => {
    const f = await seed(h);
    await link(h, f);
    await authorized(h, f.owner, (tx) =>
      h.repo.correctManualEvidence(executor(tx), f.workspaceId, f.evidence, 1, {
        excerpt: "Correction for lost response",
      }),
    );
    const [event] =
      await h.client`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId} AND destination='planning' AND acknowledged_at IS NULL ORDER BY generation,id`;
    // Actual commit succeeds; the caller then loses its response. No fabricated
    // rollback or claim of reproducing a network-level PostgreSQL COMMIT failure.
    await expect(
      (async () => {
        await h.db.transaction((tx) =>
          deliverPlanningInvalidation(tx, h.cap, {
            workspaceId: f.workspaceId,
            eventId: event.id,
          }),
        );
        throw new Error("owned_response_lost_after_commit");
      })(),
    ).rejects.toThrow("owned_response_lost_after_commit");
    expect(
      await h.db.transaction((tx) =>
        deliverPlanningInvalidation(tx, h.cap, {
          workspaceId: f.workspaceId,
          eventId: event.id,
        }),
      ),
    ).toBe(false);
    const [r] =
      await h.client`SELECT count(*)::int AS n FROM planning_intelligence_invalidation_receipts WHERE event_id=${event.id}`;
    expect(r.n).toBe(1);
    const [a] =
      await h.client`SELECT count(*)::int AS n FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND target_id=${event.id} AND action='intelligence.research.invalidation_delivered'`;
    expect(a.n).toBe(1);
  });
  for (const reader of ["link", "review"] as const)
    for (const first of ["reader", "redaction"] as const) {
      it(`observes real workspace blocking: ${reader} versus redaction, ${first} first`, async () => {
        const f = await seed(h);
        const version =
          reader === "review"
            ? (await link(h, f)).campaignVersion
            : f.campaignVersion;
        const gate = Promise.withResolvers<void>(),
          entered = Promise.withResolvers<number>(),
          secondPid = Promise.withResolvers<number>();
        const bounded = <T>(promise: Promise<T>, label: string) =>
          Promise.race([
            promise,
            new Promise<never>((_, reject) => {
              const timer = setTimeout(
                () => reject(new Error(`bounded_gate_${label}`)),
                2500,
              );
              timer.unref();
            }),
          ]);
        const readerWork = async (tx: AppTx) => {
          const c = await requireWorkspaceInTransaction(
            tx,
            f.actor as Actor,
            f.workspaceId,
            "owner",
          );
          return reader === "link"
            ? f.research.change(tx, c, {
                campaignId: f.campaign,
                expectedCampaignVersion: version,
                idempotencyKey: randomUUID(),
                opportunityId: f.opportunity.id,
                expectedOpportunityVersion: 1,
              })
            : createCampaignReviewService(references(h, f)).submitReview({
                tx,
                repository: planning(tx),
                scope: { workspaceId: f.workspaceId, actorId: f.actor.userId },
                campaignId: f.campaign,
                expectedVersion: version,
                idempotencyKey: randomUUID(),
                brandRef: { kind: "current", expectedKnowledgeRevision: 0 },
                authorizedWorkspace: c,
              });
        };
        const writerWork = async (tx: AppTx) => {
          await requireWorkspaceInTransaction(
            tx,
            f.actor as Actor,
            f.workspaceId,
            "owner",
          );
          await h.repo.scrubEvidence(
            executor(tx),
            f.workspaceId,
            f.evidence,
            1,
          );
        };
        const run = (kind: "reader" | "redaction", held: boolean) =>
          h.db.transaction(async (tx) => {
            if (kind === "reader" && reader === "review")
              await tx.execute(
                sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`,
              );
            const pidRows = await tx.execute(
                sql`SELECT pg_backend_pid() AS pid`,
              ),
              pid = Number(pidRows[0].pid);
            if (!held) secondPid.resolve(pid);
            const result = await (kind === "reader"
              ? readerWork(tx)
              : writerWork(tx));
            if (held) {
              entered.resolve(pid);
              await bounded(gate.promise, "release");
            }
            return result;
          });
        const firstResult = run(first, true).then(
          (value) => ({ ok: true as const, value }),
          (error) => ({ ok: false as const, error }),
        );
        let secondResult:
          | Promise<
              { ok: true; value: unknown } | { ok: false; error: unknown }
            >
          | undefined;
        try {
          const blocker = await bounded(entered.promise, "first_entered");
          secondResult = run(
            first === "reader" ? "redaction" : "reader",
            false,
          ).then(
            (value) => ({ ok: true as const, value }),
            (error) => ({ ok: false as const, error }),
          );
          const blocked = await bounded(secondPid.promise, "second_pid");
          let observed = false;
          const deadline = Date.now() + 2000;
          while (Date.now() < deadline) {
            const [r] =
              await h.client`SELECT ${blocker}::int=ANY(pg_blocking_pids(${blocked}::int)) AS blocked`;
            if (r.blocked) {
              observed = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(observed).toBe(true);
          gate.resolve();
          const a = await firstResult,
            b = await secondResult;
          expect(a.ok).toBe(true);
          if (first === "reader") expect(b.ok).toBe(true);
          else {
            expect(b.ok).toBe(false);
            if (!b.ok) {
              const codes: string[] = [];
              let error = b.error;
              while (error && typeof error === "object") {
                if ("code" in error) codes.push(String(error.code));
                error = "cause" in error ? error.cause : null;
              }
              expect(
                codes.some((code) =>
                  [
                    "40001",
                    "conflict",
                    "unavailable",
                    "DEPENDENCY_UNAVAILABLE",
                    "VERSION_CONFLICT",
                  ].includes(code),
                ),
              ).toBe(true);
            }
          }
          await drain(h, f.workspaceId);
          const current = await authorized(h, f.owner, (tx, c) =>
            f.research.read(tx, c, f.campaign),
          );
          expect(current.use?.available ?? false).toBe(false);
        } finally {
          gate.resolve();
          await firstResult;
          if (secondResult) await secondResult;
        }
      }, 15000);
    }
  it("campaign audience A to B to A cannot revive the old use; explicit relink allocates a new epoch", async () => {
    const f = await seed(h),
      first = await link(h, f);
    const change = (id: string, version: number) =>
      authorized(h, f.owner, (tx) =>
        planning(tx).patchCampaign({
          workspaceId: f.workspaceId,
          actorId: f.actor.userId,
          campaignId: f.campaign,
          expectedVersion: version,
          idempotencyKey: randomUUID(),
          resolveAudience: async (audienceId) =>
            (await h.repo.getAudience(executor(tx), f.workspaceId, audienceId))
              .item,
          patch: { audienceId: id },
        }),
      );
    const b = await change(f.otherAudience, first.campaignVersion),
      a = await change(f.audience, b.version);
    const unavailable = await authorized(h, f.owner, (tx, c) =>
      f.research.read(tx, c, f.campaign),
    );
    expect(unavailable.use).toMatchObject({
      state: "stale",
      available: false,
      version: 1,
    });
    const fresh = await link(h, f, randomUUID(), a.version);
    expect(fresh.researchEpoch).toBe(2);
    expect(fresh.use).toMatchObject({
      state: "current",
      available: true,
      version: 2,
    });
    const [prior] =
      await h.client`SELECT state,is_current FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId} AND version=1`;
    expect(prior).toEqual({ state: "stale", is_current: false });
  });
  it("manual insight edit needs accepted current facts and explicit opportunity revalidation; archive stays unavailable", async () => {
    const f = await seed(h),
      first = await link(h, f);
    await authorized(h, f.owner, (tx) =>
      h.repo.updateManualInsight(executor(tx), f.workspaceId, f.insight, 2, {
        title: "Revised hypothesis",
        body: "Revised manual interpretation",
        sources: [{ evidenceId: f.evidence, revision: 1 }],
      }),
    );
    await drain(h, f.workspaceId);
    const [insight] =
      await h.client`SELECT version,status FROM intelligence_insights WHERE workspace_id=${f.workspaceId} AND id=${f.insight}`;
    const acceptedVersion =
      insight.status === "accepted"
        ? insight.version
        : (
            await authorized(h, f.owner, (tx) =>
              h.repo.acceptInsight(
                executor(tx),
                f.workspaceId,
                f.insight,
                insight.version,
              ),
            )
          ).version;
    const [op] =
      await h.client`SELECT version FROM intelligence_audience_opportunities WHERE workspace_id=${f.workspaceId} AND id=${f.opportunity.id}`;
    const next = await authorized(h, f.owner, (tx, c) =>
      f.opportunities.revalidateAudienceOpportunity(executor(tx), c, {
        opportunityId: f.opportunity.id,
        expectedVersion: op.version,
        audienceId: f.audience,
        expectedAudienceVersion: 1,
        insightId: f.insight,
        expectedInsightVersion: acceptedVersion,
      }),
    );
    await drain(h, f.workspaceId);
    const linked = await link(
      h,
      { ...f, opportunity: next },
      randomUUID(),
      first.campaignVersion,
    );
    expect(linked.use?.version).toBe(2);
    await authorized(h, f.owner, (tx, c) =>
      f.opportunities.archiveAudienceOpportunity(executor(tx), c, {
        opportunityId: next.id,
        expectedVersion: next.version,
      }),
    );
    await drain(h, f.workspaceId);
    expect(
      (
        await authorized(h, f.owner, (tx, c) =>
          f.research.read(tx, c, f.campaign),
        )
      ).use?.available,
    ).toBe(false);
  });
});

native("Intelligence to Planning binding races", () => {
  let h: ResearchFixture,
    upgraded: { owner: OwnerFixture; campaign: CampaignRef };
  beforeAll(async () => {
    if (!url) throw new Error("explicit database URL required");
    // Prefix 30 stops before 0044, so the campaign below is a real pre-binding
    // row that only the migration can introduce to the research schema.
    h = await openResearchFixture(url, 30);
    vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "native-planning");
    vi.stubEnv(
      "PUBLISHING_KEYRING_KEYS",
      JSON.stringify({
        "native-planning": Buffer.alloc(32, 7).toString("base64"),
      }),
    );
    vi.stubEnv("GOOGLE_CLIENT_ID", "controlled-no-provider");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "controlled-no-provider");
    vi.stubEnv("APP_ORIGIN", "http://127.0.0.1:1");
    // Eager unused Billing composition creates a lazy client; never point it at a real database.
    vi.stubEnv("DATABASE_URL", "postgresql://unused@127.0.0.1:1/unused");
    ({ listPlanningOrganicAccountsInTransaction } = await import(
      "@/modules/publishing/composition"
    ));
    ({ createPlanningSchedulingCampaignResolver } = await import(
      "@/modules/publishing/scheduling-composition"
    ));
    const owner = await h.ownerFixture({ includePlanning: true });
    const campaign = await authorized(h, owner.owner, (tx, c) =>
      planning(tx, c).createCampaign({
        workspaceId: owner.workspaceId,
        actorId: owner.actor.userId,
        idempotencyKey: randomUUID(),
      }),
    );
    expect(campaign.version).toBe(1);
    await h.upgrade(31);
    const [row] =
      await h.client`SELECT research_epoch FROM planning_campaigns WHERE workspace_id=${owner.workspaceId} AND id=${campaign.id}`;
    expect(row.research_epoch).toBe(0);
    upgraded = {
      owner,
      campaign: { id: campaign.id, version: campaign.version },
    };
  }, 180000);
  afterAll(async () => {
    await (await import("@/lib/db")).closeDb();
    if (h) await h.close();
  });
  it("holds INT-BIND-01..05 for a campaign that predates the research binding schema", async () => {
    await bindingRace(
      h,
      await seedCampaign(h, upgraded.owner, upgraded.campaign),
      "upgraded",
    );
  }, 60000);
  it("holds INT-BIND-01..05 for a campaign born with the research binding schema", async () => {
    await bindingRace(h, await seed(h), "fresh");
  }, 60000);
});

native("actual legacy Planning event upgrade", () => {
  it("consumes retained ambiguous historical event only after actual zero-use proof", async () => {
    if (!url) throw new Error("explicit database URL required");
    const h = await openResearchFixture(url, 30);
    try {
      const f = await h.ownerFixture(),
        id = randomUUID();
      await h.client`INSERT INTO intelligence_workspace_state(workspace_id) VALUES(${f.workspaceId}) ON CONFLICT DO NOTHING`;
      // This exact no-locator event is valid under canonical30, not forged under31.
      await h.client`INSERT INTO intelligence_invalidation_outbox(id,workspace_id,generation,event_type,destination) VALUES(${id},${f.workspaceId},1,'corrected','planning')`;
      await h.upgrade();
      expect(
        await h.db.transaction((tx) =>
          deliverPlanningInvalidation(tx, h.cap, {
            workspaceId: f.workspaceId,
            eventId: id,
          }),
        ),
      ).toBe(true);
      const [r] =
        await h.client`SELECT checked_count,stale_count,revoked_count,event_protocol FROM planning_intelligence_invalidation_receipts WHERE event_id=${id}`;
      expect(r).toEqual({
        checked_count: 0,
        stale_count: 0,
        revoked_count: 0,
        event_protocol: "legacy",
      });
      expect(
        await h.db.transaction((tx) =>
          deliverPlanningInvalidation(tx, h.cap, {
            workspaceId: f.workspaceId,
            eventId: id,
          }),
        ),
      ).toBe(false);
    } finally {
      await h.close();
    }
  }, 120000);
});
