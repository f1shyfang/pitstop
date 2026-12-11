import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as sharedSchema from "@/lib/db/schema";
import { validationIdentity } from "../domain/policies";
import * as outboundSchema from "../infrastructure/schema";
import { createOutboundAdmission } from "./admission";
import type { BillingPort } from "./ports";

const connectionString = process.env.OUTBOUND_TEST_DATABASE_URL;
const suite = describe.skipIf(!connectionString);
suite("outbound admission counters on isolated native PostgreSQL", () => {
  const namespace = `outbound_admission_${randomUUID().replaceAll("-", "")}`;
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let database: AppDb;

  beforeAll(async () => {
    if (!connectionString)
      throw new Error("OUTBOUND_TEST_DATABASE_URL is required.");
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
        search_path: namespace,
        statement_timeout: 10_000,
        lock_timeout: 5_000,
      },
    });
    await client.unsafe(`
      CREATE TABLE outbound_contexts (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), prospect_id uuid NOT NULL,
        prospect_revision_id uuid NOT NULL, brief_revision_id uuid NOT NULL,
        snapshot jsonb NOT NULL, digest text NOT NULL, version integer NOT NULL,
        status text NOT NULL, confirmed_review_version integer
      );
      CREATE TABLE outbound_validations (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), prospect_id uuid NOT NULL,
        draft_id uuid, context_id uuid NOT NULL, slot text, revision_id uuid,
        identity_digest text NOT NULL, identity jsonb NOT NULL, cycle integer NOT NULL,
        status text NOT NULL, result jsonb
      );
      CREATE TABLE outbound_jobs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
        actor_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        prospect_id uuid NOT NULL, draft_id uuid, request_id uuid NOT NULL,
        kind text NOT NULL, state text NOT NULL, cycle integer NOT NULL,
        attempt_count integer NOT NULL, fence integer NOT NULL, lease_token uuid,
        lease_until timestamptz, deadline timestamptz NOT NULL,
        available_at timestamptz NOT NULL, disposition text,
        UNIQUE(workspace_id, request_id, cycle)
      );
      CREATE TABLE outbound_usage_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
        actor_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        job_id uuid NOT NULL, kind text NOT NULL, cycle integer NOT NULL,
        UNIQUE(workspace_id, job_id)
      );
      CREATE TABLE outbound_draft_sets (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), prospect_id uuid NOT NULL,
        context_id uuid NOT NULL, mode text NOT NULL, version integer NOT NULL,
        context_epoch integer NOT NULL
      );
      CREATE TABLE outbound_message_revisions (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), draft_id uuid NOT NULL,
        candidate_id uuid NOT NULL, slot text NOT NULL, text text NOT NULL,
        code_point_count integer NOT NULL, provenance text NOT NULL
      );
      CREATE TABLE outbound_selections (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
        actor_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        draft_id uuid NOT NULL, slot text NOT NULL, revision_id uuid NOT NULL
      );
      CREATE TABLE outbound_acceptances (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
        actor_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        prospect_id uuid NOT NULL, draft_id uuid NOT NULL, slot text NOT NULL,
        revision_id uuid NOT NULL, context_id uuid NOT NULL, validation_id uuid NOT NULL,
        identity jsonb NOT NULL, active boolean NOT NULL DEFAULT true,
        invalidated_at timestamptz, acknowledged_warning_ids jsonb NOT NULL
      );
    `);
    database = drizzle(client, {
      schema: { ...sharedSchema, ...outboundSchema },
    }) as AppDb;
  }, 30_000);

  afterAll(async () => {
    if (client) await client.end({ timeout: 5 });
    if (admin) {
      await admin.unsafe(`drop schema if exists "${namespace}" cascade`);
      await admin.end({ timeout: 5 });
    }
  });

  it("attaches and caches before enforcing two-active and ten-per-minute workspace limits", async () => {
    const workspaceId = randomUUID();
    const actorId = randomUUID();
    const context = {
      workspaceId,
      actor: { userId: actorId },
    } as WorkspaceContext;
    const now = new Date("2026-10-30T00:00:00.000Z");
    const admission = createOutboundAdmission({
      billing: {} as BillingPort<AppTx>,
      clock: { now: () => now },
      ids: { next: randomUUID },
      config: {
        generationEnabled: false,
        generatorVersion: "generator-v1",
        promptVersion: "prompt-v1",
        schemaVersion: "schema-v1",
        reviewerVersion: "review-v1",
        validatorVersion: "validator-v1",
      },
    });
    const transact = <T>(run: (tx: AppTx) => Promise<T>) =>
      database.transaction((tx) => run(tx as AppTx));
    const contexts = Array.from({ length: 11 }, () => {
      const id = randomUUID();
      const prospectId = randomUUID();
      const value = {
        id,
        workspaceId,
        prospectId,
        briefRevisionId: randomUUID(),
        prospectRevisionId: randomUUID(),
        briefSnapshot: {
          sender: "Maya, founder",
          offer: "A deployment review tool",
          audience: "Engineering leaders",
          cta: "Would a short overview help?",
          tone: "Clear and conversational",
          language: "en" as const,
          facts: [],
        },
        prospectSnapshot: {
          name: "Alex",
          role: "Engineering leader",
          company: "Northstar",
          facts: [],
        },
        requiredFactIds: [],
        fieldBindings: {},
        reviewVersion: 1,
        reviewerVersion: "review-v1",
        status: "pending" as const,
        confirmedReviewVersion: null,
        facts: [],
        conflicts: [],
      };
      return value;
    });
    for (const value of contexts) {
      await database.insert(outboundSchema.outboundContexts).values({
        id: value.id,
        workspaceId,
        actorId,
        prospectId: value.prospectId,
        prospectRevisionId: value.prospectRevisionId,
        briefRevisionId: value.briefRevisionId,
        snapshot: value,
        digest: `digest-${value.id}`,
        reviewVersion: 1,
        status: "pending",
        confirmedReviewVersion: null,
      });
    }

    const versionWorkspaceId = randomUUID();
    const versionActorId = randomUUID();
    const versionContextId = randomUUID();
    const versionProspectId = randomUUID();
    const versionContext = {
      id: versionContextId,
      workspaceId: versionWorkspaceId,
      prospectId: versionProspectId,
      briefRevisionId: randomUUID(),
      prospectRevisionId: randomUUID(),
      briefSnapshot: contexts[0]!.briefSnapshot,
      prospectSnapshot: contexts[0]!.prospectSnapshot,
      requiredFactIds: [],
      fieldBindings: {},
      reviewVersion: 1,
      reviewerVersion: "review-v1",
      status: "pending" as const,
      confirmedReviewVersion: null,
      facts: [],
      conflicts: [],
    };
    const stableDigest = "stable-review-input-digest";
    await database.insert(outboundSchema.outboundContexts).values({
      id: versionContextId,
      workspaceId: versionWorkspaceId,
      actorId: versionActorId,
      prospectId: versionProspectId,
      prospectRevisionId: versionContext.prospectRevisionId,
      briefRevisionId: versionContext.briefRevisionId,
      snapshot: versionContext,
      digest: stableDigest,
      reviewVersion: 1,
      status: "pending",
      confirmedReviewVersion: null,
    });
    const versionScope = {
      workspaceId: versionWorkspaceId,
      actor: { userId: versionActorId },
    } as WorkspaceContext;
    const versionAdmission = (reviewerVersion: string) =>
      createOutboundAdmission({
        billing: {} as BillingPort<AppTx>,
        clock: { now: () => now },
        ids: { next: randomUUID },
        config: {
          generationEnabled: false,
          generatorVersion: "generator-v1",
          promptVersion: "prompt-v1",
          schemaVersion: "schema-v1",
          reviewerVersion,
          validatorVersion: reviewerVersion,
        },
      });
    const firstVersionAdmission = versionAdmission("review-v1");
    const initialReview = await transact((tx) =>
      firstVersionAdmission.contextReview(
        tx,
        versionScope,
        versionContextId,
        1,
      ),
    );
    await database
      .update(outboundSchema.outboundValidations)
      .set({ status: "pass" })
      .where(
        eq(outboundSchema.outboundValidations.id, initialReview.validationId),
      );
    await database
      .update(outboundSchema.outboundJobs)
      .set({ state: "failed" })
      .where(eq(outboundSchema.outboundJobs.id, initialReview.jobId));
    await database
      .update(outboundSchema.outboundContexts)
      .set({
        snapshot: {
          ...versionContext,
          status: "clear",
          reviewerVersion: "review-v1",
        },
        status: "clear",
      })
      .where(eq(outboundSchema.outboundContexts.id, versionContextId));
    const sameVersionCached = await transact((tx) =>
      firstVersionAdmission.contextReview(
        tx,
        versionScope,
        versionContextId,
        1,
      ),
    );
    expect(sameVersionCached).toMatchObject({
      validationId: initialReview.validationId,
      state: "pass",
      reused: true,
    });
    const secondVersionReview = await transact((tx) =>
      versionAdmission("review-v2").contextReview(
        tx,
        versionScope,
        versionContextId,
        1,
      ),
    );
    expect(secondVersionReview.validationId).not.toBe(
      initialReview.validationId,
    );
    const [versionValidation] = await database
      .select()
      .from(outboundSchema.outboundValidations)
      .where(
        eq(
          outboundSchema.outboundValidations.id,
          secondVersionReview.validationId,
        ),
      );
    expect(versionValidation?.identity).toMatchObject({
      reviewerVersion: "review-v2",
      digest: stableDigest,
    });

    const first = await transact((tx) =>
      admission.contextReview(tx, context, contexts[0]!.id, 1),
    );
    const attached = await transact((tx) =>
      admission.contextReview(tx, context, contexts[0]!.id, 1),
    );
    const second = await transact((tx) =>
      admission.contextReview(tx, context, contexts[1]!.id, 1),
    );
    expect(attached).toMatchObject({
      jobId: first.jobId,
      validationId: first.validationId,
      reused: true,
    });
    await expect(
      transact((tx) =>
        admission.contextReview(tx, context, contexts[2]!.id, 1),
      ),
    ).rejects.toMatchObject({ code: "RATE_LIMITED", status: 429 });

    await database
      .update(outboundSchema.outboundJobs)
      .set({ state: "failed" })
      .where(eq(outboundSchema.outboundJobs.id, first.jobId));
    await database
      .update(outboundSchema.outboundJobs)
      .set({ state: "failed" })
      .where(eq(outboundSchema.outboundJobs.id, second.jobId));
    await database
      .update(outboundSchema.outboundValidations)
      .set({ status: "pass" })
      .where(eq(outboundSchema.outboundValidations.id, first.validationId));
    const cached = await transact((tx) =>
      admission.contextReview(tx, context, contexts[0]!.id, 1),
    );
    expect(cached).toMatchObject({
      validationId: first.validationId,
      state: "pass",
      reused: true,
    });

    const validationDraftId = randomUUID();
    const revisionId = randomUUID();
    const candidateId = randomUUID();
    const validationText = "Hello Alex, may I share a short overview?";
    await database.insert(outboundSchema.outboundDrafts).values({
      id: validationDraftId,
      workspaceId,
      actorId,
      prospectId: contexts[2]!.prospectId,
      contextId: contexts[2]!.id,
      mode: "connection_request",
      version: 1,
      contextEpoch: 1,
    });
    await database.insert(outboundSchema.outboundTextRevisions).values({
      id: revisionId,
      workspaceId,
      actorId,
      draftId: validationDraftId,
      candidateId,
      slot: "note",
      text: validationText,
      codePointCount: [...validationText].length,
      provenance: "edited",
    });
    await database.insert(outboundSchema.outboundSelections).values({
      workspaceId,
      actorId,
      draftId: validationDraftId,
      slot: "note",
      revisionId,
    });
    const draft = await transact(async (tx) => {
      const [row] = await tx
        .select()
        .from(outboundSchema.outboundDrafts)
        .where(eq(outboundSchema.outboundDrafts.id, validationDraftId));
      if (!row) throw new Error("Draft fixture was not persisted.");
      return {
        id: row.id,
        workspaceId,
        prospectId: row.prospectId,
        mode: "connection_request" as const,
        version: 1,
        contextId: contexts[2]!.id,
        contextEpoch: 1,
        selected: {
          note: {
            id: revisionId,
            candidateId,
            draftId: validationDraftId,
            slot: "note" as const,
            text: validationText,
          },
        },
        acceptances: {},
      };
    });
    const identity = validationIdentity(
      draft,
      contexts[2]!,
      "note",
      "validator-v1",
    );
    const validation = await transact((tx) =>
      admission.validation(tx, context, validationDraftId, "note", identity),
    );
    expect(validation).toMatchObject({ state: "queued", reused: false });
    await database
      .update(outboundSchema.outboundJobs)
      .set({ state: "failed" })
      .where(eq(outboundSchema.outboundJobs.id, validation.jobId));

    for (let index = 3; index < 10; index += 1) {
      await transact((tx) =>
        admission.contextReview(tx, context, contexts[index]!.id, 1),
      );
      const [validation] = await database
        .select({ id: outboundSchema.outboundValidations.id })
        .from(outboundSchema.outboundValidations)
        .where(
          eq(outboundSchema.outboundValidations.contextId, contexts[index]!.id),
        );
      if (validation)
        await database
          .update(outboundSchema.outboundValidations)
          .set({ status: "unavailable" })
          .where(eq(outboundSchema.outboundValidations.id, validation.id));
      await database
        .update(outboundSchema.outboundJobs)
        .set({ state: "failed" })
        .where(
          eq(
            outboundSchema.outboundJobs.requestId,
            validation?.id ?? randomUUID(),
          ),
        );
    }
    await expect(
      transact((tx) =>
        admission.contextReview(tx, context, contexts[10]!.id, 1),
      ),
    ).rejects.toMatchObject({ code: "RATE_LIMITED", status: 429 });
    const events = await database
      .select()
      .from(outboundSchema.outboundUsage)
      .where(eq(outboundSchema.outboundUsage.workspaceId, workspaceId));
    expect(events).toHaveLength(10);
    expect(second.validationId).not.toBe(first.validationId);
  });
});
