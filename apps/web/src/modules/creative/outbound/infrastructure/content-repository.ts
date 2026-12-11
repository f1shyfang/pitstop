import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  Acceptance,
  Brief,
  Context,
  Draft,
  Fact,
  Mode,
  Prospect,
  Resolution,
  Slot,
  TextRevision,
  ValidationIdentity,
  ValidationResult,
} from "../domain/model";
import {
  acceptRevision,
  adoptContext as adoptContextPolicy,
  canonicalValidationIdentity,
  confirmContext as confirmContextPolicy,
  detectStructuredConflicts,
  resolveContext as resolveContextPolicy,
  selectRevision as selectRevisionPolicy,
  slotsForMode,
} from "../domain/policies";
import {
  acceptanceSchema,
  briefSchema,
  contextReviewIdentitySchema,
  contextSchema,
  draftSchema,
  factsSchema,
  modeSchema,
  pageCursorSchema,
  prospectSchema,
  savedTextSchema,
  slotSchema,
  textRevisionSchema,
  validationIdentitySchema,
  validationResultSchema,
} from "../domain/schemas";
import {
  outboundAcceptances,
  outboundBriefRevisions,
  outboundCandidates,
  outboundContextConflicts,
  outboundContexts,
  outboundDeletionBoundaries,
  outboundDrafts,
  outboundJobs,
  outboundProspectRevisions,
  outboundReceipts,
  outboundSelections,
  outboundTextRevisions,
  outboundValidations,
} from "./schema";

type Receipt = (
  operation: string,
  requestKey: string,
  body: unknown,
  create: () => Promise<{ id: string; kind: string }>,
) => Promise<{ id: string; kind: string; replayed: boolean }>;

function parse<T>(
  schema: {
    safeParse(value: unknown): { success: true; data: T } | { success: false };
  },
  value: unknown,
  label: string,
): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new IdentityError("INTERNAL_ERROR", `Saved ${label} is unavailable.`);
  return result.data;
}

function validationDigest(identity: ValidationIdentity): string {
  return createHash("sha256")
    .update(canonicalValidationIdentity(identity))
    .digest("hex");
}

function contextDigest(context: Context): string {
  return createHash("sha256").update(JSON.stringify(context)).digest("hex");
}

export type OutboundPageCursor = Readonly<{ createdAt: Date; id: string }>;
export function decodeOutboundCursor(
  value?: string,
): OutboundPageCursor | undefined {
  if (!value) return undefined;
  try {
    if (value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value))
      throw new Error();
    const parsed = pageCursorSchema.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
    return { createdAt: new Date(parsed.createdAt), id: parsed.id };
  } catch {
    throw new IdentityError("VALIDATION_ERROR", "Page cursor is invalid.");
  }
}
export function encodeOutboundCursor(createdAt: Date, id: string): string {
  return Buffer.from(
    JSON.stringify({ createdAt: createdAt.toISOString(), id }),
  ).toString("base64url");
}

function fieldFact(text: string, subject: string): Fact | undefined {
  if (!text) return undefined;
  return {
    id: randomUUID(),
    subject,
    text,
    classification: "confirmed",
  };
}

export function outboundContentRepository(
  tx: AppTx,
  context: WorkspaceContext,
  receiptOverride?: Receipt,
) {
  const workspaceId = context.workspaceId;
  const actorId = context.actor.userId;
  const scope = { workspaceId, actorId };
  const canonical = (value: unknown): string => {
    if (value === null || typeof value !== "object")
      return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(",")}}`;
  };
  const receipt: Receipt =
    receiptOverride ??
    (async (operation, requestKey, body, create) => {
      const bodyDigest = createHash("sha256")
        .update(canonical(body))
        .digest("hex");
      const [existing] = await tx
        .select()
        .from(outboundReceipts)
        .where(
          and(
            eq(outboundReceipts.workspaceId, workspaceId),
            eq(outboundReceipts.actorId, actorId),
            eq(outboundReceipts.operation, operation),
            eq(outboundReceipts.requestKey, requestKey),
          ),
        )
        .limit(1);
      if (existing) {
        if (existing.bodyDigest !== bodyDigest)
          throw conflict("This request key was used for different input.");
        return {
          id: existing.resourceId,
          kind: existing.resourceKind,
          replayed: true,
        };
      }
      const resource = await create();
      await tx.insert(outboundReceipts).values({
        ...scope,
        operation,
        requestKey,
        bodyDigest,
        resourceId: resource.id,
        resourceKind: resource.kind,
      });
      return { ...resource, replayed: false };
    });

  async function readBriefRevision(id: string) {
    const [row] = await tx
      .select()
      .from(outboundBriefRevisions)
      .where(
        and(
          eq(outboundBriefRevisions.workspaceId, workspaceId),
          eq(outboundBriefRevisions.id, id),
        ),
      )
      .limit(1);
    if (!row) throw notFound();
    return {
      ...row,
      snapshot: parse(briefSchema, row.snapshot, "brief revision"),
    };
  }

  async function readProspectRevision(id: string) {
    const [row] = await tx
      .select()
      .from(outboundProspectRevisions)
      .where(
        and(
          eq(outboundProspectRevisions.workspaceId, workspaceId),
          eq(outboundProspectRevisions.id, id),
        ),
      )
      .limit(1);
    if (!row) throw notFound();
    return {
      ...row,
      snapshot: parse(prospectSchema, row.snapshot, "prospect revision"),
    };
  }

  async function readContext(id: string): Promise<Context> {
    const [row] = await tx
      .select()
      .from(outboundContexts)
      .where(
        and(
          eq(outboundContexts.workspaceId, workspaceId),
          eq(outboundContexts.id, id),
        ),
      )
      .limit(1);
    if (!row) throw notFound();
    const snapshot = parse(contextSchema, row.snapshot, "context");
    if (
      snapshot.workspaceId !== workspaceId ||
      snapshot.id !== row.id ||
      snapshot.prospectId !== row.prospectId ||
      snapshot.reviewVersion !== row.reviewVersion ||
      snapshot.status !== row.status ||
      snapshot.confirmedReviewVersion !== row.confirmedReviewVersion
    )
      throw new IdentityError(
        "INTERNAL_ERROR",
        "Saved context is unavailable.",
      );
    return snapshot;
  }

  async function readDraft(id: string): Promise<Draft> {
    const [row] = await tx
      .select()
      .from(outboundDrafts)
      .where(
        and(
          eq(outboundDrafts.workspaceId, workspaceId),
          eq(outboundDrafts.id, id),
        ),
      )
      .limit(1);
    if (!row) throw notFound();
    const mode = parse(modeSchema, row.mode, "draft");
    const selected: Partial<Record<Slot, TextRevision>> = {};
    const selections = await tx
      .select()
      .from(outboundSelections)
      .where(
        and(
          eq(outboundSelections.workspaceId, workspaceId),
          eq(outboundSelections.draftId, id),
        ),
      );
    for (const selection of selections) {
      const [revision] = await tx
        .select()
        .from(outboundTextRevisions)
        .where(
          and(
            eq(outboundTextRevisions.workspaceId, workspaceId),
            eq(outboundTextRevisions.id, selection.revisionId),
          ),
        )
        .limit(1);
      if (!revision)
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Saved draft is unavailable.",
        );
      const parsedRevision = parse(
        textRevisionSchema,
        {
          id: revision.id,
          candidateId: revision.candidateId,
          draftId: revision.draftId,
          slot: revision.slot,
          text: revision.text,
        },
        "text revision",
      );
      selected[parsedRevision.slot] = parsedRevision;
    }
    const acceptances: Partial<Record<Slot, Acceptance>> = {};
    const acceptanceRows = await tx
      .select()
      .from(outboundAcceptances)
      .where(
        and(
          eq(outboundAcceptances.workspaceId, workspaceId),
          eq(outboundAcceptances.draftId, id),
          eq(outboundAcceptances.active, true),
        ),
      );
    for (const accepted of acceptanceRows) {
      const parsedAcceptance = parse(
        acceptanceSchema,
        {
          id: accepted.id,
          identity: accepted.identity,
          validationId: accepted.validationId,
          acknowledgedWarningIds: accepted.acknowledgedWarningIds,
        },
        "acceptance",
      );
      if (acceptances[parsedAcceptance.identity.slot])
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Saved draft is unavailable.",
        );
      acceptances[parsedAcceptance.identity.slot] = parsedAcceptance;
    }
    return parse(
      draftSchema,
      {
        id: row.id,
        workspaceId,
        prospectId: row.prospectId,
        mode,
        version: row.version,
        contextId: row.contextId,
        contextEpoch: row.contextEpoch,
        selected,
        acceptances,
      },
      "draft",
    );
  }

  async function writeContext(
    snapshot: Context,
    digest = contextDigest(snapshot),
  ) {
    const value = parse(contextSchema, snapshot, "context");
    await tx.insert(outboundContexts).values({
      ...scope,
      id: value.id,
      prospectId: value.prospectId,
      prospectRevisionId: value.prospectRevisionId,
      briefRevisionId: value.briefRevisionId,
      snapshot: value,
      digest,
      reviewVersion: value.reviewVersion,
      status: value.status,
      confirmedReviewVersion: value.confirmedReviewVersion,
    });
    if (value.conflicts.length)
      await tx.insert(outboundContextConflicts).values(
        value.conflicts.map((item) => ({
          ...scope,
          prospectId: value.prospectId,
          contextId: value.id,
          reviewVersion: value.reviewVersion,
          factIds: item.factIds,
          reason: item.reason,
        })),
      );
    return value;
  }

  async function deactivateAcceptances(
    draftId: string,
    slots: readonly Slot[],
  ) {
    if (!slots.length) return;
    await tx
      .update(outboundAcceptances)
      .set({ active: false, invalidatedAt: new Date() })
      .where(
        and(
          eq(outboundAcceptances.workspaceId, workspaceId),
          eq(outboundAcceptances.draftId, draftId),
          eq(outboundAcceptances.active, true),
          inArray(outboundAcceptances.slot, [...slots]),
        ),
      );
  }

  async function commitDraftVersion(
    id: string,
    expectedVersion: number,
    set: Record<string, unknown>,
  ) {
    const [updated] = await tx
      .update(outboundDrafts)
      .set({ ...set, version: expectedVersion + 1 })
      .where(
        and(
          eq(outboundDrafts.workspaceId, workspaceId),
          eq(outboundDrafts.id, id),
          eq(outboundDrafts.version, expectedVersion),
        ),
      )
      .returning({ id: outboundDrafts.id });
    if (!updated) {
      await readDraft(id);
      throw conflict();
    }
  }

  async function upsertSelection(draftId: string, revision: TextRevision) {
    await tx
      .insert(outboundSelections)
      .values({
        ...scope,
        draftId,
        slot: revision.slot,
        revisionId: revision.id,
      })
      .onConflictDoUpdate({
        target: [
          outboundSelections.workspaceId,
          outboundSelections.draftId,
          outboundSelections.slot,
        ],
        set: { revisionId: revision.id, actorId },
      });
  }

  async function readValidation(
    identity: ValidationIdentity,
  ): Promise<ValidationResult | null> {
    const parsedIdentity = parse(
      validationIdentitySchema,
      identity,
      "validation identity",
    );
    if (parsedIdentity.workspaceId !== workspaceId) throw notFound();
    const [row] = await tx
      .select()
      .from(outboundValidations)
      .where(
        and(
          eq(outboundValidations.workspaceId, workspaceId),
          eq(
            outboundValidations.identityDigest,
            validationDigest(parsedIdentity),
          ),
        ),
      )
      .limit(1);
    if (!row?.result) return null;
    const result = parse(validationResultSchema, row.result, "validation");
    if (
      result.id !== row.id ||
      canonicalValidationIdentity(result.identity) !==
        canonicalValidationIdentity(parsedIdentity)
    )
      throw new IdentityError(
        "INTERNAL_ERROR",
        "Saved validation is unavailable.",
      );
    return result;
  }

  async function readValidationById(id: string) {
    const [row] = await tx
      .select()
      .from(outboundValidations)
      .where(
        and(
          eq(outboundValidations.workspaceId, workspaceId),
          eq(outboundValidations.id, id),
        ),
      )
      .limit(1);
    if (!row) throw notFound();
    if (row.draftId === null) {
      const identity = parse(
        contextReviewIdentitySchema,
        row.identity,
        "context review",
      );
      return {
        id: row.id,
        kind: "context_review" as const,
        status: row.status,
        identity,
        context: await readContext(identity.contextId),
      };
    }
    const identity = parse(
      validationIdentitySchema,
      row.identity,
      "validation identity",
    );
    const result = row.result
      ? parse(validationResultSchema, row.result, "validation")
      : null;
    if (
      result &&
      (result.id !== row.id ||
        canonicalValidationIdentity(result.identity) !==
          canonicalValidationIdentity(identity))
    )
      throw new IdentityError(
        "INTERNAL_ERROR",
        "Saved validation is unavailable.",
      );
    return {
      id: row.id,
      kind: "validation" as const,
      status: row.status,
      identity,
      result,
    };
  }

  return {
    async createContext(input: {
      requestKey: string;
      briefRevisionId: string;
      prospectRevisionId: string;
      reviewerVersion: string;
    }) {
      const briefRevision = await readBriefRevision(input.briefRevisionId);
      const prospectRevision = await readProspectRevision(
        input.prospectRevisionId,
      );
      const brief = briefRevision.snapshot as Brief;
      const prospect = prospectRevision.snapshot as Prospect;
      const fields: readonly [
        keyof Context["fieldBindings"],
        string,
        boolean,
      ][] = [
        ["sender", brief.sender, true],
        ["offer", brief.offer, true],
        ["audience", brief.audience, false],
        ["cta", brief.cta, true],
        ["tone", brief.tone, false],
        ["recipient_name", prospect.name, true],
        ["recipient_role", prospect.role, Boolean(prospect.role)],
        ["recipient_company", prospect.company, Boolean(prospect.company)],
      ];
      const fieldFacts = new Map<keyof Context["fieldBindings"], Fact>();
      for (const [field, text] of fields) {
        const fact = fieldFact(text, field);
        if (fact) fieldFacts.set(field, fact);
      }
      const facts = [...brief.facts, ...prospect.facts, ...fieldFacts.values()];
      const parsedFacts = parse(factsSchema, facts, "context facts");
      const fieldBindings = Object.fromEntries(
        [...fieldFacts].map(([key, fact]) => [key, fact.id]),
      );
      const requiredFactIds = fields
        .filter(([, , required]) => required)
        .filter(
          ([field]) =>
            field !== "recipient_role" && field !== "recipient_company",
        )
        .map(([field]) => fieldFacts.get(field)?.id)
        .filter((id): id is string => Boolean(id));
      const recipientContext =
        fieldFacts.get("recipient_role") ?? fieldFacts.get("recipient_company");
      if (recipientContext) requiredFactIds.push(recipientContext.id);
      const conflicts = detectStructuredConflicts(parsedFacts);
      const provisional: Context = {
        id: randomUUID(),
        workspaceId,
        prospectId: prospectRevision.prospectId,
        briefRevisionId: input.briefRevisionId,
        prospectRevisionId: input.prospectRevisionId,
        briefSnapshot: brief,
        prospectSnapshot: prospect,
        requiredFactIds,
        fieldBindings,
        reviewVersion: 1,
        reviewerVersion: input.reviewerVersion,
        status: conflicts.length ? "blocked" : "pending",
        confirmedReviewVersion: null,
        facts: parsedFacts,
        conflicts,
      };
      const result = await receipt(
        "context.create",
        input.requestKey,
        input,
        async () => {
          const saved = await writeContext(provisional);
          return { id: saved.id, kind: "context" };
        },
      );
      return { ...(await readContext(result.id)), replayed: result.replayed };
    },

    readContext,

    async resolveContext(
      id: string,
      expectedReviewVersion: number,
      resolutions: readonly Resolution[],
      requestKey?: string,
    ) {
      const body = { id, expectedReviewVersion, resolutions };
      const create = async () => {
        const current = await readContext(id);
        if (
          current.reviewVersion !== expectedReviewVersion ||
          current.status !== "blocked"
        )
          throw conflict("Context review changed. Reload before resolving it.");
        let next: Context;
        try {
          next = resolveContextPolicy(current, resolutions, randomUUID());
        } catch {
          throw new IdentityError(
            "VALIDATION_ERROR",
            "Resolve each current conflict using its listed statements.",
          );
        }
        const saved = await writeContext(next);
        await tx
          .update(outboundContextConflicts)
          .set({ resolvedContextId: saved.id })
          .where(
            and(
              eq(outboundContextConflicts.workspaceId, workspaceId),
              eq(outboundContextConflicts.contextId, id),
              eq(outboundContextConflicts.reviewVersion, expectedReviewVersion),
            ),
          );
        return saved;
      };
      if (!requestKey) return { ...(await create()), replayed: false };
      const result = await receipt(
        "context.resolve",
        requestKey,
        body,
        async () => {
          const saved = await create();
          return { id: saved.id, kind: "context" };
        },
      );
      return { ...(await readContext(result.id)), replayed: result.replayed };
    },

    async confirmContext(id: string, expectedReviewVersion: number) {
      const current = await readContext(id);
      let confirmed: Context;
      try {
        confirmed = confirmContextPolicy(current, expectedReviewVersion);
      } catch {
        throw conflict(
          "Only the current, complete, clear context can be confirmed.",
        );
      }
      const [updated] = await tx
        .update(outboundContexts)
        .set({
          snapshot: confirmed,
          confirmedReviewVersion: expectedReviewVersion,
        })
        .where(
          and(
            eq(outboundContexts.workspaceId, workspaceId),
            eq(outboundContexts.id, id),
            eq(outboundContexts.reviewVersion, expectedReviewVersion),
            eq(outboundContexts.status, "clear"),
          ),
        )
        .returning({ id: outboundContexts.id });
      if (!updated) throw conflict();
      return confirmed;
    },

    async createDraft(requestKey: string, contextId: string, mode: Mode) {
      const contextSnapshot = await readContext(contextId);
      parse(modeSchema, mode, "draft mode");
      if (
        contextSnapshot.status !== "clear" ||
        contextSnapshot.confirmedReviewVersion !== contextSnapshot.reviewVersion
      )
        throw conflict("Confirm the current context before creating a draft.");
      const result = await receipt(
        "draft.create",
        requestKey,
        { contextId, mode },
        async () => {
          const id = randomUUID();
          await tx.insert(outboundDrafts).values({
            ...scope,
            id,
            prospectId: contextSnapshot.prospectId,
            contextId,
            mode,
          });
          return { id, kind: "draft" };
        },
      );
      return { ...(await readDraft(result.id)), replayed: result.replayed };
    },

    readDraft,

    async listDrafts(options: { cursor?: string; limit?: number } = {}) {
      const limit = options.limit ?? 20;
      if (!Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Draft page size is invalid.",
        );
      const cursor = decodeOutboundCursor(options.cursor);
      const rows = await tx
        .select({ id: outboundDrafts.id, createdAt: outboundDrafts.createdAt })
        .from(outboundDrafts)
        .where(
          and(
            eq(outboundDrafts.workspaceId, workspaceId),
            cursor
              ? or(
                  lt(outboundDrafts.createdAt, cursor.createdAt),
                  and(
                    eq(outboundDrafts.createdAt, cursor.createdAt),
                    lt(outboundDrafts.id, cursor.id),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(desc(outboundDrafts.createdAt), desc(outboundDrafts.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        items: await Promise.all(page.map((row) => readDraft(row.id))),
        nextCursor:
          rows.length > limit
            ? encodeOutboundCursor(
                page.at(-1)?.createdAt as Date,
                page.at(-1)?.id as string,
              )
            : null,
      };
    },

    async adoptContext(
      draftId: string,
      contextId: string,
      expectedVersion: number,
    ) {
      const [draft, nextContext] = await Promise.all([
        readDraft(draftId),
        readContext(contextId),
      ]);
      let transitioned: Draft;
      try {
        transitioned = adoptContextPolicy(draft, nextContext, expectedVersion);
      } catch {
        throw conflict(
          "Draft or context changed. Review the current state and try again.",
        );
      }
      await commitDraftVersion(draftId, expectedVersion, {
        contextId,
        contextEpoch: transitioned.contextEpoch,
      });
      await deactivateAcceptances(draftId, slotsForMode(draft.mode));
      return readDraft(draftId);
    },

    async saveTextRevision(
      draftId: string,
      slot: Slot,
      text: string,
      expectedVersion: number,
      candidateId?: string,
    ) {
      const normalized = parse(savedTextSchema, text, "text");
      parse(slotSchema, slot, "slot");
      const draft = await readDraft(draftId);
      if (!slotsForMode(draft.mode).includes(slot))
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Slot does not belong to this draft mode.",
        );
      if (draft.version !== expectedVersion) throw conflict();
      const chosenCandidateId = candidateId ?? randomUUID();
      if (candidateId) {
        const [candidate] = await tx
          .select({ id: outboundCandidates.id })
          .from(outboundCandidates)
          .where(
            and(
              eq(outboundCandidates.workspaceId, workspaceId),
              eq(outboundCandidates.id, candidateId),
              eq(outboundCandidates.draftId, draftId),
              eq(outboundCandidates.slot, slot),
            ),
          )
          .limit(1);
        if (!candidate) throw notFound();
      }
      const revision: TextRevision = {
        id: randomUUID(),
        candidateId: chosenCandidateId,
        draftId,
        slot,
        text: normalized,
      };
      const _next = selectRevisionPolicy(draft, revision, expectedVersion);
      await commitDraftVersion(draftId, expectedVersion, {});
      if (!candidateId)
        await tx
          .insert(outboundCandidates)
          .values({ ...scope, id: chosenCandidateId, draftId, slot });
      await tx.insert(outboundTextRevisions).values({
        ...scope,
        id: revision.id,
        draftId,
        candidateId: chosenCandidateId,
        slot,
        text: normalized,
        codePointCount: [...normalized].length,
        provenance: "edited",
      });
      await upsertSelection(draftId, revision);
      await deactivateAcceptances(
        draftId,
        slotsForMode(draft.mode).slice(slotsForMode(draft.mode).indexOf(slot)),
      );
      return { draft: await readDraft(draftId), revision };
    },

    async selectTextRevision(
      draftId: string,
      revisionId: string,
      expectedVersion: number,
      expectedSlot?: Slot,
    ) {
      const draft = await readDraft(draftId);
      if (draft.version !== expectedVersion) throw conflict();
      const [row] = await tx
        .select()
        .from(outboundTextRevisions)
        .where(
          and(
            eq(outboundTextRevisions.workspaceId, workspaceId),
            eq(outboundTextRevisions.draftId, draftId),
            eq(outboundTextRevisions.id, revisionId),
          ),
        )
        .limit(1);
      if (!row) throw notFound();
      const revision = parse(
        textRevisionSchema,
        {
          id: row.id,
          candidateId: row.candidateId,
          draftId: row.draftId,
          slot: row.slot,
          text: row.text,
        },
        "text revision",
      );
      if (expectedSlot && revision.slot !== expectedSlot)
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Revision does not belong to this slot.",
        );
      if (draft.selected[revision.slot]?.id === revision.id) return draft;
      let next: Draft;
      try {
        next = selectRevisionPolicy(draft, revision, expectedVersion);
      } catch {
        throw conflict("Revision is stale or belongs to another draft.");
      }
      await commitDraftVersion(draftId, expectedVersion, {});
      await upsertSelection(draftId, revision);
      await deactivateAcceptances(
        draftId,
        slotsForMode(next.mode).slice(
          slotsForMode(next.mode).indexOf(revision.slot),
        ),
      );
      return readDraft(draftId);
    },

    async listHistory(
      draftId: string,
      options: { cursor?: string; limit?: number } = {},
    ) {
      await readDraft(draftId);
      const limit = options.limit ?? 20;
      if (!Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new IdentityError(
          "VALIDATION_ERROR",
          "History page size is invalid.",
        );
      const cursor = decodeOutboundCursor(options.cursor);
      const [revisions, acceptances] = await Promise.all([
        tx
          .select()
          .from(outboundTextRevisions)
          .where(
            and(
              eq(outboundTextRevisions.workspaceId, workspaceId),
              eq(outboundTextRevisions.draftId, draftId),
              cursor
                ? or(
                    lt(outboundTextRevisions.createdAt, cursor.createdAt),
                    and(
                      eq(outboundTextRevisions.createdAt, cursor.createdAt),
                      lt(outboundTextRevisions.id, cursor.id),
                    ),
                  )
                : undefined,
            ),
          )
          .orderBy(
            desc(outboundTextRevisions.createdAt),
            desc(outboundTextRevisions.id),
          )
          .limit(limit + 1),
        tx
          .select()
          .from(outboundAcceptances)
          .where(
            and(
              eq(outboundAcceptances.workspaceId, workspaceId),
              eq(outboundAcceptances.draftId, draftId),
              cursor
                ? or(
                    lt(outboundAcceptances.createdAt, cursor.createdAt),
                    and(
                      eq(outboundAcceptances.createdAt, cursor.createdAt),
                      lt(outboundAcceptances.id, cursor.id),
                    ),
                  )
                : undefined,
            ),
          )
          .orderBy(
            desc(outboundAcceptances.createdAt),
            desc(outboundAcceptances.id),
          )
          .limit(limit + 1),
      ]);
      const items = [
        ...revisions.map((row) => ({
          kind: "text_revision" as const,
          id: row.id,
          createdAt: row.createdAt,
          value: {
            ...parse(
              textRevisionSchema,
              {
                id: row.id,
                candidateId: row.candidateId,
                draftId: row.draftId,
                slot: row.slot,
                text: row.text,
              },
              "text revision",
            ),
            provenance: row.provenance,
          },
        })),
        ...acceptances.map((row) => ({
          kind: "acceptance" as const,
          id: row.id,
          createdAt: row.createdAt,
          value: {
            ...parse(
              acceptanceSchema,
              {
                id: row.id,
                identity: row.identity,
                validationId: row.validationId,
                acknowledgedWarningIds: row.acknowledgedWarningIds,
              },
              "acceptance",
            ),
            active: row.active,
            invalidatedAt: row.invalidatedAt?.toISOString() ?? null,
          },
        })),
      ].sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() ||
          b.id.localeCompare(a.id),
      );
      const page = items.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((item) => ({
          ...item,
          createdAt: item.createdAt.toISOString(),
        })),
        nextCursor:
          items.length > limit && last
            ? encodeOutboundCursor(last.createdAt, last.id)
            : null,
      };
    },

    readValidation,
    readValidationById,

    async acceptTextRevision(input: {
      draftId: string;
      slot: Slot;
      validation: ValidationResult;
      acknowledgedWarningIds: readonly string[];
      activeValidatorVersion: string;
      expectedVersion: number;
    }) {
      const draft = await readDraft(input.draftId);
      const contextSnapshot = await readContext(draft.contextId);
      if (input.validation.status !== "pass")
        throw conflict("Only a completed passing validation can be accepted.");
      if (draft.version !== input.expectedVersion) throw conflict();
      const persisted = await readValidation(input.validation.identity);
      if (
        !persisted ||
        persisted.id !== input.validation.id ||
        persisted.status !== "pass"
      )
        throw conflict("Validation is unavailable or stale.");
      let acceptedDraft: Draft;
      try {
        acceptedDraft = acceptRevision(
          draft,
          contextSnapshot,
          input.slot,
          input.activeValidatorVersion,
          persisted,
          input.acknowledgedWarningIds,
          randomUUID(),
          input.expectedVersion,
        );
      } catch {
        throw conflict("The current revision is not eligible for acceptance.");
      }
      await commitDraftVersion(input.draftId, input.expectedVersion, {});
      await deactivateAcceptances(input.draftId, [input.slot]);
      const acceptance = acceptedDraft.acceptances[input.slot];
      if (!acceptance)
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Acceptance could not be saved.",
        );
      await tx.insert(outboundAcceptances).values({
        ...scope,
        id: acceptance.id,
        prospectId: draft.prospectId,
        draftId: draft.id,
        slot: input.slot,
        revisionId: acceptance.identity.textRevisionId,
        contextId: acceptance.identity.contextId,
        validationId: acceptance.validationId,
        identity: acceptance.identity,
        acknowledgedWarningIds: [...acceptance.acknowledgedWarningIds],
        active: true,
        invalidatedAt: null,
      });
      return readDraft(input.draftId);
    },

    async purgeDraft(id: string, expectedVersion: number) {
      const draft = await readDraft(id);
      if (draft.version !== expectedVersion) throw conflict();
      await tx
        .insert(outboundDeletionBoundaries)
        .values({ ...scope, resourceId: id, kind: "draft" })
        .onConflictDoNothing();
      await tx
        .update(outboundJobs)
        .set({
          fence: sql`${outboundJobs.fence}+1`,
          leaseToken: null,
          leaseUntil: null,
          disposition: "discard_deleted",
          state: sql`case when ${outboundJobs.kind}='generation' then 'settling' else 'cancelled' end`,
        })
        .where(
          and(
            eq(outboundJobs.workspaceId, workspaceId),
            eq(outboundJobs.draftId, id),
            inArray(outboundJobs.state, ["queued", "running", "settling"]),
          ),
        );
      await tx
        .delete(outboundDrafts)
        .where(
          and(
            eq(outboundDrafts.workspaceId, workspaceId),
            eq(outboundDrafts.id, id),
          ),
        );
      return { id };
    },
  };
}
