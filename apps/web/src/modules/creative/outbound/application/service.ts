import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray } from "drizzle-orm";
import { z } from "zod";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import { identityMemberships } from "@/lib/db/schema";
import { decideAdmission } from "../domain/execution";
import {
  type Brief,
  type Mode,
  type Prospect,
  type Slot,
  slotsForMode,
  type TextRevision,
} from "../domain/model";
import {
  acceptRevision,
  affectedSlots,
  assertReviewReferences,
  canonicalGenerationFingerprint,
  canonicalValidationIdentity,
  confirmContext,
  exportText,
  generationFingerprint,
  precedingRevisions,
  providerContext,
  reviewContext,
  structuralFindings,
  validationIdentity,
} from "../domain/policies";
import {
  briefSchema,
  contextSchema,
  modeSchema,
  prospectSchema,
  savedTextSchema,
  semanticReviewSchema,
  slotSchema,
  validationResultSchema,
} from "../domain/schemas";
import {
  advanceDraft,
  createContext,
  digest,
  insertRevision,
  readContext,
  readDraft,
  type Scope,
  type StudioDraft,
} from "../infrastructure/drafts";
import {
  outboundAcceptances as acceptances,
  outboundDeletionBoundaries as boundaries,
  outboundContexts as contexts,
  outboundDrafts as drafts,
  outboundJobs as jobs,
  outboundProspects as prospects,
  outboundReceipts as receipts,
  outboundSelections as selections,
  outboundStaging as staging,
  outboundUsage as usage,
  outboundValidations as validations,
} from "../infrastructure/schema";
import { hold, type OutboundBilling, type Quote } from "./billing";
import type { OutboundFixture } from "./provider";
import { finish } from "./worker";

async function capacity(
  tx: AppTx,
  workspaceId: string,
  kind: "generation" | "validation",
  identity: string,
) {
  const now = Date.now();
  const events = await tx
    .select()
    .from(usage)
    .where(
      and(
        eq(usage.workspaceId, workspaceId),
        eq(usage.kind, kind),
        gt(usage.createdAt, new Date(now - 60000)),
      ),
    );
  const active = await tx
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, workspaceId),
        inArray(
          jobs.kind,
          kind === "validation"
            ? ["context_review", "validation"]
            : ["generation"],
        ),
        inArray(jobs.state, ["queued", "running", "settling"]),
      ),
    );
  const result = decideAdmission({
    now,
    identity,
    kind: kind === "generation" ? "generation" : "claim_review",
    events: events.map((e) => ({
      at: e.createdAt.getTime(),
      identity: e.jobId,
      retry: false,
    })),
    heldSlots: active.map((j) => ({
      jobId: j.id,
      releaseNotBefore: j.deadline.getTime(),
    })),
  });
  if (result.action !== "admit")
    throw new IdentityError(
      "RATE_LIMITED",
      "Outbound workspace limit reached.",
    );
}

async function localReview(
  tx: AppTx,
  scope: Scope,
  context: ReturnType<typeof reviewContext>,
  fixture: OutboundFixture,
  message?: { draftId: string; slot: Slot; text: string; preceding: string[] },
) {
  const kind = message ? "validation" : "context_review";
  const id = randomUUID();
  await capacity(tx, scope.workspaceId, "validation", id);
  const [job] = await tx
    .insert(jobs)
    .values({
      ...scope,
      prospectId: context.prospectId,
      draftId: message?.draftId,
      requestId: id,
      kind,
      deadline: new Date(Date.now() + 120000),
    })
    .returning();
  await tx
    .insert(usage)
    .values({ ...scope, jobId: job.id, kind: "validation" });
  const result = semanticReviewSchema.parse(
    fixture.review({
      context,
      message: message && {
        slot: message.slot,
        text: message.text,
        preceding: message.preceding,
      },
    }),
  );
  const blocked =
    result.conflicts.length > 0 ||
    result.findings.some((f) => f.severity === "blocking");
  await tx
    .update(jobs)
    .set({ state: blocked ? "blocked" : "succeeded" })
    .where(eq(jobs.id, job.id));
  return { id, result, blocked };
}

export function createOutboundStudio(
  db: AppDb,
  actor: Actor,
  workspaceId: string,
  billing: OutboundBilling,
  fixture: OutboundFixture,
) {
  const scope = { workspaceId, actorId: actor.userId };
  const run = <T>(fn: (tx: AppTx) => Promise<T>) =>
    withWorkspaceMutationInDb(db, actor, workspaceId, "member", fn);
  const load = (tx: AppTx, id: string) =>
    readDraft(tx, workspaceId, id, fixture.version);
  async function current(tx: AppTx, id: string, expectedVersion: number) {
    const view = await load(tx, id);
    if (view.draft.version !== expectedVersion) throw conflict();
    return view;
  }
  async function generation(tx: AppTx, id: string, version: number) {
    const { context, draft } = await current(tx, id, version);
    providerContext(context);
    const [membership] = await tx
      .select({ id: identityMemberships.id })
      .from(identityMemberships)
      .where(
        and(
          eq(identityMemberships.workspaceId, workspaceId),
          eq(identityMemberships.userId, actor.userId),
        ),
      );
    if (!membership) throw notFound();
    const fingerprint = generationFingerprint(
      draft,
      context,
      fixture.version,
      slotsForMode(draft.mode),
    );
    const payload = JSON.stringify([
      actor.userId,
      workspaceId,
      membership.id,
      version,
      canonicalGenerationFingerprint(fingerprint),
    ]);
    return { draft, fingerprint, payload, membershipId: membership.id };
  }

  async function choose(tx: AppTx, view: StudioDraft, revision: TextRevision) {
    const { draft } = view;
    if (draft.selected[revision.slot]?.id === revision.id) return view;
    await advanceDraft(tx, draft);
    await tx
      .insert(selections)
      .values({
        ...scope,
        draftId: draft.id,
        slot: revision.slot,
        revisionId: revision.id,
      })
      .onConflictDoUpdate({
        target: [selections.workspaceId, selections.draftId, selections.slot],
        set: { actorId: actor.userId, revisionId: revision.id },
      });
    await tx
      .update(acceptances)
      .set({ active: false, invalidatedAt: new Date() })
      .where(
        and(
          eq(acceptances.workspaceId, workspaceId),
          eq(acceptances.draftId, draft.id),
          eq(acceptances.active, true),
          inArray(acceptances.slot, [
            ...affectedSlots(draft.mode, revision.slot),
          ]),
        ),
      );
    return load(tx, draft.id);
  }

  return {
    prepare: (brief: Brief, prospect: Prospect) =>
      run(async (tx) => {
        const initial = await createContext(
          tx,
          scope,
          briefSchema.parse(brief),
          prospectSchema.parse(prospect),
          fixture.version,
        );
        let context = initial;
        if (!initial.conflicts.length) {
          const { result, blocked } = await localReview(
            tx,
            scope,
            reviewContext(initial),
            fixture,
          );
          assertReviewReferences(initial, result);
          context = contextSchema.parse({
            ...initial,
            status: blocked ? "blocked" : "clear",
            conflicts: result.conflicts,
            reviewFindings: result.findings,
          });
        }
        await tx.insert(contexts).values({
          ...scope,
          id: context.id,
          prospectId: context.prospectId,
          briefRevisionId: context.briefRevisionId,
          prospectRevisionId: context.prospectRevisionId,
          snapshot: context,
          digest: digest(JSON.stringify(context)),
          status: context.status,
        });
        return context;
      }),
    confirm: (contextId: string, reviewVersion: number, mode: Mode) =>
      run(async (tx) => {
        const context = await readContext(tx, workspaceId, contextId);
        if (context.reviewerVersion !== fixture.version) throw conflict();
        const confirmed = confirmContext(context, reviewVersion);
        await tx
          .update(contexts)
          .set({
            snapshot: confirmed,
            confirmedReviewVersion: reviewVersion,
            digest: digest(JSON.stringify(confirmed)),
          })
          .where(eq(contexts.id, contextId));
        const [draft] = await tx
          .insert(drafts)
          .values({
            ...scope,
            contextId,
            prospectId: context.prospectId,
            mode: modeSchema.parse(mode),
          })
          .returning();
        return load(tx, draft.id);
      }),
    // Owner-only erasure of the prospect and its dependent private content.
    // Jobs, spend evidence, usage and opaque receipts outlive this boundary.
    deleteProspect: (prospectId: string, version: number) =>
      withWorkspaceMutationInDb(db, actor, workspaceId, "owner", async (tx) => {
        const [target] = await tx
          .select({ version: prospects.version })
          .from(prospects)
          .where(
            and(
              eq(prospects.workspaceId, workspaceId),
              eq(prospects.id, prospectId),
            ),
          );
        if (!target) throw notFound();
        if (target.version !== version) throw conflict();
        const active = await tx
          .select()
          .from(jobs)
          .where(
            and(
              eq(jobs.workspaceId, workspaceId),
              eq(jobs.prospectId, prospectId),
              inArray(jobs.state, ["queued", "running", "settling"]),
            ),
          )
          .for("update");
        for (const job of active) {
          if (job.kind !== "generation" || job.state === "settling")
            throw conflict();
          await finish(tx, billing, job, "discard_deleted");
        }
        await tx
          .insert(boundaries)
          .values({ ...scope, kind: "prospect", resourceId: prospectId });
        await tx
          .delete(prospects)
          .where(
            and(
              eq(prospects.workspaceId, workspaceId),
              eq(prospects.id, prospectId),
            ),
          );
      }),
    read: (id: string) => run((tx) => load(tx, id)),
    quote: (id: string, version: number) =>
      run(async (tx) =>
        billing.quote(tx, scope, (await generation(tx, id, version)).payload),
      ),
    submit: (
      id: string,
      version: number,
      quote: Quote,
      key: string,
      consent: boolean,
    ) =>
      run(async (tx) => {
        if (consent !== true) throw conflict("Confirm the displayed quote.");
        z.uuid().parse(key);
        const bodyDigest = digest(
          JSON.stringify([
            id,
            version,
            quote.id,
            quote.units,
            quote.catalog,
            quote.expiresAt,
            fixture.version,
          ]),
        );
        const [existing] = await tx
          .select()
          .from(receipts)
          .where(
            and(
              eq(receipts.workspaceId, workspaceId),
              eq(receipts.actorId, actor.userId),
              eq(receipts.operation, "generate"),
              eq(receipts.requestKey, key),
            ),
          );
        if (existing) {
          if (existing.bodyDigest !== bodyDigest) throw conflict();
          return existing.resourceId;
        }
        const { draft, payload, fingerprint, membershipId } = await generation(
          tx,
          id,
          version,
        );
        await capacity(tx, workspaceId, "generation", key);
        const [job] = await tx
          .insert(jobs)
          .values({
            ...scope,
            draftId: id,
            prospectId: draft.prospectId,
            requestId: key,
            kind: "generation",
            deadline: new Date(Date.now() + 120000),
          })
          .returning();
        await hold(tx, billing, scope, payload, quote, job.id, key);
        await tx.insert(staging).values({
          ...scope,
          draftId: id,
          prospectId: draft.prospectId,
          contextId: draft.contextId,
          jobId: job.id,
          fingerprint,
          payload: { membershipId, version },
        });
        await tx
          .insert(usage)
          .values({ ...scope, jobId: job.id, kind: "generation" });
        await tx.insert(receipts).values({
          ...scope,
          operation: "generate",
          requestKey: key,
          bodyDigest,
          resourceKind: "job",
          resourceId: job.id,
        });
        return job.id;
      }),
    status: (jobId: string) =>
      run(async (tx) => {
        const [job] = await tx
          .select({ state: jobs.state })
          .from(jobs)
          .where(
            and(
              eq(jobs.workspaceId, workspaceId),
              eq(jobs.actorId, actor.userId),
              eq(jobs.id, jobId),
              eq(jobs.kind, "generation"),
            ),
          );
        if (!job) throw notFound();
        return job.state;
      }),
    cancel: (jobId: string) =>
      run(async (tx) => {
        const [job] = await tx
          .select()
          .from(jobs)
          .where(
            and(
              eq(jobs.workspaceId, workspaceId),
              eq(jobs.id, jobId),
              eq(jobs.actorId, actor.userId),
              eq(jobs.kind, "generation"),
            ),
          )
          .for("update");
        if (!job) throw notFound();
        if (job.state === "queued" || job.state === "running")
          await finish(tx, billing, job, "cancelled");
      }),
    select: (id: string, version: number, revisionId: string) =>
      run(async (tx) => {
        const view = await current(tx, id, version);
        const revision = view.choices.find((c) => c.id === revisionId);
        if (!revision) throw notFound();
        return choose(tx, view, revision);
      }),
    edit: (id: string, version: number, slot: Slot, raw: string) =>
      run(async (tx) => {
        const view = await current(tx, id, version);
        if (!slotsForMode(view.draft.mode).includes(slot)) throw conflict();
        const text = savedTextSchema.parse(raw);
        const revisionId = await insertRevision(
          tx,
          scope,
          id,
          slot,
          text,
          "edited",
        );
        const revision = (await load(tx, id)).choices.find(
          (c) => c.id === revisionId,
        );
        if (!revision) throw conflict();
        return choose(tx, view, revision);
      }),
    validate: (id: string, version: number, slot: Slot) =>
      run(async (tx) => {
        slotSchema.parse(slot);
        const { draft, context, checks } = await current(tx, id, version);
        if (checks[slot]) return checks[slot];
        const identity = validationIdentity(
          draft,
          context,
          slot,
          fixture.version,
        );
        const text = draft.selected[slot]?.text;
        if (!text || structuralFindings(text, slot).length)
          throw conflict("Fix message structure first.");
        const {
          id: validationId,
          result,
          blocked,
        } = await localReview(tx, scope, providerContext(context), fixture, {
          draftId: id,
          slot,
          text,
          preceding: precedingRevisions(draft, slot).map((r) => r.text),
        });
        assertReviewReferences(context, result);
        const check = validationResultSchema.parse({
          id: validationId,
          identity,
          status: blocked ? "block" : "pass",
          findings: result.findings,
          mappings: result.mappings,
        });
        await tx.insert(validations).values({
          ...scope,
          id: check.id,
          prospectId: draft.prospectId,
          draftId: id,
          slot,
          contextId: context.id,
          revisionId: identity.textRevisionId,
          identity,
          identityDigest: digest(canonicalValidationIdentity(identity)),
          status: check.status,
          result: check,
        });
        return check;
      }),
    accept: (
      id: string,
      version: number,
      slot: Slot,
      validationId: string,
      acknowledged: string[],
    ) =>
      run(async (tx) => {
        slotSchema.parse(slot);
        const { draft, context, checks } = await current(tx, id, version);
        const check = checks[slot];
        if (!check || check.id !== validationId || draft.acceptances[slot])
          throw conflict();
        const accepted = acceptRevision(
          draft,
          context,
          slot,
          fixture.version,
          check,
          acknowledged,
          randomUUID(),
          version,
        ).acceptances[slot];
        if (!accepted) throw conflict();
        await advanceDraft(tx, draft);
        await tx.insert(acceptances).values({
          ...scope,
          ...accepted,
          draftId: id,
          contextId: context.id,
          prospectId: draft.prospectId,
          revisionId: accepted.identity.textRevisionId,
          slot,
          acknowledgedWarningIds: [...accepted.acknowledgedWarningIds],
        });
        return load(tx, id);
      }),
    export: (id: string, version: number, step?: Slot) =>
      run(async (tx) => {
        const { draft, context, checks } = await current(tx, id, version);
        return exportText(
          draft,
          context,
          fixture.version,
          checks,
          step
            ? "step"
            : draft.mode === "connection_request"
              ? "selected_note"
              : "sequence",
          step,
        );
      }),
  };
}
export type StudioActions = ReturnType<typeof createOutboundStudio>;
