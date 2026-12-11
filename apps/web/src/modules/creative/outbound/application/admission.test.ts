import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import * as sharedSchema from "@/lib/db/schema";
import * as outboundSchema from "../infrastructure/schema";
import { createOutboundAdmission } from "./admission";
import type { BillingPort } from "./ports";

const contextSnapshot = (
  id: string,
  workspaceId: string,
  prospectId: string,
  complete = false,
) => {
  const fieldValues = [
    ["sender", "Maya, founder"],
    ["offer", "A deployment review tool"],
    ["audience", "Engineering leaders"],
    ["cta", "Would a short overview help?"],
    ["tone", "Clear and conversational"],
    ["recipient_name", "Alex"],
    ["recipient_role", "Engineering leader"],
    ["recipient_company", "Northstar"],
  ];
  const facts = complete
    ? fieldValues.map(([subject, text]) => ({
        id: randomUUID(),
        subject,
        text,
        classification: "confirmed" as const,
      }))
    : [];
  const fieldBindings = complete
    ? Object.fromEntries(
        fieldValues.map(([field], index) => [field, facts[index]!.id]),
      )
    : {};
  return {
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
    fieldBindings,
    reviewVersion: 1,
    reviewerVersion: "review-v1",
    status: complete ? ("clear" as const) : ("pending" as const),
    confirmedReviewVersion: complete ? 1 : null,
    facts,
    conflicts: [],
    requiredFactIds: complete ? facts.map((fact) => fact.id) : [],
  };
};

describe("durable outbound admission", () => {
  it("attaches duplicate context reviews before enforcing workspace capacity", async () => {
    const client = new PGlite();
    const database = drizzle(client, {
      schema: { ...sharedSchema, ...outboundSchema },
    });
    await client.exec(`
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
        available_at timestamptz NOT NULL, disposition text
      );
      CREATE TABLE outbound_usage_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
        actor_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        job_id uuid NOT NULL, kind text NOT NULL, cycle integer NOT NULL
      );
      CREATE TABLE outbound_draft_sets (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), prospect_id uuid NOT NULL,
        context_id uuid NOT NULL, mode text NOT NULL, version integer NOT NULL,
        context_epoch integer NOT NULL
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
      CREATE TABLE outbound_staging (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
        actor_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        prospect_id uuid NOT NULL, draft_id uuid, job_id uuid NOT NULL,
        context_id uuid NOT NULL, fingerprint jsonb, payload jsonb NOT NULL
      );
      CREATE TABLE outbound_receipts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
        actor_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        operation text NOT NULL, request_key uuid NOT NULL, body_digest text NOT NULL,
        resource_id uuid NOT NULL, resource_kind text NOT NULL
      );
      CREATE TABLE outbound_billing_obligations (
        id uuid PRIMARY KEY, workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), request_id uuid NOT NULL,
        job_id uuid NOT NULL, reservation_id uuid NOT NULL, quote_id uuid NOT NULL,
        provider_evidence_id uuid, cleanup_updated_at timestamptz NOT NULL DEFAULT now(),
        quoted_amount bigint NOT NULL, policy_version text NOT NULL, action text NOT NULL,
        state text NOT NULL, disposition text NOT NULL, fence integer NOT NULL DEFAULT 0,
        published_at timestamptz
      );
    `);
    const workspaceId = randomUUID();
    const actorId = randomUUID();
    const actor = { userId: actorId } as WorkspaceContext["actor"];
    const workspace = {
      workspaceId,
      actor,
      role: "member",
    } as WorkspaceContext;
    const contexts = Array.from({ length: 3 }, () => {
      const id = randomUUID();
      const prospectId = randomUUID();
      return contextSnapshot(id, workspaceId, prospectId);
    });
    for (const value of contexts)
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
    const quoteToken = randomUUID();
    const quote = {
      quoteId: randomUUID(),
      token: quoteToken,
      workspaceId,
      mode: "connection_request" as const,
      operation: "whole_set" as const,
      amount: "3",
      policyVersion: "price-v1",
      expiresAt: new Date("2026-10-31T00:00:00Z"),
      entitled: true,
    };
    let readQuoteCount = 0;
    let reserveCount = 0;
    const billing = {
      quote: async () => quote,
      readQuote: async () => {
        readQuoteCount += 1;
        return quote;
      },
      reserve: async (
        tx: AppTx,
        scope: { workspaceId: string; actorId: string },
        value: typeof quote,
        requestId: string,
      ) => {
        reserveCount += 1;
        const [jobRow] = await tx
          .select({ id: outboundSchema.outboundJobs.id })
          .from(outboundSchema.outboundJobs)
          .where(eq(outboundSchema.outboundJobs.requestId, requestId))
          .limit(1);
        const obligation = {
          id: requestId,
          generationRequestId: requestId,
          workspaceId: scope.workspaceId,
          quoteId: value.quoteId,
          reservationId: randomUUID(),
          quotedAmount: value.amount,
          policyVersion: value.policyVersion,
          publication: "unpublished" as const,
          discardReason: null,
          fence: 0,
        };
        await tx.insert(outboundSchema.outboundObligations).values({
          ...scope,
          id: obligation.id,
          requestId,
          jobId: jobRow!.id,
          reservationId: obligation.reservationId,
          quoteId: value.quoteId,
          quotedAmount: BigInt(3),
          policyVersion: value.policyVersion,
          action: "creative.outbound_generation",
          state: "reserved",
          disposition: "publish",
        });
        return obligation;
      },
      settle: async () => "debited" as const,
      release: async () => "released" as const,
      reverse: async () => "reversed" as const,
      reconcile: async () => "reserved" as const,
    };
    const admission = createOutboundAdmission({
      billing: billing as unknown as BillingPort<AppTx>,
      clock: { now: () => new Date("2026-10-30T00:00:00Z") },
      ids: { next: randomUUID },
      config: {
        generationEnabled: true,
        generatorVersion: "generator-v1",
        promptVersion: "prompt-v1",
        schemaVersion: "schema-v1",
        reviewerVersion: "review-v1",
        validatorVersion: "validator-v1",
      },
    });
    const tx = database as unknown as AppTx;
    const first = await admission.contextReview(
      tx,
      workspace,
      contexts[0]!.id,
      1,
    );
    const duplicate = await admission.contextReview(
      tx,
      workspace,
      contexts[0]!.id,
      1,
    );
    expect(duplicate).toMatchObject({ jobId: first.jobId, reused: true });
    expect(duplicate.validationId).toBe(first.validationId);
    await admission.contextReview(tx, workspace, contexts[1]!.id, 1);
    await expect(
      admission.contextReview(tx, workspace, contexts[2]!.id, 1),
    ).rejects.toMatchObject({
      code: "RATE_LIMITED",
      status: 429,
    });
    const jobs = await database.select().from(outboundSchema.outboundJobs);
    const usage = await database.select().from(outboundSchema.outboundUsage);
    expect(jobs).toHaveLength(2);
    expect(usage).toHaveLength(2);

    const generationContext = contextSnapshot(
      randomUUID(),
      workspaceId,
      randomUUID(),
      true,
    );
    await database.insert(outboundSchema.outboundContexts).values({
      id: generationContext.id,
      workspaceId,
      actorId,
      prospectId: generationContext.prospectId,
      prospectRevisionId: generationContext.prospectRevisionId,
      briefRevisionId: generationContext.briefRevisionId,
      snapshot: generationContext,
      digest: `digest-${generationContext.id}`,
      reviewVersion: 1,
      status: "clear",
      confirmedReviewVersion: 1,
    });
    const draftId = randomUUID();
    await database.insert(outboundSchema.outboundDrafts).values({
      id: draftId,
      workspaceId,
      actorId,
      prospectId: generationContext.prospectId,
      contextId: generationContext.id,
      mode: "connection_request",
      version: 1,
      contextEpoch: 1,
    });
    const input = {
      requestKey: randomUUID(),
      expectedVersion: 1,
      operation: "whole_set" as const,
      contextId: generationContext.id,
      quoteToken,
    };
    const admitted = await admission.generation(tx, workspace, draftId, input);
    const replayed = await admission.generation(tx, workspace, draftId, input);
    expect(admitted).toMatchObject({ replayed: false });
    expect(replayed).toEqual({
      id: admitted.id,
      state: "queued",
      replayed: true,
    });
    expect(readQuoteCount).toBe(1);
    expect(reserveCount).toBe(1);
    const staged = await database
      .select()
      .from(outboundSchema.outboundStaging)
      .where(eq(outboundSchema.outboundStaging.jobId, admitted.id));
    expect(staged[0]?.payload).toMatchObject({
      kind: "generation_request",
      operation: "whole_set",
      promptVersion: "prompt-v1",
      schemaVersion: "schema-v1",
      precedingTexts: [],
    });
    const allUsage = await database.select().from(outboundSchema.outboundUsage);
    expect(
      allUsage.filter((event) => event.kind === "generation"),
    ).toHaveLength(1);
    await client.close();
  });
});
