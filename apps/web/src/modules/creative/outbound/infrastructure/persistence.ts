import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { Brief, Prospect } from "../domain/model";
import {
  briefSchema,
  prospectSchema,
  savedTextSchema,
} from "../domain/schemas";
import {
  decodeOutboundCursor,
  encodeOutboundCursor,
  outboundContentRepository,
} from "./content-repository";
import {
  outboundBriefRevisions,
  outboundBriefs,
  outboundDeletionBoundaries,
  outboundJobs,
  outboundProspectRevisions,
  outboundProspects,
  outboundReceipts,
} from "./schema";

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
    .join(",")}}`;
}
/** Digests are never a substitute for the resource authorization transaction. */
export function requestBodyDigest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
function parsed<T>(
  schema: {
    safeParse: (
      input: unknown,
    ) => { success: true; data: T } | { success: false };
  },
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new IdentityError("VALIDATION_ERROR", "Check the supplied fields.");
  return result.data;
}
/** Stage2 storage seam only; callers MUST supply the same AppTx and context
 * produced by withOutboundWorkspace. This does not issue auth or credits. */
export function outboundPersistence(tx: AppTx, context: WorkspaceContext) {
  const workspaceId = context.workspaceId;
  const actorId = context.actor.userId;
  const scope = { workspaceId, actorId };
  async function receipt(
    operation: string,
    requestKey: string,
    body: unknown,
    create: () => Promise<{ id: string; kind: string }>,
  ) {
    const bodyDigest = requestBodyDigest(body);
    const [old] = await tx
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
    if (old) {
      if (old.bodyDigest !== bodyDigest)
        throw conflict("This request key was used for different input.");
      return { id: old.resourceId, kind: old.resourceKind, replayed: true };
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
  }
  async function readBrief(id: string) {
    const [head] = await tx
      .select()
      .from(outboundBriefs)
      .where(
        and(
          eq(outboundBriefs.workspaceId, workspaceId),
          eq(outboundBriefs.id, id),
        ),
      )
      .limit(1);
    if (!head) throw notFound();
    const [revision] = await tx
      .select()
      .from(outboundBriefRevisions)
      .where(
        and(
          eq(outboundBriefRevisions.workspaceId, workspaceId),
          eq(outboundBriefRevisions.briefId, id),
          eq(outboundBriefRevisions.version, head.version),
        ),
      )
      .limit(1);
    if (!revision)
      throw new IdentityError("INTERNAL_ERROR", "Saved brief is unavailable.");
    const snapshot = briefSchema.safeParse(revision.snapshot);
    if (!snapshot.success)
      throw new IdentityError("INTERNAL_ERROR", "Saved brief is unavailable.");
    return {
      id,
      version: head.version,
      revisionId: revision.id,
      snapshot: snapshot.data,
    };
  }
  async function readProspect(id: string) {
    const [head] = await tx
      .select()
      .from(outboundProspects)
      .where(
        and(
          eq(outboundProspects.workspaceId, workspaceId),
          eq(outboundProspects.id, id),
        ),
      )
      .limit(1);
    if (!head) throw notFound();
    const [revision] = await tx
      .select()
      .from(outboundProspectRevisions)
      .where(
        and(
          eq(outboundProspectRevisions.workspaceId, workspaceId),
          eq(outboundProspectRevisions.prospectId, id),
          eq(outboundProspectRevisions.version, head.version),
        ),
      )
      .limit(1);
    if (!revision)
      throw new IdentityError(
        "INTERNAL_ERROR",
        "Saved prospect is unavailable.",
      );
    const snapshot = prospectSchema.safeParse(revision.snapshot);
    if (!snapshot.success)
      throw new IdentityError(
        "INTERNAL_ERROR",
        "Saved prospect is unavailable.",
      );
    return {
      id,
      version: head.version,
      revisionId: revision.id,
      snapshot: snapshot.data,
    };
  }
  const content = outboundContentRepository(tx, context, receipt);
  return {
    readBrief,
    readProspect,
    async listBriefs(options: { cursor?: string; limit?: number } = {}) {
      const limit = options.limit ?? 20;
      if (!Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Brief page size is invalid.",
        );
      const cursor = decodeOutboundCursor(options.cursor);
      const where = cursor
        ? and(
            eq(outboundBriefs.workspaceId, workspaceId),
            or(
              lt(outboundBriefs.createdAt, cursor.createdAt),
              and(
                eq(outboundBriefs.createdAt, cursor.createdAt),
                lt(outboundBriefs.id, cursor.id),
              ),
            ),
          )
        : eq(outboundBriefs.workspaceId, workspaceId);
      const rows = await tx
        .select({ id: outboundBriefs.id, createdAt: outboundBriefs.createdAt })
        .from(outboundBriefs)
        .where(where)
        .orderBy(desc(outboundBriefs.createdAt), desc(outboundBriefs.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        items: await Promise.all(page.map((row) => readBrief(row.id))),
        nextCursor:
          rows.length > limit && page.length
            ? encodeOutboundCursor(
                page[page.length - 1].createdAt,
                page[page.length - 1].id,
              )
            : null,
      };
    },
    async listProspects(options: { cursor?: string; limit?: number } = {}) {
      const limit = options.limit ?? 20;
      if (!Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Prospect page size is invalid.",
        );
      const cursor = decodeOutboundCursor(options.cursor);
      const where = cursor
        ? and(
            eq(outboundProspects.workspaceId, workspaceId),
            or(
              lt(outboundProspects.createdAt, cursor.createdAt),
              and(
                eq(outboundProspects.createdAt, cursor.createdAt),
                lt(outboundProspects.id, cursor.id),
              ),
            ),
          )
        : eq(outboundProspects.workspaceId, workspaceId);
      const rows = await tx
        .select({
          id: outboundProspects.id,
          createdAt: outboundProspects.createdAt,
        })
        .from(outboundProspects)
        .where(where)
        .orderBy(desc(outboundProspects.createdAt), desc(outboundProspects.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        items: await Promise.all(page.map((row) => readProspect(row.id))),
        nextCursor:
          rows.length > limit && page.length
            ? encodeOutboundCursor(
                page[page.length - 1].createdAt,
                page[page.length - 1].id,
              )
            : null,
      };
    },
    async createBrief(requestKey: string, input: Brief) {
      const snapshot = parsed(briefSchema, input);
      const result = await receipt(
        "brief.create",
        requestKey,
        snapshot,
        async () => {
          const id = randomUUID();
          await tx.insert(outboundBriefs).values({ ...scope, id });
          await tx
            .insert(outboundBriefRevisions)
            .values({ ...scope, briefId: id, snapshot });
          return { id, kind: "brief" };
        },
      );
      return { ...(await readBrief(result.id)), replayed: result.replayed };
    },
    async reviseBrief(id: string, expectedVersion: number, input: Brief) {
      const snapshot = parsed(briefSchema, input);
      const [updated] = await tx
        .update(outboundBriefs)
        .set({ version: expectedVersion + 1 })
        .where(
          and(
            eq(outboundBriefs.workspaceId, workspaceId),
            eq(outboundBriefs.id, id),
            eq(outboundBriefs.version, expectedVersion),
          ),
        )
        .returning({ id: outboundBriefs.id });
      if (!updated) {
        await readBrief(id);
        throw conflict();
      }
      await tx.insert(outboundBriefRevisions).values({
        ...scope,
        briefId: id,
        version: expectedVersion + 1,
        snapshot,
      });
      return readBrief(id);
    },
    async createProspect(requestKey: string, input: Prospect) {
      const snapshot = parsed(prospectSchema, input);
      const result = await receipt(
        "prospect.create",
        requestKey,
        snapshot,
        async () => {
          const id = randomUUID();
          await tx.insert(outboundProspects).values({ ...scope, id });
          await tx
            .insert(outboundProspectRevisions)
            .values({ ...scope, prospectId: id, snapshot });
          return { id, kind: "prospect" };
        },
      );
      return { ...(await readProspect(result.id)), replayed: result.replayed };
    },
    async reviseProspect(id: string, expectedVersion: number, input: Prospect) {
      const snapshot = parsed(prospectSchema, input);
      const [updated] = await tx
        .update(outboundProspects)
        .set({ version: expectedVersion + 1 })
        .where(
          and(
            eq(outboundProspects.workspaceId, workspaceId),
            eq(outboundProspects.id, id),
            eq(outboundProspects.version, expectedVersion),
          ),
        )
        .returning({ id: outboundProspects.id });
      if (!updated) {
        await readProspect(id);
        throw conflict();
      }
      await tx.insert(outboundProspectRevisions).values({
        ...scope,
        prospectId: id,
        version: expectedVersion + 1,
        snapshot,
      });
      return readProspect(id);
    },
    async purgeProspect(id: string, expectedVersion: number) {
      const current = await readProspect(id);
      if (current.version !== expectedVersion) throw conflict();
      await tx
        .insert(outboundDeletionBoundaries)
        .values({ ...scope, resourceId: id, kind: "prospect" });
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
            eq(outboundJobs.prospectId, id),
            inArray(outboundJobs.state, ["queued", "running", "settling"]),
          ),
        );
      await tx
        .delete(outboundProspects)
        .where(
          and(
            eq(outboundProspects.workspaceId, workspaceId),
            eq(outboundProspects.id, id),
          ),
        );
      return { id };
    },
    parseSavedText: (input: string) => parsed(savedTextSchema, input),
    ...content,
  };
}
