import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertContextIntegrity,
  canonical,
  codePoints,
} from "../domain/context";
import { SocialPostError } from "../domain/contracts";
import type { Revision, Selection } from "../domain/revisions";
import {
  socialRevisions as revisions,
  socialSelections as selections,
  socialDraftSets as sets,
} from "./schema";
import { loadContext } from "./source-repository";

function stale(): never {
  throw new SocialPostError("REVISION_CONFLICT");
}
function selectionConflict(): never {
  throw new SocialPostError("SELECTION_CONFLICT");
}
function missing(): never {
  throw new SocialPostError("NOT_FOUND", 404);
}

async function guardSet(
  tx: AppTx,
  workspaceId: string,
  setId: string,
  lock: boolean,
) {
  const query = tx
    .select()
    .from(sets)
    .where(
      and(
        eq(sets.workspaceId, workspaceId),
        eq(sets.setId, setId),
        isNull(sets.archivedAt),
      ),
    );
  const [set] = await (lock ? query.for("update") : query);
  if (!set) missing();
}

async function currentSelection(
  tx: AppTx,
  workspaceId: string,
  setId: string,
): Promise<Selection> {
  const [selection] = await tx
    .select({
      setId: selections.setId,
      revisionId: selections.revisionId,
      variantId: selections.variantId,
      version: selections.version,
    })
    .from(selections)
    .where(
      and(eq(selections.workspaceId, workspaceId), eq(selections.setId, setId)),
    )
    .orderBy(desc(selections.version))
    .limit(1);
  return selection ?? missing();
}

export async function loadSelection(
  tx: AppTx,
  workspaceId: string,
  setId: string,
  lock = false,
) {
  await guardSet(tx, workspaceId, setId, lock);
  return currentSelection(tx, workspaceId, setId);
}

function revisionKey(workspaceId: string, revisionId: string) {
  return and(
    eq(revisions.workspaceId, workspaceId),
    eq(revisions.revisionId, revisionId),
  );
}

// Status projects each original slot onto its current head. Never follow an
// adoption into a different context using the original run's authorization.
export async function projectRunVariant(
  tx: AppTx,
  workspaceId: string,
  setId: string,
  contextId: string,
  originalId: string,
) {
  const [original] = await tx
    .select({ variantId: revisions.variantId })
    .from(revisions)
    .where(
      and(
        revisionKey(workspaceId, originalId),
        eq(revisions.setId, setId),
        eq(revisions.contextId, contextId),
      ),
    );
  if (!original) stale();
  const [head] = await tx
    .select({ id: revisions.revisionId, contextId: revisions.contextId })
    .from(revisions)
    .where(
      and(
        eq(revisions.workspaceId, workspaceId),
        eq(revisions.setId, setId),
        eq(revisions.variantId, original.variantId),
        eq(revisions.isHead, true),
      ),
    );
  if (!head) stale();
  if (head.contextId !== contextId) return null;
  const current = await loadRevision(tx, workspaceId, head.id);
  // A refinement projects just one slot. Its set-wide selection can point at
  // a different sibling that was adopted into a new context.
  const selected = current.selection.revisionId;
  if (selected && selected !== head.id) {
    const [sibling] = await tx
      .select({ contextId: revisions.contextId })
      .from(revisions)
      .where(
        and(
          revisionKey(workspaceId, selected),
          eq(revisions.setId, setId),
          eq(revisions.isHead, true),
        ),
      );
    if (!sibling) stale();
    if (sibling.contextId !== contextId) return null;
  }
  return current;
}

// Strict readers require a current variant in the original context.
export async function loadRunVariant(
  ...args: Parameters<typeof projectRunVariant>
) {
  return (await projectRunVariant(...args)) ?? stale();
}

// Locate the context before taking Creative locks. Re-read under the set guard
// to reject a racing archive or edit of this variant.
export async function loadRevision(
  tx: AppTx,
  workspaceId: string,
  revisionId: string,
  lock = false,
) {
  const key = revisionKey(workspaceId, revisionId);
  const [row] = await tx.select().from(revisions).where(key);
  if (!row) missing();
  const saved = await loadContext(tx, workspaceId, row.contextId, lock);
  if (saved.stage !== "confirmed") stale();
  await guardSet(tx, workspaceId, row.setId, lock);
  const query = tx
    .select({ head: revisions.isHead })
    .from(revisions)
    .where(key);
  const [current] = await (lock ? query.for("update") : query);
  if (!current?.head) stale();
  const revision: Revision = {
    id: revisionId,
    workspaceId,
    setId: row.setId,
    variantId: row.variantId,
    parentId: row.parentId,
    origin: row.origin as Revision["origin"],
    body: row.body,
    context: saved.context,
  };
  const selection = await currentSelection(tx, workspaceId, row.setId);
  return { revision, selection };
}

export async function saveSelection(
  tx: AppTx,
  workspaceId: string,
  actorId: string,
  selection: Selection,
  expectedSelectionVersion: number,
) {
  const { setId, version, variantId, revisionId } = selection;
  await guardSet(tx, workspaceId, setId, true);
  if (revisionId !== null && variantId !== null) {
    const [head] = await tx
      .select({ head: revisions.isHead })
      .from(revisions)
      .where(
        and(
          revisionKey(workspaceId, revisionId),
          eq(revisions.setId, setId),
          eq(revisions.variantId, variantId),
        ),
      );
    if (!head?.head) stale();
  } else if (revisionId !== null || variantId !== null) selectionConflict();
  const current = await currentSelection(tx, workspaceId, setId);
  if (
    current.version !== expectedSelectionVersion ||
    version !== current.version + 1
  )
    selectionConflict();
  await tx
    .insert(selections)
    .values({ workspaceId, actorId, setId, version, variantId, revisionId });
}

function storedRevision(actorId: string, revision: Revision) {
  const {
    workspaceId,
    id: revisionId,
    setId,
    variantId,
    parentId,
    origin,
    body,
    context,
  } = revision;
  assertContextIntegrity(context);
  if (context.brief.workspaceId !== workspaceId || codePoints(body) > 12000)
    stale();
  return {
    workspaceId,
    actorId,
    revisionId,
    setId,
    variantId,
    parentId,
    origin,
    body,
    contextId: context.id,
    briefId: context.brief.id,
    briefRevision: context.brief.revision,
  };
}

export function assertGeneratedSet(rows: readonly Revision[]) {
  const first = rows[0];
  if (
    rows.length !== 3 ||
    new Set(rows.map((r) => r.id)).size !== 3 ||
    new Set(rows.map((r) => r.variantId)).size !== 3 ||
    rows.some(
      (r) =>
        r.origin !== "generated" ||
        r.parentId !== null ||
        r.context.use !== "generation" ||
        r.setId !== first.setId ||
        r.workspaceId !== first.workspaceId ||
        r.context.signature !== first.context.signature,
    )
  )
    throw new SocialPostError("INVALID_OUTPUT_SET", 422);
}

async function checkContext(tx: AppTx, revision: Revision) {
  const saved = await loadContext(
    tx,
    revision.workspaceId,
    revision.context.id,
    true,
  );
  if (
    saved.stage !== "confirmed" ||
    saved.signature !== revision.context.signature
  )
    stale();
}

// A new full set has no selected variant. Refinements append only to the
// nominated parent via appendRevision, preserving all sibling heads.
export async function saveGeneratedSet(
  tx: AppTx,
  actorId: string,
  rows: readonly Revision[],
) {
  assertGeneratedSet(rows);
  const first = rows[0];
  await checkContext(tx, first);
  const {
    workspaceId,
    setId,
    context: { brief },
  } = first;
  const values = rows.map((row) => storedRevision(actorId, row));
  await tx.insert(sets).values({
    workspaceId,
    setId,
    briefId: brief.id,
    briefRevision: brief.revision,
  });
  await tx.insert(revisions).values(values);
  await tx
    .insert(selections)
    .values({ workspaceId, setId, actorId, version: 0 });
}

export async function appendRevision(
  tx: AppTx,
  actorId: string,
  revision: Revision,
  selection: Selection,
  expectedSelectionVersion: number,
) {
  const { workspaceId, setId, variantId, parentId } = revision;
  if (!parentId || parentId === revision.id) stale();
  const values = storedRevision(actorId, revision);
  await checkContext(tx, revision);
  await guardSet(tx, workspaceId, setId, true);
  const key = and(
    revisionKey(workspaceId, parentId),
    eq(revisions.setId, setId),
    eq(revisions.variantId, variantId),
    eq(revisions.isHead, true),
  );
  const [parent] = await tx.select().from(revisions).where(key).for("update");
  if (!parent) stale();
  if (revision.origin === "context_adoption") {
    if (
      revision.context.use !== "revision_recovery" ||
      revision.context.target?.revisionId !== parentId ||
      revision.body !== parent.body
    )
      stale();
  } else if (
    parent.contextId !== revision.context.id ||
    (revision.origin === "generated" && revision.context.use !== "generation")
  )
    stale();
  const current = await currentSelection(tx, workspaceId, setId);
  const follows = current.revisionId === parentId;
  if (
    current.version !== expectedSelectionVersion ||
    canonical(selection) !==
      canonical(
        follows
          ? {
              ...current,
              revisionId: revision.id,
              version: current.version + 1,
            }
          : current,
      )
  )
    selectionConflict();
  await tx.update(revisions).set({ isHead: false }).where(key);
  await tx.insert(revisions).values(values);
  if (follows)
    await tx.insert(selections).values({ ...selection, workspaceId, actorId });
}
