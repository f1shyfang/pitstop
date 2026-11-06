import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import { userId } from "@/modules/identity/domain/ids";
import type { SocialPostConfig } from "../infrastructure/config";
import { createPersistedSocialPostFixture } from "../testing/persisted-fixture";

const user = "30000000-0000-4000-8000-000000000001";
const workspace = "30000000-0000-4000-8000-000000000002";
const dataset = "30000000-0000-4000-8000-000000000003";
const post = "30000000-0000-4000-8000-000000000004";
const revision = "30000000-0000-4000-8000-000000000005";
const recording = "30000000-0000-4000-8000-000000000006";
const analysis = "30000000-0000-4000-8000-000000000007";
const actor = {
  userId: userId(user),
  clerkUserId: "clerk-social-test",
  sessionId: "session-test",
} as Actor;
const config: SocialPostConfig = {
  enabled: true,
  workspaceAllowlist: [workspace],
  generatorModel: "fixture-generator",
  checkerModel: "fixture-checker",
  embeddingModel: "fixture-embedding",
  dimensions: 3,
  maxCalls: 20,
  maxSourceChars: 10000,
  contextWindow: 32000,
  framingTokenReserve: 32,
  modelVersion: "fixture-v1",
};
const texts = [
  "Start with one point. Keep the lesson clear.",
  "Try one useful point. Keep the lesson clear.",
  "Share one clear point. Keep the lesson clear.",
];
let generatorCalls = 0;
let duringGenerate: (() => Promise<void>) | undefined;
const modelFactory = () =>
  ({
    async generate() {
      generatorCalls++;
      await duringGenerate?.();
      return {
        status: "response" as const,
        value: {
          schemaVersion: 1 as const,
          variants: texts.map((text, index) => ({
            slot: index + 1,
            text,
            angle: `Angle ${index + 1}`,
            rationale: "A new idea.",
            proposedFactRefs: [],
            proposedPatternRefs: [],
          })),
        },
        observation: {
          modelId: "fixture-generator",
          servedModelId: "fixture-generator",
          responseId: "fixture-response",
          inputTokens: 1,
          outputTokens: 1,
        },
      };
    },
    async validate(
      context: {
        rules: Array<{ ref: { id: string } }>;
        examples: Array<{ ref: { id: string } }>;
        referenceAdaptation?: {
          structure: Array<{
            role:
              | "hook"
              | "setup"
              | "problem"
              | "insight"
              | "evidence"
              | "takeaway"
              | "cta";
            format: "paragraph" | "list" | "line";
            purpose: string;
          }>;
        };
      },
      text: string,
    ) {
      const firstEnd = text.indexOf(".") + 1;
      const sections = (context.referenceAdaptation?.structure ?? []).map(
        (section, index) => {
          const start = index === 0 ? 0 : firstEnd + 1;
          const end = index === 0 ? firstEnd : text.length;
          return {
            ...section,
            start,
            end,
            quote: Array.from(text).slice(start, end).join(""),
          };
        },
      );
      return {
        status: "response" as const,
        value: {
          claimsCompleted: true as const,
          rulesCompleted: true as const,
          originalityCompleted: true as const,
          structureCompleted: true as const,
          claims: [],
          rules: context.rules.map((r) => ({
            ruleId: r.ref.id,
            verdict: "pass" as const,
            reason: "The draft follows the rule.",
          })),
          originality: context.examples.map((e) => ({
            exampleId: e.ref.id,
            verdict: "distinct" as const,
            reason: "The copy is distinct.",
          })),
          structure: { score: 1, notes: [], sections },
        },
        observation: {
          modelId: "fixture-checker",
          servedModelId: "fixture-checker",
          responseId: "fixture-check",
          inputTokens: 1,
          outputTokens: 1,
        },
      };
    },
  }) as unknown as ReturnType<
    typeof import("@/lib/social-post-composition").socialTextModel
  >;

const analysisPayload = {
  schemaVersion: 1,
  taxonomyVersion: "post-library-v1",
  funnel: {
    stage: "awareness",
    explanation: "Introduces an idea.",
    evidence: [],
  },
  contentTypes: [
    { type: "educational", explanation: "Teaches a point.", evidence: [] },
  ],
  sections: [
    {
      id: "hook",
      role: "hook",
      start: 0,
      end: 6,
      quote: "A useful",
      purpose: "Open with the point.",
      format: "line",
    },
    {
      id: "takeaway",
      role: "takeaway",
      start: 7,
      end: 20,
      quote: "writing lesson",
      purpose: "Leave a lesson.",
      format: "paragraph",
    },
  ],
  requires: [],
};

describe("social post persisted drafting journey in PGlite", () => {
  const client = new PGlite();
  const db = drizzle(client) as unknown as AppDb;
  const fixture = createPersistedSocialPostFixture({
    db,
    actor,
    config,
    modelFactory,
  });
  beforeAll(async () => {
    await client.exec(`
      CREATE TABLE users(id uuid primary key,email varchar(254),clerk_user_id varchar(255) unique,display_name varchar(200),image_url varchar(2048),profile_synced_at timestamptz,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
      CREATE TABLE identity_workspaces(id uuid primary key,name text not null,owner_user_id uuid not null,version int not null default 1);
      CREATE TABLE identity_memberships(id uuid primary key default gen_random_uuid(),workspace_id uuid not null,user_id uuid not null,joined_at timestamptz not null default now(),unique(workspace_id,user_id));
      CREATE TABLE dataset_workspaces(id uuid primary key,name text not null,enabled boolean not null default true,epoch int not null default 0,created_at timestamptz default now());
      CREATE TABLE dataset_memberships(workspace_id uuid not null,user_id text not null,role text not null,enabled boolean not null default true,version int not null default 1,primary key(workspace_id,user_id));
      CREATE TABLE identity_dataset_bindings(workspace_id uuid primary key,dataset_workspace_id uuid not null,enabled boolean not null,version int not null,approved_by uuid not null,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
      CREATE TABLE brand_profiles(id uuid primary key default gen_random_uuid(),workspace_id uuid not null unique,revision int not null,fields jsonb not null,selling_mode varchar(16) not null,service_description jsonb);
      CREATE TABLE brand_products(id uuid primary key,workspace_id uuid not null,profile_id uuid not null,name varchar(200) not null,description varchar(4000) not null default '',price_display varchar(200) not null default '',archived_at timestamptz,revision int not null default 1,created_at timestamptz not null default now());
      CREATE TABLE brand_rules(id uuid primary key,workspace_id uuid not null,profile_id uuid not null,kind varchar(8) not null,text varchar(500) not null,normalized_text varchar(500) not null,ordinal int not null,created_at timestamptz not null default now());
      CREATE TABLE dataset_posts(id uuid primary key,workspace_id uuid not null,current_revision_id uuid,canonical_id uuid,suspended boolean not null default false,deleted_at timestamptz,created_at timestamptz not null default now());
      CREATE TABLE dataset_revisions(id uuid primary key,workspace_id uuid not null,post_id uuid not null,observed jsonb not null,patterns jsonb,state text not null,created_by text not null,created_at timestamptz not null default now());
      CREATE TABLE dataset_recordings(id uuid primary key,workspace_id uuid not null,deleted_at timestamptz,upload_state text not null,permissions jsonb not null,permission_version int not null default 1);
      CREATE TABLE dataset_evidence(workspace_id uuid not null,post_id uuid not null,recording_id uuid not null);
      CREATE TABLE dataset_duplicates(workspace_id uuid not null,left_id uuid not null,right_id uuid not null,state text not null);
      CREATE TABLE dataset_post_analyses(id uuid primary key,workspace_id uuid not null,post_id uuid not null,revision_id uuid not null,version int not null,payload jsonb not null,origin text not null,actor_id text,model text,prompt_version text,created_at timestamptz not null default now());
    `);
    await client.exec(
      await readFile(
        new URL(
          "../../../../../drizzle/0017_social_post_drafting.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await client.query("INSERT INTO users(id,clerk_user_id) VALUES($1,$2)", [
      user,
      actor.clerkUserId,
    ]);
    await client.query(
      "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,'Company',$2)",
      [workspace, user],
    );
    await client.query(
      "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
      [workspace, user],
    );
    await client.query(
      "INSERT INTO dataset_workspaces(id,name) VALUES($1,'Reference library')",
      [dataset],
    );
    await client.query(
      "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'consumer')",
      [dataset, actor.clerkUserId],
    );
    await client.query(
      "INSERT INTO identity_dataset_bindings(workspace_id,dataset_workspace_id,enabled,version,approved_by) VALUES($1,$2,true,1,$3)",
      [workspace, dataset, user],
    );
    await client.query(
      "INSERT INTO brand_profiles(workspace_id,revision,fields,selling_mode) VALUES($1,3,$2,'products')",
      [
        workspace,
        JSON.stringify({
          name: { value: "Example Co" },
          whatYouDo: { value: "Writing tools for small teams." },
          whoBuys: { value: "Small team founders." },
        }),
      ],
    );
    await client.query(
      "INSERT INTO brand_rules(id,workspace_id,profile_id,kind,text,normalized_text,ordinal) VALUES($1,$2,(SELECT id FROM brand_profiles WHERE workspace_id=$2),'do','Use clear language.','use clear language.',0)",
      ["30000000-0000-4000-8000-000000000008", workspace],
    );
    await client.query(
      "INSERT INTO brand_rules(id,workspace_id,profile_id,kind,text,normalized_text,ordinal) VALUES($1,$2,(SELECT id FROM brand_profiles WHERE workspace_id=$2),'dont','Avoid unsupported claims.','avoid unsupported claims.',1)",
      ["30000000-0000-4000-8000-000000000009", workspace],
    );
    await client.query(
      "INSERT INTO dataset_workspaces(id,name) VALUES($1,'placeholder') ON CONFLICT DO NOTHING",
      [dataset],
    );
    const body = "A useful writing lesson";
    const payload = {
      ...analysisPayload,
      sections: [
        { ...analysisPayload.sections[0], end: 8, quote: "A useful" },
        {
          ...analysisPayload.sections[1],
          start: 9,
          end: body.length,
          quote: "writing lesson",
        },
      ],
    };
    await client.query(
      "INSERT INTO dataset_posts(id,workspace_id,current_revision_id) VALUES($1,$2,$3)",
      [post, dataset, revision],
    );
    await client.query(
      "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by) VALUES($1,$2,$3,$4,'{}','approved','fixture')",
      [
        revision,
        dataset,
        post,
        JSON.stringify({
          body,
          platform: "x",
          author: "Reference Writer",
          completeness: "complete",
        }),
      ],
    );
    await client.query(
      "INSERT INTO dataset_recordings(id,workspace_id,upload_state,permissions) VALUES($1,$2,'ready',$3)",
      [
        recording,
        dataset,
        JSON.stringify({
          internalReview: "allowed",
          downstreamUse: "allowed",
          externalModel: "allowed",
        }),
      ],
    );
    await client.query(
      "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id) VALUES($1,$2,$3)",
      [dataset, post, recording],
    );
    await client.query(
      "INSERT INTO dataset_post_analyses(id,workspace_id,post_id,revision_id,version,payload,origin) VALUES($1,$2,$3,$4,1,$5,'human')",
      [analysis, dataset, post, revision, JSON.stringify(payload)],
    );
  });
  afterAll(async () => client.close());

  const createInput = {
    workspaceId: workspace,
    sourcePostId: post,
    expectedSourceRevision: revision,
    expectedAnalysisId: analysis,
    expectedBrandVersion: 3,
    confirmedAssertions: ["companyName", "businessSummary"],
    additionalAssertions: [],
    brief: {
      audience: "Founders",
      topic: "Writing",
      objective: "Teach",
      takeaway: "Use a clear point.",
    },
    voice: "",
    structureConfirmed: true,
    supportingContext: {},
  };
  async function queuedDraft() {
    const response = await fixture.handle(
      fixture.request(["drafts"], "POST", createInput),
      ["drafts"],
    );
    expect(response.status).toBe(201);
    const draft = (await response.json()).draft;
    const path = ["drafts", draft.id, "generate"];
    const queued = await fixture.handle(
      fixture.request(path, "POST", { workspaceId: workspace }),
      path,
    );
    expect(queued.status).toBe(202);
    return { draft, path, job: (await queued.json()).job };
  }
  it("coalesces active generation and exhausts the atomic allowance before model dispatch", async () => {
    const { draft, path, job } = await queuedDraft();
    const before = generatorCalls;
    const duplicate = await fixture.handle(
      fixture.request(path, "POST", { workspaceId: workspace }),
      path,
    );
    expect((await duplicate.json()).job.id).toBe(job.id);
    await client.query(
      "INSERT INTO social_post_draft_allowance(workspace_id,used,call_limit) VALUES($1,20,20) ON CONFLICT(workspace_id) DO UPDATE SET used=20,call_limit=20",
      [workspace],
    );
    await fixture.worker.runOnce();
    expect(generatorCalls).toBe(before);
    const result = await client.query<{ state: string; error: string }>(
      "SELECT state,error FROM social_post_draft_jobs WHERE id=$1",
      [job.id],
    );
    expect(result.rows[0].state).toBe("failed");
    expect(result.rows[0].error).toContain("allowance");
    await client.query(
      "UPDATE social_post_draft_allowance SET used=0 WHERE workspace_id=$1",
      [workspace],
    );
    await client.query("DELETE FROM social_post_drafts WHERE id=$1", [
      draft.id,
    ]);
  });
  it("preserves a concurrent editor save and fences the late generation", async () => {
    const { draft, job } = await queuedDraft();
    duringGenerate = async () => {
      const path = ["drafts", draft.id, "slots", "1"];
      const saved = await fixture.handle(
        fixture.request(path, "PATCH", {
          workspaceId: workspace,
          text: "A new confirmed thought.",
          expectedRevision: 1,
        }),
        path,
      );
      expect(saved.status).toBe(200);
    };
    try {
      await fixture.worker.runOnce();
    } finally {
      duringGenerate = undefined;
    }
    const slots = await client.query<{
      slot: number;
      text: string;
      revision: number;
    }>(
      "SELECT slot,text,revision FROM social_post_draft_slots WHERE draft_id=$1 ORDER BY slot",
      [draft.id],
    );
    expect(slots.rows[0]).toMatchObject({
      text: "A new confirmed thought.",
      revision: 2,
    });
    expect(slots.rows[1].text).toBe("");
    const result = await client.query<{ state: string; error: string }>(
      "SELECT state,error FROM social_post_draft_jobs WHERE id=$1",
      [job.id],
    );
    expect(result.rows[0].state).toBe("failed");
    expect(result.rows[0].error).toContain("changed");
    await client.query(
      "UPDATE social_post_draft_allowance SET used=0 WHERE workspace_id=$1",
      [workspace],
    );
    await client.query("DELETE FROM social_post_drafts WHERE id=$1", [
      draft.id,
    ]);
  });

  it("creates, generates, checks, accepts, exports, then blocks reuse after source permission revocation", async () => {
    const prefillResponse = await fixture.handle(
      fixture.request(["context"], "POST", {
        workspaceId: workspace,
        sourcePostId: post,
      }),
      ["context"],
    );
    expect(
      prefillResponse.status,
      JSON.stringify(await prefillResponse.clone().json()),
    ).toBe(200);
    const prefill = await prefillResponse.json();
    expect(
      prefill.brandKit.assertions.map((item: { id: string }) => item.id),
    ).toContain("companyName");
    const created = await fixture.handle(
      fixture.request(["drafts"], "POST", {
        workspaceId: workspace,
        sourcePostId: post,
        expectedSourceRevision: revision,
        expectedAnalysisId: analysis,
        expectedBrandVersion: 3,
        confirmedAssertions: ["companyName", "businessSummary"],
        additionalAssertions: [],
        brief: {
          audience: "Founders",
          topic: "Writing",
          objective: "Teach",
          takeaway: "Use a clear point.",
        },
        voice: "",
        structureConfirmed: true,
        supportingContext: {},
      }),
      ["drafts"],
    );
    expect(created.status, JSON.stringify(await created.clone().json())).toBe(
      201,
    );
    const draft = (await created.json()).draft;
    const draftId = draft.id as string;
    expect(
      draft.context.rules.map((rule: { text: string }) => rule.text),
    ).toEqual(["DO: Use clear language.", "DO NOT: Avoid unsupported claims."]);
    const generated = await fixture.handle(
      fixture.request(["drafts", draftId, "generate"], "POST", {
        workspaceId: workspace,
      }),
      ["drafts", draftId, "generate"],
    );
    expect(generated.status).toBe(202);
    const job = (await generated.json()).job;
    expect(await fixture.worker.runOnce()).toBe(job.id);
    const polled = await fixture.handle(
      new Request(
        `https://social-post-test.invalid/api/creative/social-posts/jobs/${job.id}?workspaceId=${workspace}`,
      ),
      ["jobs", job.id],
    );
    const polledJob = (await polled.json()).job;
    expect(polledJob.state, polledJob.error).toBe("succeeded");
    const validated = await fixture.handle(
      fixture.request(["drafts", draftId, "validate"], "POST", {
        workspaceId: workspace,
        slot: 1,
      }),
      ["drafts", draftId, "validate"],
    );
    expect(
      validated.status,
      JSON.stringify(await validated.clone().json()),
    ).toBe(200);
    expect((await validated.json()).validation[0].passed).toBe(true);
    const accepted = await fixture.handle(
      fixture.request(["drafts", draftId, "accept"], "POST", {
        workspaceId: workspace,
        slot: 1,
        expectedRevision: 2,
      }),
      ["drafts", draftId, "accept"],
    );
    expect(accepted.status).toBe(200);
    const exportKey = "30000000-0000-4000-8000-000000000099";
    const exportPath = ["drafts", draftId, "export"];
    const exported = await fixture.handle(
      fixture.request(
        exportPath,
        "POST",
        { workspaceId: workspace, slot: 1 },
        exportKey,
      ),
      exportPath,
    );
    expect((await exported.json()).text).toBe(texts[0]);
    const collision = await fixture.handle(
      fixture.request(
        ["drafts", draftId, "validate"],
        "POST",
        { workspaceId: workspace, slot: 1 },
        exportKey,
      ),
      ["drafts", draftId, "validate"],
    );
    expect(collision.status).toBe(409);
    config.checkerModel = "fixture-checker-revised";
    const staleReceipt = await fixture.handle(
      fixture.request(exportPath, "POST", { workspaceId: workspace, slot: 1 }),
      exportPath,
    );
    expect(staleReceipt.status).toBe(409);
    config.checkerModel = "fixture-checker";
    await client.query(
      "UPDATE dataset_recordings SET permissions=jsonb_set(permissions,'{externalModel}','\"denied\"') WHERE id=$1",
      [recording],
    );
    const read = await fixture.handle(
      new Request(
        `https://social-post-test.invalid/api/creative/social-posts/drafts/${draftId}?workspaceId=${workspace}`,
      ),
      ["drafts", draftId],
    );
    const historical = (await read.json()).draft;
    expect(historical.sourceStatus).toBe("revoked");
    expect(historical.reference.body).toBe("");
    expect(historical.structure).toEqual([]);
    expect(historical.slots[0].validation).toBeNull();
    expect(historical.slots[0].text).toBe(texts[0]);
    expect(historical.slots[0].acceptedAt).toBeNull();
    const receipts = await client.query<{ response: unknown }>(
      "SELECT response FROM social_post_draft_commands",
    );
    expect(JSON.stringify(receipts.rows)).not.toContain(
      "A useful writing lesson",
    );
    await client.query("DELETE FROM dataset_revisions WHERE id=$1", [revision]);
    const persisted = await client.query<{
      reference: { body: string };
      structure: unknown[];
    }>("SELECT reference,structure FROM social_post_drafts WHERE id=$1", [
      draftId,
    ]);
    expect(persisted.rows[0].reference.body).toBe("");
    expect(persisted.rows[0].structure).toEqual([]);
    const retained = await client.query<{ text: string }>(
      "SELECT text FROM social_post_draft_slots WHERE draft_id=$1 AND slot=1",
      [draftId],
    );
    expect(retained.rows[0].text).toBe(texts[0]);
    const blocked = await fixture.handle(
      fixture.request(exportPath, "POST", { workspaceId: workspace, slot: 1 }),
      exportPath,
    );
    expect(blocked.status).toBe(404);
    const replay = await fixture.handle(
      fixture.request(
        exportPath,
        "POST",
        { workspaceId: workspace, slot: 1 },
        exportKey,
      ),
      exportPath,
    );
    expect(replay.status).toBe(404);
  });
});
