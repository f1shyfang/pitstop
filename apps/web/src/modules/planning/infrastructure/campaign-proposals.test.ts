import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { asPostgresJsTestDatabase } from "./pglite-test-driver";

const fixture = vi.hoisted(() => ({
  database: undefined as AppDb | undefined,
  subject: "proposal-member",
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!fixture.database) throw Error("closed proposal fixture");
    return fixture.database;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.subject,
    sessionId: "proposal-session",
  }),
  currentUser: async () => null,
}));
const origin = "https://proposal.test.invalid",
  workspace = randomUUID(),
  owner = randomUUID(),
  actor = randomUUID(),
  outsider = randomUUID(),
  thread = randomUUID();
let engine: PGlite,
  routes: typeof import("@/app/api/planning/[...segments]/route");
beforeEach(async () => {
  vi.stubEnv("APP_ORIGIN", origin);
  engine = new PGlite();
  for (const name of [
    "0000_create_users",
    "0001_sudden_salo",
    "0002_identity_foundation",
    "0003_brand",
    "0004_intelligence",
    "0005_planning",
    "0006_creative",
    "0013_brand_demo_refresh_admission",
    "0060_planning_message_media_versions",
  ])
    await engine.exec(
      await readFile(
        new URL(`../../../../drizzle/${name}.sql`, import.meta.url),
        "utf8",
      ),
    );
  // Historical modular fixture only; native owner verifies real current admission and worker.
  await engine.exec(`ALTER TABLE planning_requests ADD COLUMN pilot_protocol text,ADD COLUMN pilot_operation_id uuid,ADD COLUMN pilot_request_key uuid,ADD COLUMN pilot_request_digest text;
 ALTER TABLE planning_messages ADD COLUMN pilot_observation_id uuid;
 CREATE TABLE planning_pilot_relay_observations(id uuid,workspace_id uuid,operation_id uuid);
 CREATE TABLE planning_pilot_relay_operations(id uuid,workspace_id uuid,intent_canonical text);
 CREATE FUNCTION planning_pilot_relay_dataset_scope_current(uuid,uuid,jsonb,boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
 CREATE FUNCTION planning_pilot_relay_brand_scope_current(uuid,jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
 CREATE TABLE test_capacity_effects(campaign_id uuid);
 CREATE FUNCTION planning_pilot_settle_campaign(uuid,uuid,uuid,text,text,uuid,text,uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF current_setting('test.fail_capacity',true)='true' THEN RAISE EXCEPTION 'capacity fixture refusal' USING ERRCODE='PL429'; END IF;
 INSERT INTO test_capacity_effects VALUES($3); END $$;`);
  fixture.database = asPostgresJsTestDatabase(
    drizzle(engine, { schema }) as unknown as AppDb,
  );
  for (const [id, subject] of [
    [owner, "proposal-owner"],
    [actor, "proposal-member"],
    [outsider, "proposal-outsider"],
  ])
    await engine.query(
      "INSERT INTO users(id,email,clerk_user_id) VALUES($1,$2,$3)",
      [id, `${subject}@test.invalid`, subject],
    );
  await engine.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,'Proposals',$2)",
      [workspace, owner],
    );
    for (const id of [owner, actor])
      await tx.query(
        "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
        [workspace, id],
      );
  });
  await engine.query(
    "INSERT INTO planning_threads(id,workspace_id,title,created_by) VALUES($1,$2,'Ideas',$3)",
    [thread, workspace, actor],
  );
  fixture.subject = "proposal-member";
  routes = await import("@/app/api/planning/[...segments]/route");
}, 30000);
afterEach(async () => {
  fixture.database = undefined;
  if (engine) await engine.close();
  vi.unstubAllEnvs();
});
const path = (suffix: string) =>
  `${origin}/api/planning/${suffix}?workspaceId=${workspace}`;
function read(suffix: string) {
  return routes.GET(new Request(path(suffix)));
}
function post(suffix: string, body: unknown, key = randomUUID()) {
  return routes.POST(
    new Request(path(suffix), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "sec-fetch-site": "same-origin",
        "idempotency-key": key,
      },
      body: JSON.stringify(body),
    }),
  );
}
// Controlled durable completion shape; root's native fixture drives the actual worker/store.
async function completed(
  draft: Record<string, unknown> = { objectiveText: "Source objective" },
) {
  const request = randomUUID(),
    message = randomUUID(),
    userMessage = randomUUID(),
    attempt = randomUUID(),
    proposal = randomUUID(),
    lease = randomUUID();
  const output = {
    kind: "chat",
    text: "Source assistant text",
    proposal: draft,
  };
  const firstSequence = Number(
    (
      await engine.query<{ n: number }>(
        "SELECT coalesce(max(sequence),0)::int+1 n FROM planning_messages WHERE thread_id=$1",
        [thread],
      )
    ).rows[0].n,
  );
  await engine.query(
    `INSERT INTO planning_requests(id,workspace_id,created_by,actor_id,kind,thread_id,state,input,input_hash,provider_operation_id) VALUES($1,$2,$3,$3,'chat',$4,'succeeded',$5::jsonb,$6,'operation-verified')`,
    [
      request,
      workspace,
      actor,
      thread,
      JSON.stringify({ intent: "campaign", messageId: userMessage }),
      createHash("sha256")
        .update(
          JSON.stringify({
            text: "Campaign request",
            intent: "campaign",
            brandReference: null,
          }),
        )
        .digest("hex"),
    ],
  );
  await engine.query(
    `INSERT INTO planning_messages(id,workspace_id,thread_id,sequence,role,text,intent,request_id,created_by) VALUES($1,$2,$3,$7,'user','Campaign request','campaign',$4,$5),($6,$2,$3,$8,'assistant','Source assistant text','general',$4,$5)`,
    [
      userMessage,
      workspace,
      thread,
      request,
      actor,
      message,
      firstSequence,
      firstSequence + 1,
    ],
  );
  await engine.query(
    `INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,dispatch_marked_at,completed_at,ended_at,remote_operation_id,billing_reservation_id,delivery_reference,billable_units,validated_output,settlement_state) VALUES($1,$2,$3,1,$4,'completed',now(),now(),now(),'operation-verified','reservation-verified','delivery-verified',1,$5::jsonb,'capture_pending')`,
    [attempt, workspace, request, lease, JSON.stringify(output)],
  );
  await engine.query(
    `INSERT INTO planning_billing_settlement_outbox(workspace_id,request_id,attempt_id,reservation_id,action,delivery_reference,units,idempotency_key) VALUES($1,$2,$3,'reservation-verified','capture','delivery-verified',1,$4)`,
    [workspace, request, attempt, randomUUID()],
  );
  await engine.query(
    `INSERT INTO planning_proposals(id,workspace_id,thread_id,request_id,message_id,draft_payload,created_by) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`,
    [
      proposal,
      workspace,
      thread,
      request,
      message,
      JSON.stringify(draft),
      actor,
    ],
  );
  return { proposal, request, message, attempt };
}
async function counts() {
  return (
    await engine.query<{
      drafts: number;
      receipts: number;
      capacity: number;
      audits: number;
    }>(
      `SELECT (SELECT count(*)::int FROM planning_campaigns) drafts,(SELECT count(*)::int FROM planning_idempotency) receipts,(SELECT count(*)::int FROM test_capacity_effects) capacity,(SELECT count(*)::int FROM identity_audit_events) audits`,
    )
  ).rows[0];
}
it("reads only a verified owned proposal and exposes its bounded assistant pointer", async () => {
  const source = await completed();
  const response = await read(`proposals/${source.proposal}`);
  expect(response.status, await response.clone().text()).toBe(200);
  expect((await response.json()).data).toEqual({
    id: source.proposal,
    threadId: thread,
    requestId: source.request,
    messageId: source.message,
    version: 1,
    state: "proposed",
    draft: { objectiveText: "Source objective" },
    acceptedCampaignId: null,
  });
  const page = await read(`threads/${thread}/messages`);
  expect(page.status, await page.clone().text()).toBe(200);
  expect(
    (await page.json()).data.items.find(
      (row: { id: string }) => row.id === source.message,
    ),
  ).toHaveProperty("proposalId", source.proposal);
  expect(await counts()).toMatchObject({ drafts: 0, receipts: 0, capacity: 0 });
});
it("accepts a reviewed replacement once and preserves the immutable provider source", async () => {
  const source = await completed();
  const key = randomUUID(),
    body = {
      expectedVersion: 1,
      reviewedDraft: { objectiveText: "Reviewed objective" },
    };
  const first = await post(`proposals/${source.proposal}/accept`, body, key);
  expect(first.status, await first.clone().text()).toBe(200);
  const receipt = (await first.json()).data;
  expect(receipt).toMatchObject({
    proposalId: source.proposal,
    state: "accepted",
    version: 2,
    campaignId: expect.any(String),
  });
  const saved = (
    await engine.query("SELECT * FROM planning_campaigns WHERE id=$1", [
      receipt.campaignId,
    ])
  ).rows[0];
  expect(saved).toMatchObject({
    state: "draft",
    objective_text: "Reviewed objective",
    audience_id: null,
    review_brief_id: null,
  });
  expect(
    (
      await engine.query(
        "SELECT draft_payload FROM planning_proposals WHERE id=$1",
        [source.proposal],
      )
    ).rows[0],
  ).toEqual({ draft_payload: { objectiveText: "Source objective" } });
  const before = await counts();
  const replay = await post(`proposals/${source.proposal}/accept`, body, key);
  expect((await replay.json()).data).toEqual(receipt);
  expect(await counts()).toEqual(before);
  expect(before).toMatchObject({ drafts: 1, receipts: 1, capacity: 1 });
});

it.each([
  ["request failed", "UPDATE planning_requests SET state='failed'"],
  ["cancelled", "UPDATE planning_requests SET cancel_requested_at=now()"],
  [
    "Pilot",
    "UPDATE planning_requests SET pilot_protocol='pilot_planning_relay_v1'",
  ],
  ["foreign initiator", `UPDATE planning_requests SET actor_id='${owner}'`],
  ["source creator", `UPDATE planning_proposals SET created_by='${owner}'`],
  [
    "wrong message role",
    "UPDATE planning_messages SET role='user' WHERE role='assistant'",
  ],
  [
    "wrong assistant text",
    "UPDATE planning_messages SET text='Changed' WHERE role='assistant'",
  ],
  ["wrong proposal", "UPDATE planning_proposals SET draft_payload='{}'::jsonb"],
  [
    "output mismatch",
    `UPDATE planning_request_attempts SET validated_output='{"kind":"chat","text":"Different","proposal":{"objectiveText":"Source objective"}}'::jsonb`,
  ],
  [
    "different operation",
    "UPDATE planning_request_attempts SET remote_operation_id='different'",
  ],
  [
    "no dispatch stamp",
    "UPDATE planning_request_attempts SET dispatch_marked_at=NULL",
  ],
  ["different attempt", "UPDATE planning_request_attempts SET ordinal=2"],
  ["wrong capture", "UPDATE planning_billing_settlement_outbox SET units=2"],
  [
    "missing reservation",
    "UPDATE planning_request_attempts SET billing_reservation_id=NULL",
  ],
  [
    "media context",
    "UPDATE planning_requests SET input=input||'{" +
      '"mediaRefs":[]' +
      "}'::jsonb",
  ],
])(
  "refuses %s completion without a pointer or any decision effects",
  async (_name, change) => {
    const source = await completed();
    await engine.exec(change);
    const before = await counts();
    expect((await read(`proposals/${source.proposal}`)).status).toBe(404);
    for (const action of ["accept", "reject"])
      expect(
        (
          await post(`proposals/${source.proposal}/${action}`, {
            expectedVersion: 1,
          })
        ).status,
      ).toBe(404);
    const response = await read(`threads/${thread}/messages`);
    expect(response.status).toBe(200);
    expect(
      (await response.json()).data.items.every(
        (row: { proposalId?: string }) => row.proposalId === undefined,
      ),
    ).toBe(true);
    expect(await counts()).toEqual(before);
  },
);
it("keeps permanent exact receipts across later draft archive and rejects changed commands and decisions", async () => {
  const source = await completed();
  const key = randomUUID(),
    body = { expectedVersion: 1 };
  const response = await post(`proposals/${source.proposal}/accept`, body, key);
  expect(response.status).toBe(200);
  const first = (await response.json()).data;
  await engine.query(
    "UPDATE planning_campaigns SET state='archived',archived_at=now(),version=version+1,objective_text='Later user edit' WHERE id=$1",
    [first.campaignId],
  );
  const before = await counts();
  await engine.exec(
    "UPDATE planning_idempotency SET created_at=now()-interval '48 hours'",
  );
  expect(
    (
      await (
        await post(`proposals/${source.proposal}/accept`, body, key)
      ).json()
    ).data,
  ).toEqual(first);
  expect(
    (
      await post(
        `proposals/${source.proposal}/accept`,
        { expectedVersion: 1, reviewedDraft: {} },
        key,
      )
    ).status,
  ).toBe(409);
  expect((await post(`proposals/${source.proposal}/accept`, body)).status).toBe(
    200,
  );
  expect(
    (await post(`proposals/${source.proposal}/accept`, { expectedVersion: 2 }))
      .status,
  ).toBe(409);
  expect(
    (await post(`proposals/${source.proposal}/reject`, { expectedVersion: 2 }))
      .status,
  ).toBe(409);
  expect(await counts()).toMatchObject({
    drafts: 1,
    capacity: 1,
    audits: before?.audits,
  });
  const receipts = (
    await engine.query<{ result: unknown; permanent: boolean }>(
      "SELECT result,expires_at='infinity'::timestamptz permanent FROM planning_idempotency",
    )
  ).rows;
  expect(receipts.every((row) => row.permanent)).toBe(true);
  expect(JSON.stringify(receipts)).not.toMatch(
    /Source objective|Reviewed objective|Later user edit|reservation-verified/,
  );
});
it("refuses duplicate source rows including after original acceptance, without a fresh campaign", async () => {
  const source = await completed(),
    body = { expectedVersion: 1 },
    key = randomUUID();
  const first = (
    await (await post(`proposals/${source.proposal}/accept`, body, key)).json()
  ).data;
  const clone = randomUUID();
  await engine.query(
    `INSERT INTO planning_proposals(id,workspace_id,thread_id,request_id,message_id,draft_payload,created_by) SELECT $1,workspace_id,thread_id,request_id,message_id,draft_payload,created_by FROM planning_proposals WHERE id=$2`,
    [clone, source.proposal],
  );
  const before = await counts();
  for (const id of [source.proposal, clone]) {
    expect((await read(`proposals/${id}`)).status).toBe(404);
    expect((await post(`proposals/${id}/accept`, body)).status).toBe(404);
  }
  expect(
    (await (await read(`threads/${thread}/messages`)).json()).data.items.every(
      (row: { proposalId?: string }) => !row.proposalId,
    ),
  ).toBe(true);
  expect(
    (
      await (
        await post(`proposals/${source.proposal}/accept`, body, key)
      ).json()
    ).data,
  ).toEqual(first);
  expect(await counts()).toEqual(before);
});
it("uses explicit replacement omission semantics and does not merge omitted source fields", async () => {
  const audience = randomUUID(),
    angle = randomUUID();
  await engine.query(
    "INSERT INTO intelligence_audiences(workspace_id,id,name,normalized_name,position) VALUES($1,$2,'Audience','audience',0)",
    [workspace, audience],
  );
  await engine.query(
    "INSERT INTO planning_angles(workspace_id,id,audience_id,name,normalized_name,description,provenance,created_by) VALUES($1,$2,$3,'Angle','angle','Description','manual',$4)",
    [workspace, angle, audience, actor],
  );
  const source = await completed({
    objectiveText: "Source objective",
    audienceId: audience,
    angleIds: [angle],
  });
  const response = await post(`proposals/${source.proposal}/accept`, {
    expectedVersion: 1,
    reviewedDraft: {},
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const decision = (await response.json()).data;
  expect(
    (
      await engine.query(
        "SELECT objective_text,audience_id FROM planning_campaigns WHERE id=$1",
        [decision.campaignId],
      )
    ).rows[0],
  ).toEqual({ objective_text: null, audience_id: null });
  expect(
    (await engine.query("SELECT count(*)::int n FROM planning_campaign_angles"))
      .rows[0],
  ).toEqual({ n: 0 });
});
it("keeps selected angle order, validates active references, and rolls back capacity/audit failures", async () => {
  const audience = randomUUID(),
    a = randomUUID(),
    b = randomUUID();
  await engine.query(
    "INSERT INTO intelligence_audiences(workspace_id,id,name,normalized_name,position) VALUES($1,$2,'Audience','audience',40)",
    [workspace, audience],
  );
  for (const [id, name] of [
    [a, "First"],
    [b, "Second"],
  ])
    await engine.query(
      "INSERT INTO planning_angles(workspace_id,id,audience_id,name,normalized_name,description,provenance,created_by) VALUES($1,$2,$3,$4,$4,'Details','manual',$5)",
      [workspace, id, audience, name, actor],
    );
  const source = await completed({ audienceId: audience, angleIds: [b, a] });
  const before = await counts();
  await engine.query(
    "UPDATE planning_angles SET archived_at=now() WHERE id=$1",
    [b],
  );
  expect(
    (await post(`proposals/${source.proposal}/accept`, { expectedVersion: 1 }))
      .status,
  ).toBe(409);
  expect(await counts()).toEqual(before);
  await engine.query(
    "UPDATE planning_angles SET archived_at=NULL WHERE id=$1",
    [b],
  );
  expect(
    (
      await post(`proposals/${source.proposal}/accept`, {
        expectedVersion: 1,
        reviewedDraft: { audienceId: audience, angleIds: [randomUUID()] },
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await post(`proposals/${source.proposal}/accept`, {
        expectedVersion: 1,
        reviewedDraft: { audienceId: randomUUID() },
      })
    ).status,
  ).toBe(404);
  expect(await counts()).toEqual(before);
  await engine.exec("SET test.fail_capacity='true'");
  expect(
    (await post(`proposals/${source.proposal}/accept`, { expectedVersion: 1 }))
      .status,
  ).toBe(429);
  expect(await counts()).toEqual(before);
  expect(
    (await (await read(`proposals/${source.proposal}`)).json()).data.state,
  ).toBe("proposed");
  await engine.exec("SET test.fail_capacity='false'");
  const result = await post(`proposals/${source.proposal}/accept`, {
    expectedVersion: 1,
  });
  expect(result.status, await result.clone().text()).toBe(200);
  const decision = (await result.json()).data;
  expect(
    (
      await engine.query<{ angle_id: string }>(
        "SELECT angle_id FROM planning_campaign_angles WHERE campaign_id=$1 ORDER BY position",
        [decision.campaignId],
      )
    ).rows.map((row) => row.angle_id),
  ).toEqual([b, a]);
});
it("rejects once with no draft and keeps membership, actor and strict body boundaries", async () => {
  const source = await completed(),
    key = randomUUID();
  fixture.subject = "proposal-owner";
  expect((await read(`proposals/${source.proposal}`)).status).toBe(404);
  expect(
    (await post(`proposals/${source.proposal}/accept`, { expectedVersion: 1 }))
      .status,
  ).toBe(404);
  fixture.subject = "proposal-outsider";
  expect((await read(`proposals/${source.proposal}`)).status).toBe(404);
  fixture.subject = "proposal-member";
  for (const body of [
    { expectedVersion: 0 },
    { expectedVersion: 1, reviewedDraft: null },
    { expectedVersion: 1, reviewedDraft: { audienceId: null } },
    { expectedVersion: 1, reviewedDraft: { angleIds: [randomUUID()] } },
    { expectedVersion: 1, reviewedDraft: { objectiveText: "x".repeat(2001) } },
    { expectedVersion: 1, reviewedDraft: { objectiveText: "bad\u0001" } },
    { expectedVersion: 1, reviewedDraft: { approved: true } },
    { expectedVersion: 1, reviewedDraft: { angleIds: [], extra: true } },
  ])
    expect(
      (await post(`proposals/${source.proposal}/accept`, body)).status,
    ).toBe(422);
  expect(
    (
      await post(`proposals/${source.proposal}/reject`, {
        expectedVersion: 1,
        reviewedDraft: {},
      })
    ).status,
  ).toBe(422);
  expect(
    (await post(`proposals/${source.proposal}/reject`, { expectedVersion: 2 }))
      .status,
  ).toBe(409);
  const result = await post(
    `proposals/${source.proposal}/reject`,
    { expectedVersion: 1 },
    key,
  );
  expect(result.status).toBe(200);
  const receipt = (await result.json()).data;
  expect(receipt).toEqual({
    proposalId: source.proposal,
    state: "rejected",
    version: 2,
    campaignId: null,
  });
  expect(
    (
      await (
        await post(
          `proposals/${source.proposal}/reject`,
          { expectedVersion: 1 },
          key,
        )
      ).json()
    ).data,
  ).toEqual(receipt);
  expect(
    (await post(`proposals/${source.proposal}/accept`, { expectedVersion: 2 }))
      .status,
  ).toBe(409);
  expect(await counts()).toMatchObject({ drafts: 0, capacity: 0, receipts: 1 });
  await engine.query(
    "DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2",
    [workspace, actor],
  );
  expect(
    (
      await post(
        `proposals/${source.proposal}/reject`,
        { expectedVersion: 1 },
        key,
      )
    ).status,
  ).toBe(404);
});
it("rolls the decision, draft, receipt and capacity back if decision audit fails", async () => {
  const source = await completed(),
    key = randomUUID(),
    body = { expectedVersion: 1 };
  await engine.exec(
    `CREATE FUNCTION test_reject_proposal_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='planning.proposal.accepted' THEN RAISE EXCEPTION 'controlled decision audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER test_reject_proposal_audit BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION test_reject_proposal_audit();`,
  );
  const response = await post(`proposals/${source.proposal}/accept`, body, key);
  expect(response.status).toBe(503);
  expect(await counts()).toMatchObject({
    drafts: 0,
    receipts: 0,
    capacity: 0,
    audits: 0,
  });
  expect(
    (await (await read(`proposals/${source.proposal}`)).json()).data,
  ).toMatchObject({ state: "proposed", version: 1, acceptedCampaignId: null });
  await engine.exec(
    "DROP TRIGGER test_reject_proposal_audit ON identity_audit_events",
  );
  expect(
    (await post(`proposals/${source.proposal}/accept`, body, key)).status,
  ).toBe(200);
  expect(await counts()).toMatchObject({
    drafts: 1,
    receipts: 1,
    capacity: 1,
    audits: 2,
  });
});

it("stores the original campaign creation and proposal versions separately in the permanent HTTP receipt", async () => {
  const source = await completed();
  const key = randomUUID();
  const response = await post(
    `proposals/${source.proposal}/accept`,
    { expectedVersion: 1 },
    key,
  );
  expect(response.status).toBe(200);
  const result = (await response.json()).data;
  const rows = await engine.query(
    "SELECT operation,result,expires_at='infinity'::timestamptz AS permanent FROM planning_idempotency WHERE key=$1",
    [key],
  );
  expect(rows.rows).toEqual([
    {
      operation: "campaign.create",
      permanent: true,
      result: {
        id: result.campaignId,
        version: 1,
        proposalId: source.proposal,
        state: "accepted",
        proposalVersion: 2,
      },
    },
  ]);
});

it.each([
  [
    "operation",
    "UPDATE planning_requests SET provider_operation_id=chr(9); UPDATE planning_request_attempts SET remote_operation_id=chr(9)",
  ],
  [
    "reservation",
    "UPDATE planning_request_attempts SET billing_reservation_id=chr(10); UPDATE planning_billing_settlement_outbox SET reservation_id=chr(10)",
  ],
  [
    "delivery",
    "UPDATE planning_request_attempts SET delivery_reference=chr(160); UPDATE planning_billing_settlement_outbox SET delivery_reference=chr(160)",
  ],
  [
    "only ASCII spaces",
    "UPDATE planning_request_attempts SET delivery_reference='  '; UPDATE planning_billing_settlement_outbox SET delivery_reference='  '",
  ],
  [
    "changed request hash",
    "UPDATE planning_requests SET input_hash=repeat('b',64)",
  ],
  [
    "changed user text",
    "UPDATE planning_messages SET text='Unrelated brief' WHERE role='user'",
  ],
  [
    "mismatched user intent",
    "UPDATE planning_messages SET intent='general' WHERE role='user'; UPDATE planning_requests SET input=jsonb_set(input, '{intent}', '\"general\"'::jsonb)",
  ],
  [
    "earlier different request prompt",
    "UPDATE planning_messages SET sequence=sequence+5; INSERT INTO planning_messages(workspace_id,thread_id,sequence,role,text,intent,request_id,created_by) SELECT workspace_id,thread_id,1,'user','Different earlier worker prompt','general',request_id,created_by FROM planning_messages WHERE role='user'",
  ],
])(
  "declines incomplete proposal proof for %s before pointer or decision",
  async (label, sql) => {
    const source = await completed();
    const s = { ...source, path: `proposals/${source.proposal}` };
    expect((await read(s.path)).status).toBe(200);
    const before = await counts();
    await engine.exec(sql);
    const page = await (await read("threads/" + thread + "/messages")).json();
    const pointer = page.data.items.find(
      (m: { id: string }) => m.id === s.message,
    )?.proposalId;
    const detail = (await read(s.path)).status;
    const accepted = (await post(s.path + "/accept", { expectedVersion: 1 }))
      .status;
    const after = await counts();
    expect({ label, pointer, detail, accepted, after }).toEqual({
      label,
      pointer: undefined,
      detail: 404,
      accepted: 404,
      after: before,
    });
  },
);

async function ownedProposal() {
  const result = await completed();
  const path = `proposals/${result.proposal}`;
  expect((await read(path)).status).toBe(200);
  return { ...result, path };
}
it.each([
  [
    "changed attempt-only Brand context",
    "UPDATE planning_request_attempts SET brand_snapshot='{}'::jsonb,brand_snapshot_hash=repeat('a',64),brand_knowledge_revision=0",
  ],
  [
    "assistant before its prompt",
    "UPDATE planning_messages SET sequence=3 WHERE role='user'",
  ],
  [
    "second same-request assistant",
    "INSERT INTO planning_messages(workspace_id,thread_id,sequence,role,text,intent,request_id,created_by) SELECT workspace_id,thread_id,3,'assistant','Conflicting assistant output','general',request_id,created_by FROM planning_messages WHERE role='assistant'",
  ],
])("refuses inconsistent completion with %s", async (label, sql) => {
  const s = await ownedProposal();
  await engine.exec(sql);
  const history = await (await read("threads/" + thread + "/messages")).json();
  const pointer = history.data.items.find(
    (m: { id: string }) => m.id === s.message,
  )?.proposalId;
  const detail = (await read(s.path)).status;
  const decision = (await post(s.path + "/reject", { expectedVersion: 1 }))
    .status;
  const after = await counts();
  expect({ label, pointer, detail, decision, after }).toEqual({
    label,
    pointer: undefined,
    detail: 404,
    decision: 404,
    after: { drafts: 0, audits: 0, capacity: 0, receipts: 0 },
  });
});
it("preserves the pre-Brand legacy text and intent digest", async () => {
  const s = await ownedProposal();

  const digest = createHash("sha256")
    .update(JSON.stringify({ text: "Campaign request", intent: "campaign" }))
    .digest("hex");
  await engine.query("UPDATE planning_requests SET input_hash=$1 WHERE id=$2", [
    digest,
    s.request,
  ]);
  expect((await read(s.path)).status).toBe(200);
  const res = await post(s.path + "/accept", { expectedVersion: 1 });
  expect(res.status).toBe(200);
  expect(await counts()).toMatchObject({
    drafts: 1,
    receipts: 1,
    audits: 2,
    capacity: 1,
  });
});
it("exact request digest originates in current HTTP send", async () => {
  const sent = await post("threads/" + thread + "/messages", {
    text: "Campaign request",
    intent: "campaign",
  });
  expect(sent.status, await sent.clone().text()).toBe(202);

  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        text: "Campaign request",
        intent: "campaign",
        brandReference: null,
      }),
    )
    .digest("hex");
  const { rows } = await engine.query(
    "SELECT input_hash,input FROM planning_requests",
  );
  expect(rows).toEqual([
    {
      input_hash: digest,
      input: { intent: "campaign", messageId: expect.any(String) },
    },
  ]);
});

it("canonical mixed-case UUID and field order, manual collision before and after, altered input", async () => {
  const s = await ownedProposal();
  const manualKey = randomUUID();
  const manual = await post("campaigns", {}, manualKey);
  expect(manual.status, await manual.clone().text()).toBeLessThan(300);
  const key = randomUUID();
  const path = s.path + "/accept";
  const command = {
    expectedVersion: 1,
    reviewedDraft: { objectiveText: "Reviewed", angleIds: [] },
  };
  expect((await post(path, command, manualKey)).status).toBe(409);
  const first = await post(path, command, key);
  expect(first.status).toBe(200);
  const receipt = (await first.json()).data;
  const before = await counts();
  const replay = await post(
    "proposals/" + s.proposal.toUpperCase() + "/accept",
    {
      reviewedDraft: { angleIds: [], objectiveText: "Reviewed" },
      expectedVersion: 1,
    },
    key.toUpperCase() as ReturnType<typeof randomUUID>,
  );
  expect((await replay.json()).data).toEqual(receipt);
  expect((await post("campaigns", {}, key)).status).toBe(409);
  expect(
    (
      await post(
        path,
        { ...command, reviewedDraft: { objectiveText: "Modified" } },
        key,
      )
    ).status,
  ).toBe(409);
  expect(await counts()).toEqual(before);
});
it("narrow complete pages, older and after cursor, other workspace member", async () => {
  const s = await ownedProposal();
  const messages = "threads/" + thread + "/messages";
  await engine.query(
    "INSERT INTO planning_messages(workspace_id,thread_id,sequence,role,text,intent,created_by) SELECT $1,$2,seq,'assistant','Repeated','general',$3 FROM generate_series(3,55) seq",
    [workspace, thread, actor],
  );
  async function eligible(suffix: string) {
    const result = await routes.GET(
      new Request(path(messages) + suffix.slice(messages.length)),
    );
    expect(result.status).toBe(200);
    const page = (await result.json()).data;
    expect(page.items.length).toBeLessThanOrEqual(50);
    return page.items
      .filter((row: { proposalId?: string }) => row.proposalId)
      .map((row: { id: string; proposalId: string }) => [
        row.id,
        row.proposalId,
      ]);
  }
  expect(await eligible(messages)).toEqual([]);
  const older = messages + "&beforeSequence=6";
  expect(await eligible(older)).toEqual([[s.message, s.proposal]]);
  expect(await eligible(messages + "&afterSequence=1")).toEqual([
    [s.message, s.proposal],
  ]);
  fixture.subject = "proposal-owner";
  expect(await eligible(older)).toEqual([]);
  expect((await read(s.path)).status).toBe(404);
  expect((await post(s.path + "/accept", { expectedVersion: 1 })).status).toBe(
    404,
  );
  expect(await counts()).toMatchObject({ receipts: 0, drafts: 0, capacity: 0 });
});
it("distinct proposals cannot consume an accepted command key and reject can use its own operation", async () => {
  const one = await ownedProposal(),
    two = await ownedProposal();
  const key = randomUUID(),
    b = { expectedVersion: 1 };
  expect((await post(one.path + "/accept", b, key)).status).toBe(200);
  expect((await post(two.path + "/accept", b, key)).status).toBe(409);
  expect((await post(two.path + "/reject", b, key)).status).toBe(200);
  expect(await counts()).toMatchObject({ receipts: 2, drafts: 1, capacity: 1 });
});

it("withholds a proposal when both Brand copies contradict the original request", async () => {
  const p = await ownedProposal();
  const revision = 4;
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        text: "Campaign request",
        intent: "campaign",
        brandReference: {
          kind: "current",
          expectedKnowledgeRevision: revision,
        },
      }),
    )
    .digest("hex");
  const contentHash = "a".repeat(64);
  const snapshot = {
    schemaVersion: 2,
    workspaceId: workspace,
    knowledgeRevision: revision,
    contentHash,
  };
  const before = await counts();
  for (const broken of [
    { ...snapshot, workspaceId: randomUUID() },
    { ...snapshot, knowledgeRevision: revision + 1 },
    { ...snapshot, contentHash: "b".repeat(64) },
    {
      ...snapshot,
      promotion: { text: "Changed in both copies", lastDay: null },
    },
  ]) {
    const args = [JSON.stringify(broken), contentHash, revision];
    await engine.query(
      "UPDATE planning_requests SET brand_snapshot=$1::jsonb,brand_snapshot_hash=$2,brand_knowledge_revision=$3,input_hash=$4",
      [...args, digest],
    );
    await engine.query(
      "UPDATE planning_request_attempts SET brand_snapshot=$1::jsonb,brand_snapshot_hash=$2,brand_knowledge_revision=$3",
      args,
    );
    expect.soft((await read(p.path)).status).toBe(404);
    const page = await (await read("threads/" + thread + "/messages")).json();
    expect.soft(page.data.items[1]).not.toHaveProperty("proposalId");
  }
  expect((await post(p.path + "/accept", { expectedVersion: 1 })).status).toBe(
    404,
  );
  expect(await counts()).toEqual(before);
});
