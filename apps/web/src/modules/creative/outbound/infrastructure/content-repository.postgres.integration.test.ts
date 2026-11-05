import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  type WorkspaceContext,
  withWorkspaceMutationInDb,
} from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as sharedSchema from "@/lib/db/schema";
import { userId } from "@/modules/identity/domain/ids";
import { createOutboundAdmission } from "../application/admission";
import type { BillingPort } from "../application/ports";
import { runOutboundJobs } from "../application/runner";
import type {
  Brief,
  Draft,
  Prospect,
  Slot,
  ValidationResult,
} from "../domain/model";
import {
  canonicalContextReviewIdentity,
  canonicalValidationIdentity,
  generationFingerprint,
  slotsForMode,
  validationIdentity,
} from "../domain/policies";
import { outboundJobRepository } from "./job-repository";
import { outboundPersistence } from "./persistence";
import * as outboundSchema from "./schema";
import { outboundWorkerPersistence } from "./worker-content-repository";

const connectionString = process.env.OUTBOUND_TEST_DATABASE_URL;
const suite = describe.skipIf(!connectionString);
suite("outbound content repository on isolated native PostgreSQL", () => {
  const namespace = `outbound_test_${randomUUID().replaceAll("-", "")}`;
  const ownerId = randomUUID();
  const workspaceId = randomUUID();
  const actor = {
    userId: userId(ownerId),
    clerkUserId: "outbound_content_fixture",
    sessionId: "outbound_content_session",
  } as Actor;
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let app: AppDb;
  const migrationDir = new URL("../../../../../drizzle/", import.meta.url);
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

  beforeAll(async () => {
    if (!connectionString)
      throw new Error("OUTBOUND_TEST_DATABASE_URL is required");
    const url = new URL(connectionString);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      !/^\/outbound_test[a-z0-9_]*$/i.test(url.pathname)
    )
      throw new Error("Refusing database outside localhost outbound_test*.");
    admin = postgres(connectionString, {
      max: 1,
      prepare: false,
      connect_timeout: 5,
    });
    await admin.unsafe(`create schema "${namespace}"`);
    client = postgres(connectionString, {
      max: 2,
      prepare: false,
      connect_timeout: 5,
      connection: {
        search_path: `${namespace},public`,
        statement_timeout: 10_000,
        lock_timeout: 5_000,
      },
    });
    const journal = JSON.parse(
      await readFile(new URL("meta/_journal.json", migrationDir), "utf8"),
    ) as { entries: { tag: string }[] };
    for (const { tag } of journal.entries.filter(
      (entry) => entry.tag !== "0022_linkedin_outbound",
    ))
      await migrate(
        await readFile(new URL(`${tag}.sql`, migrationDir), "utf8"),
      );
    await client.begin(async (tx) => {
      await tx`insert into users (id,clerk_user_id,email) values (${ownerId},'outbound_content_fixture','owner@outbound.invalid')`;
      await tx`insert into identity_workspaces (id,name,owner_user_id) values (${workspaceId},'Outbound content',${ownerId})`;
      await tx`insert into identity_memberships (workspace_id,user_id) values (${workspaceId},${ownerId})`;
    });
    await migrate(
      await readFile(
        new URL("0022_linkedin_outbound.sql", migrationDir),
        "utf8",
      ),
    );
    app = drizzle(client, {
      schema: { ...sharedSchema, ...outboundSchema },
    }) as AppDb;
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
    if (client) await client.end({ timeout: 3 });
    if (admin) {
      await admin.unsafe(`drop schema if exists "${namespace}" cascade`);
      await admin.end({ timeout: 3 });
    }
  });
  const transact = <T>(
    run: (repo: ReturnType<typeof outboundPersistence>) => Promise<T>,
  ) =>
    withWorkspaceMutationInDb(app, actor, workspaceId, "member", (tx, scope) =>
      run(outboundPersistence(tx, scope)),
    );

  it("persists reviewed contexts, paginated content, acceptance invalidation, history, and deletion", async () => {
    const savedBrief = await transact((repo) =>
      repo.createBrief(randomUUID(), brief),
    );
    const savedProspect = await transact((repo) =>
      repo.createProspect(randomUUID(), prospect),
    );
    await transact((repo) => repo.createBrief(randomUUID(), brief));
    await transact((repo) => repo.createProspect(randomUUID(), prospect));
    const briefPage = await transact((repo) => repo.listBriefs({ limit: 1 }));
    const prospectPage = await transact((repo) =>
      repo.listProspects({ limit: 1 }),
    );
    expect(briefPage.nextCursor).toEqual(expect.any(String));
    expect(prospectPage.nextCursor).toEqual(expect.any(String));
    if (!briefPage.nextCursor || !prospectPage.nextCursor)
      throw new Error("Expected pagination cursors for seeded content.");
    const briefCursor = briefPage.nextCursor;
    const prospectCursor = prospectPage.nextCursor;
    expect(briefPage.items[0].snapshot).toEqual(brief);
    expect(prospectPage.items[0].snapshot).toEqual(prospect);
    const [nextBriefPage, nextProspectPage] = await Promise.all([
      transact((repo) => repo.listBriefs({ cursor: briefCursor, limit: 1 })),
      transact((repo) =>
        repo.listProspects({ cursor: prospectCursor, limit: 1 }),
      ),
    ]);
    expect(nextBriefPage.items[0].id).not.toBe(briefPage.items[0].id);
    expect(nextProspectPage.items[0].id).not.toBe(prospectPage.items[0].id);

    const contextRequestKey = randomUUID();
    const context = await transact((repo) =>
      repo.createContext({
        requestKey: contextRequestKey,
        briefRevisionId: savedBrief.revisionId,
        prospectRevisionId: savedProspect.revisionId,
        reviewerVersion: "reviewer-fixture-v1",
      }),
    );
    const contextReplay = await transact((repo) =>
      repo.createContext({
        requestKey: contextRequestKey,
        briefRevisionId: savedBrief.revisionId,
        prospectRevisionId: savedProspect.revisionId,
        reviewerVersion: "reviewer-fixture-v1",
      }),
    );
    expect(contextReplay.id).toBe(context.id);
    expect(contextReplay.replayed).toBe(true);
    expect(context.status).toBe("pending");
    expect(context.confirmedReviewVersion).toBeNull();

    const conflictingBrief = await transact((repo) =>
      repo.createBrief(randomUUID(), {
        ...brief,
        facts: [
          {
            id: randomUUID(),
            subject: "Jordan",
            attribute: "team_size",
            text: "Jordan leads a team of 8.",
            classification: "confirmed",
          },
        ],
      }),
    );
    const conflictingProspect = await transact((repo) =>
      repo.createProspect(randomUUID(), {
        ...prospect,
        facts: [
          {
            id: randomUUID(),
            subject: "Jordan",
            attribute: "team_size",
            text: "Jordan leads a team of 12.",
            classification: "confirmed",
          },
        ],
      }),
    );
    const blockedContext = await transact((repo) =>
      repo.createContext({
        requestKey: randomUUID(),
        briefRevisionId: conflictingBrief.revisionId,
        prospectRevisionId: conflictingProspect.revisionId,
        reviewerVersion: "reviewer-fixture-v1",
      }),
    );
    expect(blockedContext.status).toBe("blocked");
    expect(blockedContext.conflicts).toHaveLength(1);
    const resolutionRequestKey = randomUUID();
    const resolution = {
      conflictId: blockedContext.conflicts[0].id,
      choice: "select" as const,
      selectedFactId: blockedContext.conflicts[0].factIds[0],
    };
    const resolvedContext = await transact((repo) =>
      repo.resolveContext(
        blockedContext.id,
        blockedContext.reviewVersion,
        [resolution],
        resolutionRequestKey,
      ),
    );
    expect(resolvedContext.id).not.toBe(blockedContext.id);
    expect(resolvedContext.parentContextId).toBe(blockedContext.id);
    expect(resolvedContext.conflicts).toHaveLength(0);
    expect(resolvedContext.status).toBe("pending");
    const resolvedReplay = await transact((repo) =>
      repo.resolveContext(
        blockedContext.id,
        blockedContext.reviewVersion,
        [resolution],
        resolutionRequestKey,
      ),
    );
    expect(resolvedReplay.id).toBe(resolvedContext.id);
    expect(resolvedReplay.replayed).toBe(true);

    const reviewId = randomUUID();
    const jobId = randomUUID();
    const leaseToken = randomUUID();
    const [contextRow] = await client`
      select digest from outbound_contexts
      where workspace_id=${workspaceId} and id=${context.id}
    `;
    const contentDigest = contextRow.digest;
    const reviewIdentity = {
      contextId: context.id,
      digest: contentDigest,
      reviewerVersion: context.reviewerVersion,
    };
    const identityDigest = createHash("sha256")
      .update(
        JSON.stringify([
          workspaceId,
          context.id,
          contentDigest,
          context.reviewVersion,
          context.reviewerVersion,
        ]),
      )
      .digest("hex");
    await client.begin(async (tx) => {
      await tx`insert into outbound_validations (id,workspace_id,actor_id,prospect_id,context_id,identity_digest,identity,status) values (${reviewId},${workspaceId},${ownerId},${context.prospectId},${context.id},${identityDigest},${JSON.stringify(reviewIdentity)}::jsonb,'pending')`;
      await tx`insert into outbound_jobs (id,workspace_id,actor_id,prospect_id,request_id,kind,state,fence,lease_token,lease_until,deadline) values (${jobId},${workspaceId},${ownerId},${context.prospectId},${reviewId},'context_review','running',1,${leaseToken},now()+interval '1 minute',now()+interval '2 minutes')`;
    });
    const semanticBlockedContext = await app.transaction(async (tx) =>
      outboundWorkerPersistence(tx, {
        workspaceId,
        jobId,
        fence: 1,
        leaseToken,
      }).completeContextReview({
        conflicts: [],
        findings: [
          {
            id: "review:missing-detail",
            code: "MISSING_DETAIL",
            severity: "blocking",
            message: "Add a verified detail before continuing.",
          },
        ],
        mappings: [],
      }),
    );
    expect(semanticBlockedContext.status).toBe("blocked");
    expect(semanticBlockedContext.reviewFindings).toMatchObject([
      { code: "MISSING_DETAIL", severity: "blocking" },
    ]);
    await expect(
      transact((repo) => repo.confirmContext(context.id, 1)),
    ).rejects.toThrow();

    const newReview = await transact((repo) => repo.readContext(context.id));
    const [reviewRow] =
      await client`select digest from outbound_contexts where id=${context.id}`;
    const newReviewDigest = reviewRow.digest as string;
    const secondReviewId = randomUUID();
    const secondJobId = randomUUID();
    const secondLeaseToken = randomUUID();
    const secondIdentity = {
      contextId: context.id,
      digest: newReviewDigest,
      reviewerVersion: "reviewer-fixture-v2",
    };
    const secondIdentityDigest = createHash("sha256")
      .update(
        canonicalContextReviewIdentity(
          newReview,
          newReviewDigest,
          "reviewer-fixture-v2",
        ),
      )
      .digest("hex");
    await client.begin(async (tx) => {
      await tx`insert into outbound_validations (id,workspace_id,actor_id,prospect_id,context_id,identity_digest,identity,status) values (${secondReviewId},${workspaceId},${ownerId},${context.prospectId},${context.id},${secondIdentityDigest},${JSON.stringify(secondIdentity)}::jsonb,'pending')`;
      await tx`insert into outbound_jobs (id,workspace_id,actor_id,prospect_id,request_id,kind,state,fence,lease_token,lease_until,deadline) values (${secondJobId},${workspaceId},${ownerId},${context.prospectId},${secondReviewId},'context_review','running',1,${secondLeaseToken},now()+interval '1 minute',now()+interval '2 minutes')`;
    });
    const clearContext = await app.transaction(async (tx) =>
      outboundWorkerPersistence(
        tx,
        {
          workspaceId,
          jobId: secondJobId,
          fence: 1,
          leaseToken: secondLeaseToken,
        },
        {
          generatorVersion: "generator-fixture-v1",
          validatorVersion: "reviewer-fixture-v2",
        },
      ).completeContextReview({ conflicts: [], findings: [], mappings: [] }),
    );
    expect(clearContext.status).toBe("clear");
    expect(clearContext.reviewFindings).toEqual([]);
    const confirmed = await transact((repo) =>
      repo.confirmContext(context.id, 1),
    );
    expect(confirmed.confirmedReviewVersion).toBe(1);
    const draftRequestKey = randomUUID();
    const draft = await transact((repo) =>
      repo.createDraft(draftRequestKey, confirmed.id, "existing_connection"),
    );
    const draftReplay = await transact((repo) =>
      repo.createDraft(draftRequestKey, confirmed.id, "existing_connection"),
    );
    expect(draftReplay.id).toBe(draft.id);
    expect(draftReplay.replayed).toBe(true);
    expect(draft.selected).toEqual({});

    const first = await transact((repo) =>
      repo.saveTextRevision(draft.id, "initial", "Hello Jordan", 1),
    );
    const afterInitial = await transact((repo) =>
      repo.saveTextRevision(draft.id, "follow_up_1", "A useful next step", 2),
    );
    const currentDraft = afterInitial.draft;
    const currentContext = await transact((repo) =>
      repo.readContext(currentDraft.contextId),
    );
    const identity = validationIdentity(
      currentDraft,
      currentContext,
      "initial",
      "validator-fixture-v1",
    );
    const validationId = randomUUID();
    const validation: ValidationResult = {
      id: validationId,
      identity,
      status: "pass",
      findings: [],
      mappings: [],
    };
    const validationDigest = createHash("sha256")
      .update(canonicalValidationIdentity(identity))
      .digest("hex");
    await client`
      insert into outbound_validations
        (id,workspace_id,actor_id,prospect_id,draft_id,context_id,slot,revision_id,identity_digest,identity,status,result)
      values
        (${validationId},${workspaceId},${ownerId},${currentDraft.prospectId},${currentDraft.id},${currentDraft.contextId},'initial',${first.revision.id},${validationDigest},${JSON.stringify(identity)}::jsonb,'pass',${JSON.stringify(validation)}::jsonb)`;
    const accepted = await transact((repo) =>
      repo.acceptTextRevision({
        draftId: currentDraft.id,
        slot: "initial",
        validation,
        acknowledgedWarningIds: [],
        activeValidatorVersion: "validator-fixture-v1",
        expectedVersion: 3,
      }),
    );
    expect(accepted.acceptances.initial?.validationId).toBe(validationId);

    const edited = await transact((repo) =>
      repo.saveTextRevision(
        currentDraft.id,
        "initial",
        "Hello Jordan, with a revised opening.",
        4,
        first.revision.candidateId,
      ),
    );
    expect(edited.revision.candidateId).toBe(first.revision.candidateId);
    expect(edited.draft.acceptances.initial).toBeUndefined();
    const selectedOld = await transact((repo) =>
      repo.selectTextRevision(currentDraft.id, first.revision.id, 5, "initial"),
    );
    expect(selectedOld.acceptances.initial).toBeUndefined();
    const history = await transact((repo) =>
      repo.listHistory(currentDraft.id, { limit: 50 }),
    );
    expect(
      history.items.some(
        (item) =>
          item.kind === "acceptance" &&
          item.value.id === accepted.acceptances.initial?.id &&
          item.value.active === false,
      ),
    ).toBe(true);
    expect(
      history.items.filter((item) => item.kind === "text_revision"),
    ).toHaveLength(3);

    await transact((repo) => repo.purgeDraft(currentDraft.id, 6));
    await expect(
      transact((repo) => repo.readDraft(currentDraft.id)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("blocks late generation conflicts and preserves an uncharged reservation", async () => {
    const savedBrief = await transact((repo) =>
      repo.createBrief(randomUUID(), {
        ...brief,
        sender: "Sam, founder",
        offer: "A deployment review tool",
        audience: "Engineering leads",
        cta: "May I share a short overview?",
        tone: "Professional",
      }),
    );
    const savedProspect = await transact((repo) =>
      repo.createProspect(randomUUID(), prospect),
    );
    const created = await transact((repo) =>
      repo.createContext({
        requestKey: randomUUID(),
        briefRevisionId: savedBrief.revisionId,
        prospectRevisionId: savedProspect.revisionId,
        reviewerVersion: "reviewer-fixture-v1",
      }),
    );
    const createdContext = await transact((repo) =>
      repo.readContext(created.id),
    );
    const confirmed = {
      ...createdContext,
      status: "clear" as const,
      confirmedReviewVersion: created.reviewVersion,
    };
    await client`update outbound_contexts set snapshot=${JSON.stringify(confirmed)}::jsonb,status='clear',confirmed_review_version=${confirmed.reviewVersion} where id=${confirmed.id}`;
    const draft = await transact((repo) =>
      repo.createDraft(randomUUID(), confirmed.id, "connection_request"),
    );
    const fingerprint = generationFingerprint(
      draft,
      confirmed,
      "generator-v1",
      slotsForMode(draft.mode),
    );
    const jobId = randomUUID();
    const requestId = randomUUID();
    const leaseToken = randomUUID();
    const attemptKey = randomUUID();
    const evidence = {
      requestKey: attemptKey,
      providerRequestId: "native-deterministic-provider-proof",
      modelVersion: "generator-v1",
      settingsVersion: "settings-v1",
    };
    await client.begin(async (tx) => {
      await tx`insert into outbound_jobs (id,workspace_id,actor_id,prospect_id,draft_id,request_id,kind,state,fence,lease_token,lease_until,deadline) values (${jobId},${workspaceId},${ownerId},${draft.prospectId},${draft.id},${requestId},'generation','running',1,${leaseToken},now()+interval '1 minute',now()+interval '2 minutes')`;
      await tx`insert into outbound_attempts (workspace_id,actor_id,job_id,ordinal,fence,attempt_key,provider_evidence,state,deadline) values (${workspaceId},${ownerId},${jobId},1,1,${attemptKey},${JSON.stringify(evidence)}::jsonb,'succeeded',now()+interval '30 seconds')`;
      await tx`insert into outbound_billing_obligations (id,workspace_id,actor_id,request_id,job_id,reservation_id,quote_id,quoted_amount,policy_version,action,state,disposition,fence) values (${requestId},${workspaceId},${ownerId},${requestId},${jobId},${randomUUID()},${randomUUID()},3,'price-v1','creative.outbound_generation','reserved','publish',0)`;
      await tx`insert into outbound_staging (workspace_id,actor_id,prospect_id,draft_id,job_id,context_id,fingerprint,payload) values (${workspaceId},${ownerId},${draft.prospectId},${draft.id},${jobId},${confirmed.id},${JSON.stringify(fingerprint)}::jsonb,${JSON.stringify({ kind: "generation_request", operation: "whole_set", promptVersion: "prompt-v1", schemaVersion: "schema-v1", precedingTexts: [] })}::jsonb)`;
    });
    const lease = { workspaceId, jobId, fence: 1, leaseToken };
    const output = {
      candidates: [
        {
          slot: "note" as const,
          text: "Hello Jordan, may I share a short overview?",
          factIds: [],
        },
        {
          slot: "note" as const,
          text: "Hi Jordan, would a concise overview help?",
          factIds: [],
        },
        {
          slot: "note" as const,
          text: "Jordan, may I send a short overview?",
          factIds: [],
        },
      ],
      conflicts: [
        {
          id: "late-conflict-1",
          factIds: [confirmed.facts[0]!.id, confirmed.facts[1]!.id],
          reason: "Confirmed context claims disagree.",
        },
      ],
    };
    await app.transaction(async (tx) => {
      const worker = outboundWorkerPersistence(tx, lease);
      await worker.bindSuccessfulProviderEvidence(attemptKey);
      await worker.stageGeneration(output, evidence);
      expect(await worker.blockStagedGenerationConflicts()).toBe("blocked");
      await worker.markUndeliverable("blocked");
      await worker.beginSettlement();
    });
    const blocked = await transact((repo) => repo.readContext(confirmed.id));
    expect(blocked.status).toBe("blocked");
    expect(blocked.conflicts).toMatchObject([{ id: "late-conflict-1" }]);
    const [obligation] =
      await client`select state,disposition,published_at from outbound_billing_obligations where job_id=${jobId}`;
    expect(obligation).toEqual({
      state: "reserved",
      disposition: "blocked",
      published_at: null,
    });
    const candidates =
      await client`select id from outbound_candidates where draft_id=${draft.id}`;
    expect(candidates).toHaveLength(0);
  });

  it("terminally cancels validation when its selected text changes in flight", async () => {
    const savedBrief = await transact((repo) =>
      repo.createBrief(randomUUID(), {
        ...brief,
        sender: "Sam, founder",
        offer: "A deployment review tool",
        audience: "Engineering leads",
        cta: "May I share a short overview?",
        tone: "Professional",
      }),
    );
    const savedProspect = await transact((repo) =>
      repo.createProspect(randomUUID(), prospect),
    );
    const created = await transact((repo) =>
      repo.createContext({
        requestKey: randomUUID(),
        briefRevisionId: savedBrief.revisionId,
        prospectRevisionId: savedProspect.revisionId,
        reviewerVersion: "reviewer-fixture-v1",
      }),
    );
    const pending = await transact((repo) => repo.readContext(created.id));
    const confirmed = {
      ...pending,
      status: "clear" as const,
      confirmedReviewVersion: pending.reviewVersion,
    };
    await client`update outbound_contexts set snapshot=${JSON.stringify(confirmed)}::jsonb,status='clear',confirmed_review_version=${confirmed.reviewVersion} where id=${confirmed.id}`;
    const draft = await transact((repo) =>
      repo.createDraft(randomUUID(), confirmed.id, "connection_request"),
    );
    const initial = await transact((repo) =>
      repo.saveTextRevision(
        draft.id,
        "note",
        "Hello Jordan, may I share a short overview?",
        draft.version,
      ),
    );
    const identity = validationIdentity(
      initial.draft,
      confirmed,
      "note",
      "validator-fixture-v1",
    );
    const validationId = randomUUID();
    const jobId = randomUUID();
    const leaseToken = randomUUID();
    const identityDigest = createHash("sha256")
      .update(canonicalValidationIdentity(identity))
      .digest("hex");
    await client.begin(async (tx) => {
      await tx`insert into outbound_validations (id,workspace_id,actor_id,prospect_id,draft_id,context_id,slot,revision_id,identity_digest,identity,cycle,status) values (${validationId},${workspaceId},${ownerId},${draft.prospectId},${draft.id},${confirmed.id},'note',${initial.revision.id},${identityDigest},${JSON.stringify(identity)}::jsonb,1,'pending')`;
      await tx`insert into outbound_jobs (id,workspace_id,actor_id,prospect_id,draft_id,request_id,kind,state,cycle,attempt_count,fence,lease_token,lease_until,deadline,available_at) values (${jobId},${workspaceId},${ownerId},${draft.prospectId},${draft.id},${validationId},'validation','running',1,1,1,${leaseToken},now()+interval '1 minute',now()+interval '2 minutes',now())`;
      await tx`insert into outbound_usage_events (workspace_id,actor_id,job_id,kind,cycle) values (${workspaceId},${ownerId},${jobId},'validation',1)`;
    });
    const editedDraft = await transact((repo) =>
      repo.saveTextRevision(
        draft.id,
        "note",
        "Hello Jordan, I updated this note before review completed.",
        initial.draft.version,
      ),
    );
    const staleResult: ValidationResult = {
      id: validationId,
      identity,
      status: "pass",
      findings: [],
      mappings: [],
    };
    const completion = await app.transaction((tx) =>
      outboundWorkerPersistence(tx, {
        workspaceId,
        jobId,
        fence: 1,
        leaseToken,
      }).completeValidation(staleResult),
    );
    expect(completion).toEqual({ persisted: false, stale: true });
    const [staleValidation] =
      await client`select status,result from outbound_validations where id=${validationId}`;
    const [staleJob] =
      await client`select state,disposition,lease_token from outbound_jobs where id=${jobId}`;
    expect(staleValidation).toEqual({ status: "unavailable", result: null });
    expect(staleJob).toMatchObject({
      state: "cancelled",
      disposition: "discard_obsolete_text",
      lease_token: null,
    });

    const billing = {} as BillingPort<AppTx>;
    const admission = createOutboundAdmission({
      billing,
      clock: { now: () => new Date() },
      config: {
        generationEnabled: false,
        generatorVersion: "generator-v1",
        promptVersion: "prompt-v1",
        schemaVersion: "schema-v1",
        reviewerVersion: "reviewer-fixture-v1",
        validatorVersion: "validator-fixture-v1",
      },
    });
    const context = { workspaceId, actor, role: "member" } as WorkspaceContext;
    const newValidation = await withWorkspaceMutationInDb(
      app,
      actor,
      workspaceId,
      "member",
      (tx, scope) => {
        const repo = outboundPersistence(tx, scope);
        return repo.readDraft(draft.id).then((currentDraft) => {
          const currentContext = { ...confirmed };
          const newIdentity = validationIdentity(
            currentDraft,
            currentContext,
            "note",
            "validator-fixture-v1",
          );
          return admission.validation(
            tx as AppTx,
            context,
            draft.id,
            "note",
            newIdentity,
          );
        });
      },
    );
    expect(newValidation).toMatchObject({ reused: false, state: "queued" });
    expect(newValidation.validationId).not.toBe(validationId);

    const jobs = outboundJobRepository();
    const runnerSummary = await runOutboundJobs(
      {
        discoverRunnableIds: (_limit, now) =>
          app.transaction((tx) => jobs.runnableIds(tx as AppTx, 1, now)),
        transactions: {
          serviceMutation: async <T>(
            jobId: string,
            run: (
              tx: AppTx,
              scope: { workspaceId: string; actorId: string },
            ) => Promise<T>,
          ) =>
            app.transaction((tx) =>
              run(tx as AppTx, { workspaceId, actorId: ownerId }),
            ),
        },
        jobs,
        generationProvider: {
          generate: vi.fn(),
          reconcile: vi.fn(),
          cancel: vi.fn(),
        } as never,
        semanticReviewer: {
          review: vi.fn(async (input: { attemptKey: string }) => ({
            ok: true as const,
            evidence: {
              requestKey: input.attemptKey,
              providerRequestId: "native-validation-provider-request",
              modelVersion: "reviewer-model-v1",
              settingsVersion: "settings-v1",
            },
            value: { conflicts: [], findings: [], mappings: [] },
          })),
          reconcile: vi.fn(async () => "unknown" as const),
        } as never,
        billing: {} as never,
        clock: { now: () => new Date() },
        config: {
          generationEnabled: false,
          generatorVersion: "generator-v1",
          generationModelVersion: "generator-model-v1",
          reviewerModelVersion: "reviewer-model-v1",
          settingsVersion: "settings-v1",
          promptVersion: "prompt-v1",
          schemaVersion: "schema-v1",
          validatorVersion: "validator-fixture-v1",
        },
      },
      1,
    );
    expect(runnerSummary).toMatchObject({ claimed: 1, completed: 1 });
    const publicValidation = await transact((repo) =>
      repo.readValidationById(newValidation.validationId),
    );
    expect(publicValidation).toMatchObject({
      id: newValidation.validationId,
      kind: "validation",
      status: "pass",
      result: { id: newValidation.validationId, status: "pass" },
    });
    if (publicValidation.kind !== "validation" || !publicValidation.result)
      throw new Error("Completed validation result is unavailable.");
    const acceptedAfterFirstRun = await withWorkspaceMutationInDb(
      app,
      actor,
      workspaceId,
      "member",
      (tx, scope) =>
        outboundPersistence(tx, scope).acceptTextRevision({
          draftId: draft.id,
          slot: "note",
          validation: publicValidation.result!,
          acknowledgedWarningIds: [],
          activeValidatorVersion: "validator-fixture-v1",
          expectedVersion: editedDraft.draft.version,
        }),
    );
    expect(acceptedAfterFirstRun.acceptances.note?.id).toBeTruthy();
  });

  it("preserves selected revisions and active acceptances through whole-set and selective regeneration", async () => {
    const savedBrief = await transact((repo) =>
      repo.createBrief(randomUUID(), {
        ...brief,
        sender: "Sam, founder",
        offer: "A deployment review tool",
        audience: "Engineering leads",
        cta: "May I share a short overview?",
        tone: "Professional",
      }),
    );
    const savedProspect = await transact((repo) =>
      repo.createProspect(randomUUID(), prospect),
    );
    const created = await transact((repo) =>
      repo.createContext({
        requestKey: randomUUID(),
        briefRevisionId: savedBrief.revisionId,
        prospectRevisionId: savedProspect.revisionId,
        reviewerVersion: "reviewer-fixture-v1",
      }),
    );
    const pending = await transact((repo) => repo.readContext(created.id));
    const confirmed = {
      ...pending,
      status: "clear" as const,
      confirmedReviewVersion: pending.reviewVersion,
    };
    await client`update outbound_contexts set snapshot=${JSON.stringify(confirmed)}::jsonb,status='clear',confirmed_review_version=${confirmed.reviewVersion} where id=${confirmed.id}`;
    const createdDraft = await transact((repo) =>
      repo.createDraft(randomUUID(), confirmed.id, "existing_connection"),
    );
    let draft: Draft = await transact((repo) =>
      repo.readDraft(createdDraft.id),
    );
    const initialTexts = {
      initial: "Hello Jordan, may I share a short overview?",
      follow_up_1: "If useful, I can send a concise example.",
      follow_up_2:
        "Would a written overview or no further information be better?",
    } as const;
    const acceptanceIds = new Map<string, string>();
    for (const slot of slotsForMode("existing_connection")) {
      const saved = await transact((repo) =>
        repo.saveTextRevision(
          draft.id,
          slot,
          initialTexts[slot as keyof typeof initialTexts],
          draft.version,
        ),
      );
      draft = saved.draft;
      const identity = validationIdentity(
        draft,
        confirmed,
        slot,
        "validator-fixture-v1",
      );
      const validation: ValidationResult = {
        id: randomUUID(),
        identity,
        status: "pass",
        findings: [],
        mappings: [],
      };
      const digest = createHash("sha256")
        .update(canonicalValidationIdentity(identity))
        .digest("hex");
      draft = await withWorkspaceMutationInDb(
        app,
        actor,
        workspaceId,
        "member",
        async (tx, scope) => {
          await tx.insert(outboundSchema.outboundValidations).values({
            ...scope,
            actorId: ownerId,
            id: validation.id,
            prospectId: draft.prospectId,
            draftId: draft.id,
            contextId: confirmed.id,
            slot,
            revisionId: saved.revision.id,
            identityDigest: digest,
            identity,
            cycle: 1,
            status: "pass",
            result: validation,
          });
          const accepted = await outboundPersistence(
            tx,
            scope,
          ).acceptTextRevision({
            draftId: draft.id,
            slot,
            validation,
            acknowledgedWarningIds: [],
            activeValidatorVersion: "validator-fixture-v1",
            expectedVersion: draft.version,
          });
          return outboundPersistence(tx, scope).readDraft(accepted.id);
        },
      );
      acceptanceIds.set(slot, draft.acceptances[slot]!.id);
    }
    const before = await transact((repo) => repo.readDraft(draft.id));
    const createPublishedJob = async (
      currentDraft: typeof before,
      operation: "whole_set" | "slot",
      candidates: readonly {
        slot: Slot;
        text: string;
        factIds: readonly string[];
      }[],
    ) => {
      const jobId = randomUUID();
      const requestId = randomUUID();
      const leaseToken = randomUUID();
      const fingerprint = generationFingerprint(
        currentDraft,
        confirmed,
        "generator-v1",
        operation === "slot"
          ? ["follow_up_1"]
          : slotsForMode(currentDraft.mode),
      );
      const evidence = {
        requestKey: randomUUID(),
        providerRequestId: `native-${jobId}`,
        modelVersion: "generator-v1",
        settingsVersion: "settings-v1",
      };
      await client.begin(async (tx) => {
        await tx`insert into outbound_jobs (id,workspace_id,actor_id,prospect_id,draft_id,request_id,kind,state,fence,lease_token,lease_until,deadline) values (${jobId},${workspaceId},${ownerId},${currentDraft.prospectId},${currentDraft.id},${requestId},'generation','settling',1,${leaseToken},now()+interval '1 minute',now()+interval '2 minutes')`;
        await tx`insert into outbound_billing_obligations (id,workspace_id,actor_id,request_id,job_id,reservation_id,quote_id,quoted_amount,policy_version,action,state,disposition,fence) values (${requestId},${workspaceId},${ownerId},${requestId},${jobId},${randomUUID()},${randomUUID()},3,'price-v1','creative.outbound_generation','debited','publish',1)`;
        await tx`insert into outbound_staging (workspace_id,actor_id,prospect_id,draft_id,job_id,context_id,fingerprint,payload) values (${workspaceId},${ownerId},${currentDraft.prospectId},${currentDraft.id},${jobId},${confirmed.id},${JSON.stringify(fingerprint)}::jsonb,${JSON.stringify({ kind: "generation_staging", request: { kind: "generation_request", operation, promptVersion: "prompt-v1", schemaVersion: "schema-v1", precedingTexts: [] }, result: { candidates, conflicts: [], evidence } })}::jsonb)`;
      });
      const result = await app.transaction((tx) =>
        outboundWorkerPersistence(tx, {
          workspaceId,
          jobId,
          fence: 1,
          leaseToken,
        }).publishCandidates(),
      );
      expect(result.published).toBe(true);
    };
    await createPublishedJob(before, "whole_set", [
      {
        slot: "initial",
        text: "Hi Jordan, would a short overview help?",
        factIds: [],
      },
      {
        slot: "follow_up_1",
        text: "I can share a concise example if useful.",
        factIds: [],
      },
      {
        slot: "follow_up_2",
        text: "Would a written overview or no further information be better?",
        factIds: [],
      },
    ]);
    const afterWhole = await transact((repo) => repo.readDraft(draft.id));
    expect(
      Object.fromEntries(
        Object.entries(afterWhole.selected).map(([slot, revision]) => [
          slot,
          revision?.id,
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(before.selected).map(([slot, revision]) => [
          slot,
          revision?.id,
        ]),
      ),
    );
    expect(
      Object.fromEntries(
        Object.entries(afterWhole.acceptances).map(([slot, acceptance]) => [
          slot,
          acceptance?.id,
        ]),
      ),
    ).toEqual(Object.fromEntries(acceptanceIds));

    await createPublishedJob(afterWhole, "slot", [
      {
        slot: "follow_up_1",
        text: "I can also send an example, if that would help.",
        factIds: [],
      },
    ]);
    const afterSelective = await transact((repo) => repo.readDraft(draft.id));
    expect(
      Object.fromEntries(
        Object.entries(afterSelective.selected).map(([slot, revision]) => [
          slot,
          revision?.id,
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(before.selected).map(([slot, revision]) => [
          slot,
          revision?.id,
        ]),
      ),
    );
    expect(
      Object.fromEntries(
        Object.entries(afterSelective.acceptances).map(([slot, acceptance]) => [
          slot,
          acceptance?.id,
        ]),
      ),
    ).toEqual(Object.fromEntries(acceptanceIds));

    const noteDraftCreated = await transact((repo) =>
      repo.createDraft(randomUUID(), confirmed.id, "connection_request"),
    );
    let noteDraft = await transact((repo) =>
      repo.readDraft(noteDraftCreated.id),
    );
    const noteRevision = await transact((repo) =>
      repo.saveTextRevision(
        noteDraft.id,
        "note",
        "Hello Jordan, may I share a short overview?",
        noteDraft.version,
      ),
    );
    noteDraft = noteRevision.draft;
    const noteIdentity = validationIdentity(
      noteDraft,
      confirmed,
      "note",
      "validator-fixture-v1",
    );
    const noteValidation: ValidationResult = {
      id: randomUUID(),
      identity: noteIdentity,
      status: "pass",
      findings: [],
      mappings: [],
    };
    const noteDigest = createHash("sha256")
      .update(canonicalValidationIdentity(noteIdentity))
      .digest("hex");
    noteDraft = await withWorkspaceMutationInDb(
      app,
      actor,
      workspaceId,
      "member",
      async (tx, scope) => {
        await tx.insert(outboundSchema.outboundValidations).values({
          ...scope,
          actorId: ownerId,
          id: noteValidation.id,
          prospectId: noteDraft.prospectId,
          draftId: noteDraft.id,
          contextId: confirmed.id,
          slot: "note",
          revisionId: noteRevision.revision.id,
          identityDigest: noteDigest,
          identity: noteIdentity,
          cycle: 1,
          status: "pass",
          result: noteValidation,
        });
        await outboundPersistence(tx, scope).acceptTextRevision({
          draftId: noteDraft.id,
          slot: "note",
          validation: noteValidation,
          acknowledgedWarningIds: [],
          activeValidatorVersion: "validator-fixture-v1",
          expectedVersion: noteDraft.version,
        });
        return outboundPersistence(tx, scope).readDraft(noteDraft.id);
      },
    );
    const acceptedNote = noteDraft.acceptances.note;
    const selectedNote = noteDraft.selected.note;
    expect(acceptedNote).toBeDefined();
    expect(selectedNote).toBeDefined();
    await createPublishedJob(noteDraft, "whole_set", [
      {
        slot: "note",
        text: "Hi Jordan, could I send a concise overview?",
        factIds: [],
      },
      {
        slot: "note",
        text: "Would a short overview be useful, Jordan?",
        factIds: [],
      },
      {
        slot: "note",
        text: "Jordan, may I share a brief overview?",
        factIds: [],
      },
    ]);
    const afterNoteRegen = await transact((repo) =>
      repo.readDraft(noteDraft.id),
    );
    expect(afterNoteRegen.selected.note?.id).toBe(selectedNote?.id);
    expect(afterNoteRegen.acceptances.note?.id).toBe(acceptedNote?.id);
  });

  it.each(["reserved", "debited", "released"] as const)(
    "recovers a settling generation after a crash with its obligation %s, without another provider dispatch",
    async (financialState) => {
      const savedBrief = await transact((repo) =>
        repo.createBrief(randomUUID(), {
          ...brief,
          sender: "Sam, founder",
          offer: "A deployment review tool",
          audience: "Engineering leads",
          cta: "May I share a short overview?",
          tone: "Professional",
        }),
      );
      const savedProspect = await transact((repo) =>
        repo.createProspect(randomUUID(), prospect),
      );
      const created = await transact((repo) =>
        repo.createContext({
          requestKey: randomUUID(),
          briefRevisionId: savedBrief.revisionId,
          prospectRevisionId: savedProspect.revisionId,
          reviewerVersion: "validator-fixture-v1",
        }),
      );
      const pending = await transact((repo) => repo.readContext(created.id));
      const confirmed = {
        ...pending,
        status: "clear" as const,
        confirmedReviewVersion: pending.reviewVersion,
      };
      await client`update outbound_contexts set snapshot=${JSON.stringify(confirmed)}::jsonb,status='clear',confirmed_review_version=${confirmed.reviewVersion} where id=${confirmed.id}`;
      const draft = await transact((repo) =>
        repo.createDraft(randomUUID(), confirmed.id, "connection_request"),
      );
      const jobId = randomUUID();
      const requestId = randomUUID();
      const attemptId = randomUUID();
      const attemptKey = randomUUID();
      const leaseToken = randomUUID();
      const recoveryNow = new Date(Date.now() + 2_000);
      const deadline = new Date(recoveryNow.getTime() + 120_000);
      const fingerprint = generationFingerprint(
        draft,
        confirmed,
        "generator-active-v1",
        slotsForMode(draft.mode),
      );
      const evidence = {
        requestKey: attemptKey,
        providerRequestId: `native-recovery-${jobId}`,
        modelVersion: "generator-model-v1",
        settingsVersion: "settings-v1",
      };
      const discardAlreadyReleased = financialState === "released";
      const candidates = [
        {
          slot: "note",
          text: "Hello Jordan, may I share a concise overview?",
          factIds: [],
        },
        {
          slot: "note",
          text: "Would a short overview be useful, Jordan?",
          factIds: [],
        },
        {
          slot: "note",
          text: "Jordan, may I send a brief overview?",
          factIds: [],
        },
      ];
      await client.begin(async (tx) => {
        await tx`insert into outbound_jobs (id,workspace_id,actor_id,prospect_id,draft_id,request_id,kind,state,cycle,attempt_count,fence,lease_token,lease_until,deadline,available_at,disposition) values (${jobId},${workspaceId},${ownerId},${draft.prospectId},${draft.id},${requestId},'generation','settling',1,1,1,${leaseToken},${new Date(recoveryNow.getTime() - 1).toISOString()}::timestamptz,${deadline.toISOString()}::timestamptz,${new Date(recoveryNow.getTime() - 1).toISOString()}::timestamptz,${discardAlreadyReleased ? "discard_obsolete_text" : "publish"})`;
        await tx`insert into outbound_attempts (id,workspace_id,actor_id,job_id,ordinal,fence,attempt_key,provider_evidence,state,deadline) values (${attemptId},${workspaceId},${ownerId},${jobId},1,1,${attemptKey},${JSON.stringify(evidence)}::jsonb,'succeeded',${new Date(recoveryNow.getTime() - 1).toISOString()}::timestamptz)`;
        await tx`insert into outbound_billing_obligations (id,workspace_id,actor_id,request_id,job_id,reservation_id,quote_id,quoted_amount,policy_version,action,state,disposition,fence,provider_evidence_id) values (${requestId},${workspaceId},${ownerId},${requestId},${jobId},${randomUUID()},${randomUUID()},3,'price-v1','creative.outbound_generation',${financialState},${discardAlreadyReleased ? "discard_obsolete_text" : "publish"},1,${attemptId})`;
        await tx`insert into outbound_staging (workspace_id,actor_id,prospect_id,draft_id,job_id,context_id,fingerprint,payload) values (${workspaceId},${ownerId},${draft.prospectId},${draft.id},${jobId},${confirmed.id},${JSON.stringify(fingerprint)}::jsonb,${JSON.stringify({ kind: "generation_staging", request: { kind: "generation_request", operation: "whole_set", promptVersion: "prompt-v1", schemaVersion: "schema-v1", precedingTexts: [] }, result: { candidates, conflicts: [], evidence } })}::jsonb)`;
      });
      const jobs = outboundJobRepository();
      let settleCalls = 0;
      const generationProvider = {
        generate: vi.fn(),
        reconcile: vi.fn(),
        cancel: vi.fn(),
      };
      const summary = await runOutboundJobs(
        {
          discoverRunnableIds: (limit, now) =>
            app.transaction((tx) => jobs.runnableIds(tx as AppTx, limit, now)),
          transactions: {
            serviceMutation: async <T>(
              id: string,
              run: (
                tx: AppTx,
                scope: { workspaceId: string; actorId: string },
              ) => Promise<T>,
            ) =>
              app.transaction((tx) =>
                run(tx as AppTx, { workspaceId, actorId: ownerId }),
              ),
          },
          jobs,
          generationProvider: generationProvider as never,
          semanticReviewer: {} as never,
          billing: {
            settle: async (
              tx: AppTx,
              obligation: { id: string },
              _commandKey: string,
            ) => {
              settleCalls += 1;
              const [persisted] = await tx
                .select()
                .from(outboundSchema.outboundObligations)
                .where(
                  eq(outboundSchema.outboundObligations.id, obligation.id),
                );
              if (!persisted?.providerEvidenceId)
                throw new Error(
                  "Successful provider attempt evidence was not bound.",
                );
              const [attempt] = await tx
                .select()
                .from(outboundSchema.outboundAttempts)
                .where(
                  eq(
                    outboundSchema.outboundAttempts.id,
                    persisted.providerEvidenceId,
                  ),
                );
              const [job] = await tx
                .select()
                .from(outboundSchema.outboundJobs)
                .where(eq(outboundSchema.outboundJobs.id, jobId));
              if (
                attempt?.state !== "succeeded" ||
                attempt.fence !== persisted.fence ||
                job?.state !== "settling" ||
                job.fence !== persisted.fence ||
                !attempt.providerEvidence?.providerRequestId
              )
                throw new Error(
                  "Settlement recovery provider proof did not match its immutable fence.",
                );
              if (persisted.state === "reserved")
                await tx
                  .update(outboundSchema.outboundObligations)
                  .set({ state: "debited" })
                  .where(
                    eq(outboundSchema.outboundObligations.id, obligation.id),
                  );
              return "debited" as const;
            },
            release: async (tx: AppTx, obligation: { id: string }) => {
              const [persisted] = await tx
                .select()
                .from(outboundSchema.outboundObligations)
                .where(
                  eq(outboundSchema.outboundObligations.id, obligation.id),
                );
              return persisted?.state === "released"
                ? ("released" as const)
                : ("unknown" as const);
            },
            reverse: vi.fn(async () => "unknown" as const),
          } as never,
          clock: { now: () => recoveryNow },
          config: {
            generationEnabled: false,
            generatorVersion: "generator-active-v1",
            generationModelVersion: "generator-model-v1",
            reviewerModelVersion: "reviewer-model-v1",
            settingsVersion: "settings-v1",
            promptVersion: "prompt-v1",
            schemaVersion: "schema-v1",
            validatorVersion: "validator-fixture-v1",
          },
        },
        1,
      );

      expect(summary).toMatchObject(
        discardAlreadyReleased
          ? { claimed: 1, needsAttention: 1 }
          : { claimed: 1, completed: 1 },
      );
      expect(settleCalls).toBe(discardAlreadyReleased ? 0 : 1);
      expect(generationProvider.generate).not.toHaveBeenCalled();
      const [finishedJob] =
        await client`select state,fence,lease_token from outbound_jobs where id=${jobId}`;
      expect(finishedJob).toMatchObject({
        state: discardAlreadyReleased ? "cancelled" : "succeeded",
        fence: 1,
        lease_token: null,
      });
      const [publishedObligation] =
        await client`select state,published_at from outbound_billing_obligations where job_id=${jobId}`;
      expect(publishedObligation.state).toBe(
        discardAlreadyReleased ? "released" : "debited",
      );
      expect(Boolean(publishedObligation.published_at)).toBe(
        !discardAlreadyReleased,
      );
      const persistedCandidates =
        await client`select id from outbound_candidates where draft_id=${draft.id}`;
      expect(persistedCandidates).toHaveLength(discardAlreadyReleased ? 0 : 3);
    },
  );
});
