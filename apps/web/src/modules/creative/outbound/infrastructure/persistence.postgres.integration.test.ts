import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import * as sharedSchema from "@/lib/db/schema";
import { userId } from "@/modules/identity/domain/ids";
import type { Brief, Context, Prospect } from "../domain/model";
import { contextSchema } from "../domain/schemas";
import { outboundPersistence } from "./persistence";
import * as outboundSchema from "./schema";

const connectionString = process.env.OUTBOUND_TEST_DATABASE_URL;
const suite = describe.skipIf(!connectionString);
const brief: Brief = {
  sender: "Sam, founder",
  offer: "A deployment review tool",
  audience: "Engineering leads",
  cta: "May I share a short overview?",
  tone: "Professional",
  language: "en",
  facts: [],
};
const prospect: Prospect = {
  name: "Jordan",
  role: "Engineering lead",
  company: "Example Engineering",
  facts: [],
};
suite("outbound candidate on isolated native PostgreSQL (required stage gate)", () => {
  const namespace = `outbound_test_${randomUUID().replaceAll("-", "")}`;
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const workspaceOne = randomUUID();
  const workspaceTwo = randomUUID();
  const actor = {
    userId: userId(ownerId),
    clerkUserId: "outbound_owner_fixture",
    sessionId: "outbound_session_fixture",
  } as Actor;
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let secondClient: ReturnType<typeof postgres>;
  let app: AppDb;
  let secondApp: AppDb;
  const migrations = new URL("../../../../../drizzle/", import.meta.url);
  beforeAll(async () => {
    if (!connectionString)
      throw new Error("OUTBOUND_TEST_DATABASE_URL is required");
    const url = new URL(connectionString);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      !/^\/outbound_test[a-z0-9_]*$/i.test(url.pathname)
    )
      throw new Error(
        "Refusing database: use an explicit localhost outbound_test* database only.",
      );
    admin = postgres(connectionString, {
      max: 1,
      prepare: false,
      connect_timeout: 5,
    });
    await admin.unsafe(`create schema "${namespace}"`);
    const options = {
      max: 2,
      prepare: false,
      connect_timeout: 5,
      connection: {
        search_path: `${namespace},public`,
        statement_timeout: 10_000,
        lock_timeout: 5_000,
      },
    } as const;
    client = postgres(connectionString, options);
    secondClient = postgres(connectionString, options);
    const journal = JSON.parse(
      await readFile(new URL("meta/_journal.json", migrations), "utf8"),
    ) as { entries: { tag: string }[] };
    const names = journal.entries
      .filter((entry) => entry.tag !== "0023_linkedin_outbound")
      .map((entry) => `${entry.tag}.sql`);
    expect(names).toContain("0013_brand_demo_refresh_admission.sql");
    for (const name of names)
      await migrate(await readFile(new URL(name, migrations), "utf8"));
    await client.begin(async (fixtureTx) => {
      await fixtureTx`insert into users (id,clerk_user_id,email) values (${ownerId},'outbound_owner_fixture','owner@outbound.invalid'), (${memberId},'outbound_member_fixture','member@outbound.invalid')`;
      await fixtureTx`insert into identity_workspaces (id,name,owner_user_id) values (${workspaceOne},'Outbound one',${ownerId}), (${workspaceTwo},'Outbound two',${memberId})`;
      await fixtureTx`insert into identity_memberships (workspace_id,user_id) values (${workspaceOne},${ownerId}), (${workspaceOne},${memberId}), (${workspaceTwo},${memberId})`;
    });
    await migrate(
      await readFile(new URL("0023_linkedin_outbound.sql", migrations), "utf8"),
    );
    const schema = { ...sharedSchema, ...outboundSchema };
    app = drizzle(client, { schema }) as AppDb;
    secondApp = drizzle(secondClient, { schema }) as AppDb;
  }, 60_000);
  async function migrate(source: string) {
    await client.begin(async (tx) => {
      for (const statement of source
        .replaceAll(
          "CREATE EXTENSION IF NOT EXISTS pgcrypto;",
          "CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;",
        )
        .replaceAll('"public".', `"${namespace}".`)
        .replaceAll("public.", `"${namespace}".`)
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await tx.unsafe(statement);
    });
  }
  afterAll(async () => {
    if (secondClient) await secondClient.end({ timeout: 3 });
    if (client) await client.end({ timeout: 3 });
    if (admin) {
      await admin.unsafe(`drop schema if exists "${namespace}" cascade`);
      await admin.end({ timeout: 3 });
    }
  });
  const transact = <T>(
    run: (repository: ReturnType<typeof outboundPersistence>) => Promise<T>,
    db = app,
  ) =>
    withWorkspaceMutationInDb(db, actor, workspaceOne, "member", (tx, scope) =>
      run(outboundPersistence(tx, scope)),
    );
  async function graph() {
    const savedBrief = await transact((repo) =>
      repo.createBrief(randomUUID(), brief),
    );
    const savedProspect = await transact((repo) =>
      repo.createProspect(randomUUID(), prospect),
    );
    const contextId = randomUUID();
    const draftId = randomUUID();
    const snapshot: Context = contextSchema.parse({
      id: contextId,
      workspaceId: workspaceOne,
      prospectId: savedProspect.id,
      briefRevisionId: savedBrief.revisionId,
      prospectRevisionId: savedProspect.revisionId,
      briefSnapshot: brief,
      prospectSnapshot: prospect,
      requiredFactIds: [],
      fieldBindings: {},
      reviewVersion: 1,
      reviewerVersion: "test-only-unreviewed",
      status: "pending",
      confirmedReviewVersion: null,
      facts: [],
      conflicts: [],
    });
    await client`insert into outbound_contexts (id,workspace_id,actor_id,prospect_id,prospect_revision_id,brief_revision_id,snapshot,digest) values (${contextId},${workspaceOne},${ownerId},${savedProspect.id},${savedProspect.revisionId},${savedBrief.revisionId},${JSON.stringify(snapshot)},'test-only-context-digest')`;
    await client`insert into outbound_draft_sets (id,workspace_id,actor_id,prospect_id,context_id,mode) values (${draftId},${workspaceOne},${ownerId},${savedProspect.id},${contextId},'existing_connection')`;
    return {
      brief: savedBrief,
      prospect: savedProspect,
      contextId,
      draftId,
      snapshot,
    };
  }
  it("preserves a populated integrated base and serializes duplicate creates under the real workspace lock", async () => {
    expect(
      await client`select id from identity_workspaces where id=${workspaceOne}`,
    ).toHaveLength(1);
    const key = randomUUID();
    const [first, second] = await Promise.all([
      transact((repo) => repo.createBrief(key, brief)),
      transact((repo) => repo.createBrief(key, brief), secondApp),
    ]);
    expect(first.id).toBe(second.id);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect(
      await client`select id from outbound_brief_revisions where brief_id=${first.id}`,
    ).toHaveLength(1);
    await expect(
      transact((repo) =>
        repo.createBrief(key, { ...brief, offer: "Different request body" }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("rejects stale optimistic revisions, rolls back failed writes, and scopes reads to current membership", async () => {
    const saved = await transact((repo) =>
      repo.createBrief(randomUUID(), brief),
    );
    const outcomes = await Promise.allSettled([
      transact((repo) =>
        repo.reviseBrief(saved.id, 1, { ...brief, cta: "One" }),
      ),
      transact(
        (repo) => repo.reviseBrief(saved.id, 1, { ...brief, cta: "Two" }),
        secondApp,
      ),
    ]);
    expect(
      outcomes.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      outcomes.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect((await transact((repo) => repo.readBrief(saved.id))).version).toBe(
      2,
    );
    const key = randomUUID();
    await expect(
      transact(async (repo) => {
        await repo.createBrief(key, brief);
        throw new Error("Injected rollback");
      }),
    ).rejects.toThrow("Injected rollback");
    expect(
      await client`select id from outbound_receipts where request_key=${key}`,
    ).toHaveLength(0);
    expect(
      (await transact((repo) => repo.createBrief(key, brief))).replayed,
    ).toBe(false);
    await expect(
      withWorkspaceMutationInDb(
        app,
        actor,
        workspaceTwo,
        "member",
        (tx, scope) => outboundPersistence(tx, scope).readBrief(saved.id),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await client.begin(async (fixtureTx) => {
      await fixtureTx`update identity_workspaces set owner_user_id=${memberId} where id=${workspaceOne}`;
      await fixtureTx`delete from identity_memberships where workspace_id=${workspaceOne} and user_id=${ownerId}`;
    });
    await expect(
      transact((repo) => repo.readBrief(saved.id)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await client`insert into identity_memberships (workspace_id,user_id) values (${workspaceOne},${ownerId})`;
  });
  it("rejects same-workspace cross-prospect contexts/drafts and cross-workspace parents at direct FK boundaries", async () => {
    const first = await graph();
    const second = await graph();
    await expect(
      client`insert into outbound_contexts (workspace_id,actor_id,prospect_id,prospect_revision_id,brief_revision_id,snapshot,digest) values (${workspaceOne},${ownerId},${second.prospect.id},${first.prospect.revisionId},${first.brief.revisionId},${JSON.stringify(first.snapshot)},'mismatch')`,
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      client`insert into outbound_draft_sets (workspace_id,actor_id,prospect_id,context_id,mode) values (${workspaceOne},${ownerId},${second.prospect.id},${first.contextId},'existing_connection')`,
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      client`insert into outbound_draft_sets (workspace_id,actor_id,prospect_id,context_id,mode) values (${workspaceTwo},${memberId},${first.prospect.id},${first.contextId},'existing_connection')`,
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      client`insert into outbound_prospect_revisions (workspace_id,actor_id,prospect_id,snapshot) values (${workspaceTwo},${memberId},${first.prospect.id},${JSON.stringify(prospect)})`,
    ).rejects.toMatchObject({ code: "23503" });
  });
  it("prevents draft mode/prospect mutation and context adoption without epoch advancement", async () => {
    const first = await graph();
    const second = await graph();
    await expect(
      client`update outbound_draft_sets set mode='connection_request' where id=${first.draftId}`,
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      client`update outbound_draft_sets set prospect_id=${second.prospect.id},context_id=${second.contextId},context_epoch=2 where id=${first.draftId}`,
    ).rejects.toMatchObject({ code: "23514" });
    const nextContext = randomUUID();
    const snapshot = { ...first.snapshot, id: nextContext };
    await client`insert into outbound_contexts (id,workspace_id,actor_id,prospect_id,prospect_revision_id,brief_revision_id,snapshot,digest) values (${nextContext},${workspaceOne},${ownerId},${first.prospect.id},${first.prospect.revisionId},${first.brief.revisionId},${JSON.stringify(snapshot)},'next')`;
    await expect(
      client`update outbound_draft_sets set context_id=${nextContext} where id=${first.draftId}`,
    ).rejects.toMatchObject({ code: "23514" });
    await client`update outbound_draft_sets set context_id=${nextContext},context_epoch=2 where id=${first.draftId}`;
    await expect(
      client`update outbound_draft_sets set context_epoch=1 where id=${first.draftId}`,
    ).rejects.toMatchObject({ code: "23514" });
  });
  it("rejects selections from another draft/slot and wrong-mode candidates; preserves exact normalized text", async () => {
    const first = await graph();
    const second = await graph();
    const candidateId = randomUUID();
    const revisionId = randomUUID();
    const text = `  Hello 😀\nJordan  ${"x".repeat(810)}`;
    await client`insert into outbound_candidates (id,workspace_id,actor_id,draft_id,slot) values (${candidateId},${workspaceOne},${ownerId},${first.draftId},'initial')`;
    await client`insert into outbound_message_revisions (id,workspace_id,actor_id,draft_id,candidate_id,slot,text,code_point_count,provenance) values (${revisionId},${workspaceOne},${ownerId},${first.draftId},${candidateId},'initial',${text},${[...text].length},'edited')`;
    expect(
      (
        await client`select text from outbound_message_revisions where id=${revisionId}`
      )[0].text,
    ).toBe(text);
    await expect(
      client`insert into outbound_selections (workspace_id,actor_id,draft_id,slot,revision_id) values (${workspaceOne},${ownerId},${second.draftId},'initial',${revisionId})`,
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      client`insert into outbound_selections (workspace_id,actor_id,draft_id,slot,revision_id) values (${workspaceOne},${ownerId},${first.draftId},'follow_up_1',${revisionId})`,
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      client`insert into outbound_candidates (workspace_id,actor_id,draft_id,slot) values (${workspaceOne},${ownerId},${first.draftId},'note')`,
    ).rejects.toMatchObject({ code: "23514" });
    await client`insert into outbound_selections (workspace_id,actor_id,draft_id,slot,revision_id) values (${workspaceOne},${ownerId},${first.draftId},'initial',${revisionId})`;
  });
  it("purges private staging/validation/history but retains content-free fenced job obligations after prospect deletion", async () => {
    const current = await graph();
    const jobId = randomUUID();
    const requestId = randomUUID();
    const obligationId = randomUUID();
    const validationId = randomUUID();
    const candidateId = randomUUID();
    const revisionId = randomUUID();
    await client`insert into outbound_candidates (id,workspace_id,actor_id,draft_id,slot) values (${candidateId},${workspaceOne},${ownerId},${current.draftId},'initial')`;
    await client`insert into outbound_message_revisions (id,workspace_id,actor_id,draft_id,candidate_id,slot,text,code_point_count,provenance) values (${revisionId},${workspaceOne},${ownerId},${current.draftId},${candidateId},'initial','private saved draft',19,'edited')`;
    await client`insert into outbound_selections (workspace_id,actor_id,draft_id,slot,revision_id) values (${workspaceOne},${ownerId},${current.draftId},'initial',${revisionId})`;
    await client`insert into outbound_jobs (id,workspace_id,actor_id,prospect_id,draft_id,request_id,kind,state,deadline) values (${jobId},${workspaceOne},${ownerId},${current.prospect.id},${current.draftId},${requestId},'generation','settling',now()+interval '120 seconds')`;
    await client`insert into outbound_staging (workspace_id,actor_id,prospect_id,draft_id,job_id,context_id,payload) values (${workspaceOne},${ownerId},${current.prospect.id},${current.draftId},${jobId},${current.contextId},${JSON.stringify({ privateText: "outbound sensitive staging fixture" })})`;
    await client`insert into outbound_validations (id,workspace_id,actor_id,prospect_id,draft_id,slot,revision_id,context_id,identity_digest,identity,status) values (${validationId},${workspaceOne},${ownerId},${current.prospect.id},${current.draftId},'initial',${revisionId},${current.contextId},${randomUUID()},${JSON.stringify({ workspaceId: workspaceOne, draftId: current.draftId, slot: "initial", textRevisionId: revisionId, contextId: current.contextId, contextReviewVersion: 1, precedingRevisionIds: [], validatorVersion: "test-only-unreviewed" })},'pending')`;
    await client`insert into outbound_billing_obligations (id,workspace_id,actor_id,request_id,job_id,reservation_id,quote_id,quoted_amount,policy_version,action,state,disposition) values (${obligationId},${workspaceOne},${ownerId},${requestId},${jobId},${randomUUID()},${randomUUID()},10,'test-only','settle','unknown','pending')`;
    await client`insert into outbound_billing_commands (workspace_id,actor_id,obligation_id,action,action_key,state) values (${workspaceOne},${ownerId},${obligationId},'settle',${`outbound:${requestId}:settle`},'unknown')`;
    await transact((repo) => repo.purgeProspect(current.prospect.id, 1));
    expect(
      await client`select id from outbound_staging where job_id=${jobId}`,
    ).toHaveLength(0);
    expect(
      await client`select id from outbound_candidates where id=${candidateId}`,
    ).toHaveLength(0);
    expect(
      await client`select id from outbound_message_revisions where id=${revisionId}`,
    ).toHaveLength(0);
    expect(
      await client`select id from outbound_selections where draft_id=${current.draftId}`,
    ).toHaveLength(0);

    expect(
      await client`select id from outbound_validations where id=${validationId}`,
    ).toHaveLength(0);
    expect(
      await client`select id from outbound_contexts where id=${current.contextId}`,
    ).toHaveLength(0);
    expect(
      await client`select id from outbound_draft_sets where id=${current.draftId}`,
    ).toHaveLength(0);
    expect(
      await client`select id from outbound_prospect_revisions where prospect_id=${current.prospect.id}`,
    ).toHaveLength(0);
    expect(
      (
        await client`select state,disposition,fence from outbound_jobs where id=${jobId}`
      )[0],
    ).toMatchObject({
      state: "settling",
      disposition: "discard_deleted",
      fence: 1,
    });
    expect(
      await client`select id from outbound_billing_obligations where id=${obligationId}`,
    ).toHaveLength(1);
    expect(
      await client`select id from outbound_billing_commands where obligation_id=${obligationId}`,
    ).toHaveLength(1);
    expect(
      (await transact((repo) => repo.readBrief(current.brief.id))).id,
    ).toBe(current.brief.id);
  });
});
