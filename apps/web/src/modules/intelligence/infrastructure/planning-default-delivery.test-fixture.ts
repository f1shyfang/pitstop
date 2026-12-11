/** Test-only bounded reuse of the actual Planning workflow producer/review helpers. */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { expect, vi } from "vitest";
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
import { createPlanningSqlConnection } from "@/modules/planning/infrastructure/planning-sql-connection";
import { PlanningPostgresRepository } from "@/modules/planning/infrastructure/postgres-repository";
import { createAudienceOpportunityService } from "../application/audience-opportunities";
import { createOpportunityRepository } from "./audience-opportunity-repository";
import type { AppTxExecutor } from "./drizzle-repository";
import type { ResearchFixture } from "./pilot-research-protocol.test-fixture";
import { deliverPlanningInvalidation } from "./planning-invalidation-coordinator";

let listPlanningOrganicAccountsInTransaction: typeof import("@/modules/publishing/composition").listPlanningOrganicAccountsInTransaction;
let createPlanningSchedulingCampaignResolver: typeof import("@/modules/publishing/scheduling-composition").createPlanningSchedulingCampaignResolver;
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
async function seed(h: ResearchFixture) {
  const f = await h.ownerFixture({ includePlanning: true }),
    service = services(h);
  const facts = await authorized(h, f.owner, async (tx) => {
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
  const campaign = await authorized(h, f.owner, (tx, c) =>
    planning(tx, c).createCampaign({
      workspaceId: f.workspaceId,
      actorId: f.actor.userId,
      idempotencyKey: randomUUID(),
    }),
  );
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
  return {
    ...f,
    ...facts,
    opportunity,
    campaign: configured.id,
    campaignVersion: configured.version,
    ...service,
  };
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

export async function configureDefaultDeliveryWorkflow() {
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
  vi.stubEnv("DATABASE_URL", "postgresql://unused@127.0.0.1:1/unused");
  ({ listPlanningOrganicAccountsInTransaction } = await import(
    "@/modules/publishing/composition"
  ));
  ({ createPlanningSchedulingCampaignResolver } = await import(
    "@/modules/publishing/scheduling-composition"
  ));
}
export { approve, authorized, drain, executor, link, review, seed };
