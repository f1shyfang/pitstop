import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { conflict, notFound } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import type {
  Brief,
  Conflict,
  Context,
  Draft,
  Fact,
  Prospect,
  Slot,
  TextRevision,
  ValidationResult,
} from "../domain/model";
import {
  canonicalValidationIdentity,
  detectStructuredConflicts,
  validationIdentity,
} from "../domain/policies";
import {
  acceptanceSchema,
  contextSchema,
  draftSchema,
  textRevisionSchema,
  validationResultSchema,
} from "../domain/schemas";
import {
  outboundAcceptances as acceptances,
  outboundBriefRevisions as briefRevisions,
  outboundBriefs as briefs,
  outboundCandidates as candidates,
  outboundContextConflicts as conflictsFound,
  outboundContexts as contexts,
  outboundDrafts as drafts,
  outboundJobs as jobs,
  outboundProspectRevisions as prospectRevisions,
  outboundProspects as prospects,
  outboundTextRevisions as revisions,
  outboundSelections as selections,
  outboundValidations as validations,
} from "./schema";

export type Scope = { workspaceId: string; actorId: string };
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export async function createContext(
  tx: AppTx,
  scope: Scope,
  brief: Brief,
  prospect: Prospect,
  reviewerVersion: string,
  previous?: Context,
) {
  // The workspace lock serializes revisions. Each proposal records immutable
  // inputs without changing the context selected by an existing draft.
  const [b] = previous
    ? await tx
        .update(briefs)
        .set({ version: sql`${briefs.version}+1` })
        .where(
          and(
            eq(briefs.workspaceId, scope.workspaceId),
            inArray(
              briefs.id,
              tx
                .select({ id: briefRevisions.briefId })
                .from(briefRevisions)
                .where(
                  and(
                    eq(briefRevisions.workspaceId, scope.workspaceId),
                    eq(briefRevisions.id, previous.briefRevisionId),
                  ),
                ),
            ),
          ),
        )
        .returning()
    : await tx.insert(briefs).values(scope).returning();
  const [p] = previous
    ? await tx
        .update(prospects)
        .set({ version: sql`${prospects.version}+1` })
        .where(
          and(
            eq(prospects.workspaceId, scope.workspaceId),
            eq(prospects.id, previous.prospectId),
          ),
        )
        .returning()
    : await tx.insert(prospects).values(scope).returning();
  if (!b || !p) throw notFound();
  const [br] = await tx
    .insert(briefRevisions)
    .values({ ...scope, briefId: b.id, version: b.version, snapshot: brief })
    .returning();
  const [pr] = await tx
    .insert(prospectRevisions)
    .values({
      ...scope,
      prospectId: p.id,
      version: p.version,
      snapshot: prospect,
    })
    .returning();
  const fields = {
    sender: brief.sender,
    offer: brief.offer,
    audience: brief.audience,
    cta: brief.cta,
    tone: brief.tone,
    recipient_name: prospect.name,
    recipient_role: prospect.role,
    recipient_company: prospect.company,
  };
  const explicit: Fact[] = Object.entries(fields)
    .filter(([, text]) => text.trim())
    .map(([attribute, text]) => ({
      id: randomUUID(),
      subject: "manual",
      attribute,
      text,
      classification: "confirmed",
    }));
  const facts = [...explicit, ...brief.facts, ...prospect.facts];
  const conflicts = detectStructuredConflicts(facts);
  return contextSchema.parse({
    id: randomUUID(),
    workspaceId: scope.workspaceId,
    prospectId: p.id,
    parentContextId: previous?.id,
    briefRevisionId: br.id,
    prospectRevisionId: pr.id,
    briefSnapshot: brief,
    prospectSnapshot: prospect,
    facts,
    conflicts,
    requiredFactIds: explicit.map((f) => f.id),
    fieldBindings: Object.fromEntries(explicit.map((f) => [f.attribute, f.id])),
    status: conflicts.length ? "blocked" : "pending",
    reviewVersion: 1,
    reviewerVersion,
    confirmedReviewVersion: null,
  });
}

export async function readContext(
  tx: AppTx,
  workspaceId: string,
  id: string,
): Promise<Context> {
  const [row] = await tx
    .select()
    .from(contexts)
    .where(and(eq(contexts.workspaceId, workspaceId), eq(contexts.id, id)));
  if (!row) throw notFound();
  const value = contextSchema.parse(row.snapshot);
  if (
    value.id !== row.id ||
    value.workspaceId !== workspaceId ||
    value.prospectId !== row.prospectId ||
    value.briefRevisionId !== row.briefRevisionId ||
    value.prospectRevisionId !== row.prospectRevisionId ||
    value.reviewVersion !== row.reviewVersion ||
    value.confirmedReviewVersion !== row.confirmedReviewVersion ||
    value.status !== row.status
  )
    throw conflict("Context changed.");
  // A late contradiction blocks the original context without rewriting
  // the confirmed snapshot used for previous generations.
  const late = await tx
    .select({
      id: conflictsFound.id,
      factIds: conflictsFound.factIds,
      reason: conflictsFound.reason,
    })
    .from(conflictsFound)
    .where(
      and(
        eq(conflictsFound.workspaceId, workspaceId),
        eq(conflictsFound.contextId, id),
      ),
    )
    .orderBy(conflictsFound.id);
  return late.length
    ? contextSchema.parse({
        ...value,
        status: "blocked",
        confirmedReviewVersion: null,
        conflicts: late,
      })
    : value;
}

export async function blockContext(
  tx: AppTx,
  scope: Scope,
  context: Context,
  conflicts: readonly Conflict[],
) {
  if (!conflicts.length) return;
  await tx.insert(conflictsFound).values(
    conflicts.map((c) => ({
      ...scope,
      contextId: context.id,
      reviewVersion: context.reviewVersion,
      prospectId: context.prospectId,
      factIds: [...c.factIds],
      reason: c.reason,
    })),
  );
  await tx
    .update(acceptances)
    .set({ active: false, invalidatedAt: new Date() })
    .where(
      and(
        eq(acceptances.workspaceId, scope.workspaceId),
        eq(acceptances.contextId, context.id),
        eq(acceptances.active, true),
      ),
    );
}

export async function savedDrafts(
  tx: AppTx,
  workspaceId: string,
  offset: number,
) {
  const rows = await tx
    .select({ id: drafts.id, mode: drafts.mode, snapshot: contexts.snapshot })
    .from(drafts)
    .innerJoin(
      contexts,
      and(
        eq(contexts.workspaceId, drafts.workspaceId),
        eq(contexts.id, drafts.contextId),
      ),
    )
    .where(eq(drafts.workspaceId, workspaceId))
    .orderBy(desc(drafts.createdAt), desc(drafts.id))
    .limit(26)
    .offset(offset);
  return {
    offset,
    more: rows.length > 25,
    items: rows.slice(0, 25).map(({ id, mode, snapshot }) => ({
      id,
      mode,
      recipient: snapshot.prospectSnapshot.name,
    })),
  };
}

export async function latestGeneration(
  tx: AppTx,
  scope: Scope,
  draftId: string,
) {
  const [job] = await tx
    .select({ id: jobs.id, state: jobs.state })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, scope.workspaceId),
        eq(jobs.actorId, scope.actorId),
        eq(jobs.draftId, draftId),
        eq(jobs.kind, "generation"),
      ),
    )
    .orderBy(
      desc(inArray(jobs.state, ["queued", "running", "settling"])),
      desc(jobs.createdAt),
      desc(jobs.id),
    )
    .limit(1);
  return job;
}

// The caller holds the workspace lock. Read selection, acceptance and the
// current validator's exact text/dependency identity on every operation.
export async function readDraft(
  tx: AppTx,
  workspaceId: string,
  id: string,
  validator: string,
) {
  const [row] = await tx
    .select()
    .from(drafts)
    .where(and(eq(drafts.workspaceId, workspaceId), eq(drafts.id, id)));
  if (!row) throw notFound();
  const context = await readContext(tx, workspaceId, row.contextId);
  if (context.reviewerVersion !== validator)
    throw conflict("Context needs review.");
  const history = await tx
    .select()
    .from(revisions)
    .where(
      and(eq(revisions.workspaceId, workspaceId), eq(revisions.draftId, id)),
    )
    .orderBy(revisions.createdAt, revisions.id);
  const choices = history.map(({ id, candidateId, draftId, slot, text }) =>
    textRevisionSchema.parse({ id, candidateId, draftId, slot, text }),
  );
  const generatedIds = history
    .filter((r) => r.provenance === "generated")
    .map((r) => r.id);
  const selected: Partial<Record<Slot, TextRevision>> = {};
  for (const s of await tx
    .select()
    .from(selections)
    .where(
      and(eq(selections.workspaceId, workspaceId), eq(selections.draftId, id)),
    )) {
    const revision = choices.find(
      (c) => c.id === s.revisionId && c.slot === s.slot,
    );
    if (!revision) throw conflict();
    selected[revision.slot] = revision;
  }
  const active = await tx
    .select()
    .from(acceptances)
    .where(
      and(
        eq(acceptances.workspaceId, workspaceId),
        eq(acceptances.draftId, id),
        eq(acceptances.active, true),
      ),
    );
  const draft: Draft = draftSchema.parse({
    id,
    workspaceId,
    prospectId: row.prospectId,
    mode: row.mode,
    version: row.version,
    contextId: row.contextId,
    contextEpoch: row.contextEpoch,
    selected,
    acceptances: Object.fromEntries(
      active.map(
        ({ id, slot, identity, validationId, acknowledgedWarningIds }) => [
          slot,
          acceptanceSchema.parse({
            id,
            identity,
            validationId,
            acknowledgedWarningIds,
          }),
        ],
      ),
    ),
  });
  const checks: Partial<Record<Slot, ValidationResult>> = {};
  if (context.status !== "clear")
    return { draft, context, choices, checks, generatedIds };
  for (const revision of Object.values(selected)) {
    const slot = revision.slot;
    if (
      (slot === "follow_up_1" && !selected.initial) ||
      (slot === "follow_up_2" && (!selected.initial || !selected.follow_up_1))
    )
      continue;
    const key = canonicalValidationIdentity(
      validationIdentity(draft, context, slot, validator),
    );
    const [check] = await tx
      .select()
      .from(validations)
      .where(
        and(
          eq(validations.workspaceId, workspaceId),
          eq(validations.identityDigest, digest(key)),
        ),
      );
    if (check) {
      const result = validationResultSchema.parse(check.result);
      if (
        result.id !== check.id ||
        result.status !== check.status ||
        canonicalValidationIdentity(result.identity) !== key
      )
        throw conflict();
      checks[slot] = result;
    }
  }
  return { draft, context, choices, checks, generatedIds };
}
export type StudioDraft = Awaited<ReturnType<typeof readDraft>>;

export async function insertRevision(
  tx: AppTx,
  scope: Scope,
  draftId: string,
  slot: Slot,
  text: string,
  provenance: "generated" | "edited",
) {
  const [candidate] = await tx
    .insert(candidates)
    .values({ ...scope, draftId, slot })
    .returning();
  const [row] = await tx
    .insert(revisions)
    .values({
      ...scope,
      draftId,
      slot,
      candidateId: candidate.id,
      text,
      codePointCount: [...text].length,
      provenance,
    })
    .returning();
  return row.id;
}

export async function advanceDraft(tx: AppTx, draft: Draft) {
  const [updated] = await tx
    .update(drafts)
    .set({ version: draft.version + 1 })
    .where(
      and(
        eq(drafts.workspaceId, draft.workspaceId),
        eq(drafts.id, draft.id),
        eq(drafts.version, draft.version),
      ),
    )
    .returning();
  if (!updated) throw conflict();
}
