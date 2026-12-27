import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import type {
  SocialAccess,
  SocialOperationBinding,
} from "../application/ports";
import { confirmedContext, hash } from "../domain/context";
import {
  editRevision,
  type Revision,
  selectRevision,
} from "../domain/revisions";
import { contextInput } from "../testing/fixtures";
import {
  appendRevision,
  loadRevision,
  loadRunVariant,
  saveGeneratedSet,
  saveSelection,
} from "./revision-repository";
import {
  attachReservation,
  claimReplay,
  loadBrief,
  loadContext,
  loadOperationSource,
  type PreparationInput,
  saveBrief,
  saveConfirmed,
  saveOperationSource,
  savePreparation,
  savePreview,
} from "./source-repository";

const target = process.env.TEST_DATABASE_URL_UNPOOLED;
const actorId = randomUUID(),
  workspaceId = randomUUID(),
  clerkUserId = randomUUID();
const scope = { actorId, workspaceId };
let db: AppDb;
let client: ReturnType<typeof postgres>;
const access = {
  actor: { userId: actorId, clerkUserId, sessionId: "secret-session" },
  workspaceId,
  permission: "generate",
  datasetWorkspaceId: randomUUID(),
  bindingVersion: 1,
  membershipVersion: 1,
} as SocialAccess;

async function fixture(tx: AppTx) {
  const {
    id: _id,
    revision: _revision,
    headVersion: _head,
    workspaceId: _workspace,
    ...fields
  } = contextInput().brief;
  const briefId = randomUUID(),
    revision = randomUUID();
  await saveBrief(tx, scope, {
    briefId,
    revision,
    fields,
    expectedHeadVersion: 0,
  });
  const {
    confirmedAt: _time,
    generationAdmissionUntil: _expiry,
    ...preview
  } = contextInput({
    brief: { ...fields, workspaceId, id: briefId, revision, headVersion: 1 },
    id: randomUUID(),
    mode: "brand_only",
    examples: [],
    bindingVersion: "1",
  });
  const { examples: _examples, ...input } = preview;
  const prep: PreparationInput = {
    ...input,
    id: randomUUID(),
    mode: "brand_only",
    candidates: [],
  };
  await savePreparation(tx, scope, prep);
  await savePreview(tx, scope, prep.id, preview);
  const context = confirmedContext({
    ...preview,
    id: randomUUID(),
    confirmedAt: new Date().toISOString(),
    generationAdmissionUntil: new Date(Date.now() + 60000).toISOString(),
  });
  return { prep, preview, context };
}

describe.runIf(target && new URL(target).pathname === "/test_social_s")(
  "durable social repositories",
  () => {
    beforeAll(async () => {
      const url = new URL(target ?? "");
      if (
        url.hostname !== "127.0.0.1" ||
        url.search ||
        url.hash ||
        url.pathname !== "/test_social_s"
      )
        throw new Error("Use isolated local test_social_s");
      client = postgres(url.href, {
        max: 4,
        prepare: false,
        onnotice: () => {},
      });
      db = drizzle(client, { schema });
      await migrate(db, {
        migrationsFolder: fileURLToPath(
          new URL("../../../../../drizzle/", import.meta.url),
        ),
      });
      await client.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${actorId},${clerkUserId})`;
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Test',${actorId})`;
        await tx`INSERT INTO identity_memberships(id,workspace_id,user_id) VALUES(gen_random_uuid(),${workspaceId},${actorId})`;
        await tx`INSERT INTO creative_social_permissions(workspace_id,actor_id,clerk_user_id,can_generate) VALUES(${workspaceId},${actorId},${clerkUserId},true)`;
      });
    }, 30000);
    afterAll(async () => {
      await client?.end();
    });
    it("saves incomplete briefs, fences competing edits and rolls back head changes", async () => {
      const briefId = randomUUID();
      const save = (tx: AppTx, expectedHeadVersion: number) =>
        saveBrief(tx, scope, {
          briefId,
          revision: randomUUID(),
          expectedHeadVersion,
          fields: {
            topic: randomUUID(),
            ...(expectedHeadVersion ? {} : { platform: "x" as const }),
          },
        });
      await db.transaction((tx) => save(tx, 0));
      const result = await Promise.allSettled([
        db.transaction((tx) => save(tx, 1)),
        db.transaction((tx) => save(tx, 1)),
      ]);
      expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(result.find((r) => r.status === "rejected")?.reason).toMatchObject(
        { code: "BRIEF_CONFLICT" },
      );
      await expect(
        db.transaction(async (tx) => {
          await save(tx, 2);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(
        await db.transaction((tx) => loadBrief(tx, workspaceId, briefId)),
      ).toMatchObject({ headVersion: 2, platform: "x" });
    });

    it("preserves omitted complete-brief fields across replay and clears only explicit nulls", async () => {
      const briefId = randomUUID();
      const { subject, platform, topic, objective, takeaway, audience } =
        contextInput().brief;
      const original = {
        subject,
        platform,
        topic,
        objective,
        takeaway,
        audience,
      };
      await db.transaction((tx) =>
        saveBrief(tx, scope, {
          briefId,
          revision: randomUUID(),
          expectedHeadVersion: 0,
          fields: original,
        }),
      );
      const operationId = randomUUID();
      const patch = (topic: string) =>
        db.transaction(async (tx) => {
          const fields = { topic, audience: undefined };
          if (
            !(await claimReplay(
              tx,
              { ...scope, operationId },
              hash({ briefId, topic }),
            ))
          )
            return loadBrief(tx, workspaceId, briefId);
          return saveBrief(tx, scope, {
            briefId,
            revision: operationId,
            expectedHeadVersion: 1,
            fields,
          });
        });
      const updated = await patch("New topic");
      expect(updated).toMatchObject({
        ...original,
        topic: "New topic",
        headVersion: 2,
      });
      expect(await patch("New topic")).toEqual(updated);
      await expect(patch("Changed replay")).rejects.toMatchObject({
        code: "IDEMPOTENCY_CONFLICT",
      });
      const clear = {
        briefId,
        revision: randomUUID(),
        expectedHeadVersion: 2,
        fields: { audience: null },
      };
      await expect(
        db.transaction((tx) =>
          saveBrief(tx, { ...scope, workspaceId: randomUUID() }, clear),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const cleared = await db.transaction((tx) => saveBrief(tx, scope, clear));
      expect(cleared).not.toHaveProperty("audience");
      expect(cleared).toMatchObject({
        subject,
        platform,
        topic: "New topic",
        objective,
        takeaway,
        headVersion: 3,
      });
      expect(
        await db.transaction((tx) => loadBrief(tx, workspaceId, briefId)),
      ).toEqual(cleared);
      await expect(
        db.transaction((tx) =>
          saveBrief(tx, scope, { ...clear, revision: randomUUID() }),
        ),
      ).rejects.toMatchObject({ code: "BRIEF_CONFLICT" });
    });

    it("rejects changed or expired previews", async () => {
      const { preview, context } = await db.transaction(fixture);
      const { signature: _sig, ...input } = context;
      await expect(
        db.transaction((tx) =>
          saveConfirmed(
            tx,
            scope,
            preview.id,
            confirmedContext({ ...input, exclusions: ["changed"] }),
          ),
        ),
      ).rejects.toThrow("CONTEXT_STALE");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 31 * 60000);
      try {
        await expect(
          db.transaction((tx) => saveConfirmed(tx, scope, preview.id, context)),
        ).rejects.toThrow("CONTEXT_EXPIRED");
      } finally {
        vi.useRealTimers();
      }
    });

    it("reopens exact work on a fresh connection, protects each initiator and binds the hold atomically", async () => {
      const { context, prep, preview } = await db.transaction(fixture);
      const id = { ...scope, operationId: randomUUID() };
      const binding: SocialOperationBinding = {
        ...id,
        inputHash: hash("creative"),
        requestHash: hash("billing"),
        quoteId: randomUUID(),
        contextId: context.id,
        briefRevision: context.brief.revision,
        briefHeadVersion: 1,
        bindingVersion: 1,
        mode: "brand_only",
        platform: context.brief.platform,
        subject: context.brief.subject,
        modelManifestVersion: context.modelManifestVersion,
        stagePlanVersion: context.stagePlanVersion,
        policyVersion: context.policyVersion,
        use: "generation",
        target: null,
        purpose: "full",
      };
      const work = { purpose: "full" as const, setId: randomUUID() };
      await db.transaction(async (tx) => {
        await saveConfirmed(tx, scope, preview.id, context);
        await saveOperationSource(tx, access, binding, work);
      });
      await db.transaction((tx) =>
        saveOperationSource(tx, access, binding, work),
      );
      await expect(
        db.transaction((tx) =>
          saveOperationSource(tx, access, binding, {
            ...work,
            setId: "changed",
          }),
        ),
      ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
      await expect(
        db.transaction((tx) => claimReplay(tx, id, hash("changed"))),
      ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
      await expect(
        db.transaction((tx) =>
          loadOperationSource(tx, { ...id, actorId: randomUUID() }),
        ),
      ).rejects.toThrow("NOT_FOUND");
      await expect(
        db.transaction(async (tx) => {
          await attachReservation(tx, id, "hold");
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      const reopened = postgres(target ?? "", { max: 1, prepare: false });
      try {
        await drizzle(reopened, { schema }).transaction(async (tx) => {
          const input = await loadOperationSource(tx, id, true);
          expect(input).toMatchObject({
            binding: { ...binding, reservationId: null },
            work,
            context,
          });
          expect(JSON.stringify(input)).not.toContain(access.actor.sessionId);
          expect((await loadContext(tx, workspaceId, prep.id)).context).toEqual(
            prep,
          );
        });
      } finally {
        await reopened.end();
      }
      await client`UPDATE creative_social_replay_tombstones SET erased=true WHERE workspace_id=${workspaceId} AND actor_id=${actorId} AND operation_id=${id.operationId}`;
      await expect(
        db.transaction((tx) => loadOperationSource(tx, id)),
      ).rejects.toThrow("ERASED_OPERATION");
      await expect(
        db.transaction((tx) => claimReplay(tx, id, binding.inputHash)),
      ).rejects.toThrow("ERASED_OPERATION");
    });

    it("preserves independent sibling history and rejects stale selection or edits", async () => {
      const { context, preview } = await db.transaction(fixture);
      const setId = randomUUID();
      const rows: Revision[] = ["a", "b", "c"].map((variantId) => ({
        workspaceId,
        setId,
        variantId,
        context,
        origin: "generated",
        body: variantId,
        parentId: null,
        id: randomUUID(),
      }));
      await db.transaction(async (tx) => {
        await saveConfirmed(tx, scope, preview.id, context);
        await saveGeneratedSet(tx, actorId, rows);
      });
      const load = (id: string) =>
        db.transaction((tx) => loadRevision(tx, workspaceId, id));
      const { selection } = await load(rows[0].id);
      const choose = (r: Revision) =>
        db.transaction((tx) =>
          saveSelection(
            tx,
            workspaceId,
            actorId,
            selectRevision(r, selection, 0),
            0,
          ),
        );
      await choose(rows[0]);
      await expect(choose(rows[1])).rejects.toThrow("SELECTION_CONFLICT");
      const selected = (await load(rows[0].id)).selection;
      const edit = async (r: Revision) => {
        const change = editRevision(r, selected, {
          expectedRevision: r.id,
          expectedSelectionVersion: 1,
          body: "edited",
          revisionId: randomUUID(),
        });
        await db.transaction((tx) =>
          appendRevision(tx, actorId, change.revision, change.selection, 1),
        );
        return change.revision;
      };
      const sibling = await edit(rows[1]);
      await expect(edit(rows[1])).rejects.toThrow("REVISION_CONFLICT");
      const head = await edit(rows[0]);
      expect((await load(sibling.id)).selection).toMatchObject({
        version: 2,
        revisionId: head.id,
      });
      await expect(load(rows[0].id)).rejects.toThrow("REVISION_CONFLICT");
      const current = await db.transaction((tx) =>
        Promise.all(
          rows.map((row) =>
            loadRunVariant(tx, workspaceId, setId, context.id, row.id),
          ),
        ),
      );
      expect(current.map((item) => item.revision.id)).toEqual([
        head.id,
        sibling.id,
        rows[2].id,
      ]);
      await expect(
        db.transaction((tx) =>
          loadRunVariant(tx, workspaceId, setId, randomUUID(), rows[0].id),
        ),
      ).rejects.toThrow("REVISION_CONFLICT");
      expect((await load(rows[2].id)).revision).toEqual(rows[2]);
      expect(
        await client`SELECT version FROM creative_social_selections WHERE workspace_id=${workspaceId} AND set_id=${setId}`,
      ).toHaveLength(3);
    });
  },
);
