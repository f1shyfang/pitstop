import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import type {
  SocialAccess,
  SocialOperationBinding,
} from "../application/ports";
import { confirmedContext, hash } from "../domain/context";
import type { Preparation } from "../domain/contracts";
import { createSocialTextRunner, socialTextKey } from "../domain/operations";
import { clean, contextInput, live } from "../testing/fixtures";
import type { ModelOutcome } from "./ai";
import { createSocialReceipts } from "./social-receipts";
import {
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
let client: ReturnType<typeof postgres>, db: AppDb;
const actor = { userId: actorId, clerkUserId, sessionId: "web-only" } as Actor;
const access: SocialAccess = {
  actor,
  workspaceId,
  permission: "generate",
  datasetWorkspaceId: randomUUID(),
  bindingVersion: 1,
  membershipVersion: 1,
};
const manifest = {
  version: "models-1",
  inputBudgetVersion: "input",
  generationId: "mock/generate",
  generationServedId: "mock/generate",
  checkerId: "mock/check",
  checkerServedId: "mock/check",
  embeddingId: "mock/embed",
  embeddingServedId: "mock/embed",
  dimensions: 2,
  contextWindow: 32000,
  framingTokenReserve: 32,
};
const receipts = createSocialReceipts({
  manifest,
  stagePlanVersion: "social-text-v1",
  settlementPolicyVersion: "test-settlement",
});
function response<T>(value: T, modelId: string): ModelOutcome<T> {
  return {
    status: "response",
    value,
    observation: {
      modelId,
      servedModelId: modelId,
      responseId: randomUUID(),
      inputTokens: 10,
      outputTokens: 20,
    },
  };
}

async function fixture(mode: "full" | "brand_only" | "rag" = "full") {
  const id = { ...scope, operationId: randomUUID() };
  const work =
    mode === "full"
      ? { purpose: "full" as const, setId: id.operationId }
      : { purpose: "prepare" as const };
  let time = Date.now();
  const {
    id: _id,
    revision: _revision,
    headVersion: _head,
    workspaceId: _workspace,
    ...fields
  } = contextInput().brief;
  const briefId = randomUUID(),
    revision = randomUUID();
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
    id: id.operationId,
    mode: mode === "rag" ? "rag" : "brand_only",
    candidates: [],
  };
  const confirmed = confirmedContext({
    ...preview,
    id: randomUUID(),
    confirmedAt: new Date(time).toISOString(),
    generationAdmissionUntil: new Date(time + 600000).toISOString(),
  });
  const context = mode === "full" ? confirmed : prep;
  const key = socialTextKey(access, id.operationId, context, work, manifest);
  const quoteId = randomUUID(),
    reservationId = randomUUID();
  const binding: SocialOperationBinding = {
    ...id,
    quoteId,
    contextId: context.id,
    briefRevision: revision,
    briefHeadVersion: 1,
    bindingVersion: 1,
    mode: context.mode,
    subject: fields.subject,
    platform: fields.platform,
    modelManifestVersion: manifest.version,
    policyVersion: context.policyVersion,
    stagePlanVersion: context.stagePlanVersion,
    use: "generation",
    target: null,
    purpose: work.purpose,
    inputHash: key.inputHash,
    requestHash: hash("billing"),
  };
  await db.transaction(async (tx) => {
    await saveBrief(tx, scope, {
      briefId,
      revision,
      fields,
      expectedHeadVersion: 0,
    });
    await savePreparation(tx, scope, prep);
    if (mode === "full") {
      await savePreview(tx, scope, prep.id, preview);
      await saveConfirmed(tx, scope, preview.id, confirmed);
    }
    await saveOperationSource(tx, access, binding, work);
  });
  const output = {
    schemaVersion: 1 as const,
    variants: [1, 2, 3].map((slot) => ({
      slot,
      text: `Variant ${slot}`,
      angle: "example",
      rationale: "test",
      proposedFactRefs: [],
      proposedPatternRefs: [],
    })),
  };
  const candidates = contextInput().examples.map(
    ({ relevant: _relevant, ...e }) => e,
  );
  const prepared: Preparation = {
    conflictsCompleted: true,
    conflicts: [],
    relevanceCompleted: true,
    relevance:
      mode === "rag"
        ? candidates.map((e) => ({
            exampleId: e.ref.id,
            topic: "direct",
            audience: "same",
            objective: "same",
          }))
        : [],
  };
  const model = {
    manifest,
    available: () => true,
    preflight: { generate: vi.fn(), validate: vi.fn(), prepare: vi.fn() },
    generate: vi.fn(async () => response(output, manifest.generationId)),
    validate: vi.fn(async () => response(clean(confirmed), manifest.checkerId)),
    prepare: vi.fn(async () => response(prepared, manifest.checkerId)),
    embedQuery: vi.fn(async () => response([1, 0], manifest.embeddingId)),
  };
  const retrieval = {
    reserve: vi.fn(async () => "Writing"),
    rank: vi.fn(async () => candidates),
    recheck: vi.fn(async () => {}),
  };
  const reserve = vi.fn(async (tx: AppTx) => {
    await tx.execute(
      sql`insert into runner_test_holds(id) values (${reservationId})`,
    );
    return { reservationId };
  });
  const restart = () =>
    createSocialTextRunner({
      db,
      receipts,
      model,
      retrieval,
      now: () => time,
      authorize: async (tx, locator) => ({
        ...(await loadOperationSource(tx, locator)),
        live: live(confirmed),
      }),
      billing: {
        reserve,
        lookup: async () => ({ reservationId, state: "held" }),
      },
    });
  const enqueue = (tx: AppTx) => restart().enqueue(tx, key, context, quoteId);
  const run = () => restart().runStep(id);
  const result = () => db.transaction((tx) => restart().result(tx, key));
  const drafts = () =>
    client`select * from creative_social_revisions where workspace_id=${workspaceId} and set_id=${id.operationId}`;
  const evidence = () =>
    client`select outcome from creative_social_delivery_receipts where operation_id=${id.operationId} order by operation_version`;
  return {
    id,
    key,
    model,
    output,
    reservationId,
    enqueue,
    run,
    result,
    restart,
    retrieval,
    drafts,
    evidence,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe.runIf(target && new URL(target).pathname === "/test_social_n")(
  "durable social execution",
  () => {
    beforeAll(async () => {
      const url = new URL(target ?? "");
      if (
        url.hostname !== "127.0.0.1" ||
        url.search ||
        url.hash ||
        url.pathname !== "/test_social_n"
      )
        throw new Error("Use isolated local test_social_n");
      client = postgres(url.href, {
        max: 5,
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
        await tx`CREATE TABLE IF NOT EXISTS runner_test_holds (id uuid primary key)`;
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${actorId},${clerkUserId})`;
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Test',${actorId})`;
        await tx`INSERT INTO identity_memberships(id,workspace_id,user_id) VALUES(gen_random_uuid(),${workspaceId},${actorId})`;
        await tx`INSERT INTO creative_social_permissions(workspace_id,actor_id,clerk_user_id,can_generate) VALUES(${workspaceId},${actorId},${clerkUserId},true)`;
      });
    }, 30000);
    afterAll(async () => {
      await client?.end();
    });
    it("rolls back the hold, commits intent before I/O, then restarts between independent checks", async () => {
      const t = await fixture();
      await expect(
        db.transaction(async (tx) => {
          await t.enqueue(tx);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(
        await client`SELECT * FROM runner_test_holds WHERE id=${t.reservationId}`,
      ).toHaveLength(0);
      await db.transaction(t.enqueue);
      const started = Promise.withResolvers<void>(),
        release = Promise.withResolvers<void>();
      t.model.generate.mockImplementationOnce(async () => {
        started.resolve();
        await release.promise;
        return response(t.output, manifest.generationId);
      });
      const worker = t.run();
      await Promise.race([
        started.promise,
        worker.then(() => {
          throw new Error("dispatch skipped");
        }),
      ]);
      expect(
        await client`select outcome from creative_social_attempt_receipts where operation_id=${t.id.operationId}`,
      ).toMatchObject([{ outcome: "submission_intent" }]);
      expect((await t.run()).phase).toBe("generating");
      release.resolve();
      expect((await worker).phase).toBe("validating");
      expect(t.model.generate).toHaveBeenCalledTimes(1);
      await t.run();
      await t.run();
      expect(await t.result()).toBeNull();
      expect(await t.drafts()).toHaveLength(0);
      expect((await t.run()).phase).toBe("completed");
      expect(await t.drafts()).toHaveLength(3);
      expect(await t.evidence()).toMatchObject([{ outcome: "delivered" }]);
      expect(await t.result()).toMatchObject({ variants: t.output.variants });
      expect(t.model.validate).toHaveBeenCalledTimes(3);
    });
    it("retains late response evidence after lease loss without publishing or dispatching twice", async () => {
      const t = await fixture();
      await db.transaction(t.enqueue);
      t.model.generate.mockImplementationOnce(async () => {
        t.advance(90001);
        await t.run();
        return response(t.output, manifest.generationId);
      });
      expect((await t.run()).phase).toBe("failed");
      expect((await t.run()).phase).toBe("failed");
      expect(t.model.generate).toHaveBeenCalledTimes(1);
      expect(await t.drafts()).toHaveLength(0);
      expect(await t.evidence()).toMatchObject([
        { outcome: "unknown" },
        { outcome: "confirmed_failure" },
      ]);
    });
    it("fences served-model substitution without blind resubmission", async () => {
      const t = await fixture();
      await db.transaction(t.enqueue);
      t.model.generate.mockResolvedValueOnce(response(t.output, "other/model"));
      expect((await t.run()).phase).toBe("reconciliation_pending");
      expect((await t.run()).phase).toBe("reconciliation_pending");
      expect(t.model.generate).toHaveBeenCalledTimes(1);
      expect(await t.evidence()).toMatchObject([{ outcome: "unknown" }]);
      expect(await t.drafts()).toHaveLength(0);
    });
    it("expires queued work and fences late evidence on cancellation", async () => {
      const expired = await fixture();
      await db.transaction(expired.enqueue);
      expired.advance(600001);
      expect((await expired.run()).phase).toBe("expired");
      expect(expired.model.generate).not.toHaveBeenCalled();
      const t = await fixture();
      await db.transaction(t.enqueue);
      t.model.generate.mockImplementationOnce(async () => {
        await db.transaction(async (tx) => {
          const runner = t.restart(),
            state = await runner.lookup(tx, t.key);
          await runner.cancel(tx, t.key, state?.version ?? -1);
        });
        return response(t.output, manifest.generationId);
      });
      expect((await t.run()).phase).toBe("cancelled");
      expect(await t.evidence()).toMatchObject([
        { outcome: "unknown" },
        { outcome: "confirmed_failure" },
      ]);
      expect(await t.drafts()).toHaveLength(0);
    });
    it.each(["brand_only", "rag"] as const)(
      "prepares %s before confirmation with exact embedding allowance",
      async (mode) => {
        const t = await fixture(mode);
        await db.transaction(t.enqueue);
        if (mode === "rag") {
          expect((await t.run()).phase).toBe("generating");
          expect(await t.result()).toBeNull();
        }
        expect((await t.run()).phase).toBe("completed");
        expect(t.model.embedQuery).toHaveBeenCalledTimes(
          mode === "rag" ? 1 : 0,
        );
        expect(t.model.prepare).toHaveBeenCalledTimes(1);
        expect(t.retrieval.rank).toHaveBeenCalledTimes(mode === "rag" ? 1 : 0);
        expect(await t.evidence()).toMatchObject([{ outcome: "delivered" }]);
      },
    );
  },
);
