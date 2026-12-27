import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type {
  SocialAccess,
  SocialOperationBinding,
  SocialOperationId,
} from "../application/ports";
import { confirmedContext, hash } from "../domain/context";
import { type Preparation, SocialPostError } from "../domain/contracts";
import {
  createSocialTextRunner,
  resolveLateSocialAttempt,
  type SocialLateChallenge,
  socialTextKey,
} from "../domain/operations";
import { clean, contextInput, live } from "../testing/fixtures";
import type { ModelOutcome } from "./ai";
import {
  createSocialReceipts,
  historicalSocialReceipts,
} from "./social-receipts";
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
const pins = {
  generationProvider: "mock",
  checkerProvider: "mock",
  embeddingProvider: "mock",
  embeddingVersion: "embedding-1",
};
const manifest = {
  promptVersion: "prompts",
  schemaVersion: "schema",
  budgetVersion: "budget",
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
function observation(modelId: string) {
  return {
    modelId,
    servedModelId: modelId,
    responseId: randomUUID(),
    inputTokens: 10,
    outputTokens: 20,
  };
}
function response<T>(value: T, modelId: string): ModelOutcome<T> {
  return { status: "response", value, observation: observation(modelId) };
}

async function fixture(
  mode: "full" | "brand_only" | "rag" = "full",
  v2 = false,
) {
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
    policyVersion: v2 ? "v2@policy-1" : "policy-1",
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
  const key = socialTextKey(
    access,
    id.operationId,
    context,
    work,
    manifest,
    pins,
  );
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
    manifest: { ...manifest },
    available: () => true,
    preflight: { generate: vi.fn(), validate: vi.fn(), prepare: vi.fn() },
    generate: vi.fn(async () => response(output, manifest.generationId)),
    validate: vi.fn(async () => response(clean(confirmed), manifest.checkerId)),
    prepare: vi.fn(async () => response(prepared, manifest.checkerId)),
    embedQuery: vi.fn(async () => response([1, 0], manifest.embeddingId)),
  };
  const retrieval = {
    reserve: vi.fn(async (_tx: AppTx) => "Writing"),
    rank: vi.fn(async () => candidates),
    recheck: vi.fn(async () => {}),
  };
  const reserve = vi.fn(async (tx: AppTx) => {
    await tx.execute(
      sql`insert into runner_test_holds(id) values (${reservationId})`,
    );
    return { reservationId };
  });
  const lookup = vi.fn(async () => ({ reservationId, state: "held" as const }));
  let enabled = true;
  const restart = (
    reconcile?: (id: SocialOperationId, version: number) => Promise<void>,
    storage: Pick<AppDb, "transaction"> = db,
  ) =>
    createSocialTextRunner({
      db: storage,
      receipts,
      reconcile,
      model,
      retrieval,
      now: () => time,
      pins,
      authorize: async (tx, locator) => {
        if (!enabled) throw new SocialPostError("ROLLOUT_DISABLED");
        return {
          ...(await loadOperationSource(tx, locator)),
          live: live(confirmed),
        };
      },
      billing: {
        reserve,
        lookup,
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
    prepared,
    lookup,
    reserve,
    stop: () => {
      enabled = false;
    },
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

const isolated = (url: URL) =>
  ["/test_social_n", "/test_social_ops"].includes(url.pathname);
describe.runIf(target && isolated(new URL(target)))(
  "durable social execution",
  () => {
    beforeAll(async () => {
      const url = new URL(target ?? "");
      if (
        url.hostname !== "127.0.0.1" ||
        url.search ||
        url.hash ||
        !isolated(url)
      )
        throw new Error("Use isolated local test_social_n or test_social_ops");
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
        await tx`CREATE TABLE IF NOT EXISTS runner_test_allowances (id uuid primary key)`;
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${actorId},${clerkUserId})`;
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Test',${actorId})`;
        await tx`INSERT INTO identity_memberships(id,workspace_id,user_id) VALUES(gen_random_uuid(),${workspaceId},${actorId})`;
        await tx`INSERT INTO creative_social_permissions(workspace_id,actor_id,clerk_user_id,can_generate) VALUES(${workspaceId},${actorId},${clerkUserId},true)`;
      });
    }, 30000);
    afterEach(() => {
      vi.unstubAllEnvs();
    });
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
    it("freezes a releasable failure when the first dispatch lease expires before any provider call", async () => {
      const t = await fixture("brand_only");
      await db.transaction(t.enqueue);
      const runner = t.restart(undefined, {
        async transaction(callback) {
          const committed = await db.transaction(callback);
          t.advance(90001);
          return committed;
        },
      });
      const final = await runner.runStep(t.id);
      expect(final.admitted).toMatchObject([
        { step: "checker:prepare", attempt: 1, outcome: "known_not_submitted" },
      ]);
      expect(t.model.prepare).not.toHaveBeenCalled();
      expect(
        await client`select outcome from creative_social_attempt_receipts where operation_id=${t.id.operationId} order by operation_version`,
      ).toEqual([
        { outcome: "submission_intent" },
        { outcome: "known_not_submitted" },
      ]);
      const [receipt] =
        await client`select evidence_id,outcome,billing_outcome,had_result from creative_social_delivery_receipts
        where operation_id=${t.id.operationId}`;
      expect(receipt).toMatchObject({
        outcome: "confirmed_failure",
        billing_outcome: "confirmed_failure",
        had_result: false,
      });
      await db.transaction(async (tx) => {
        await receipts.lockEvidence(tx, {
          ...t.id,
          reservationId: t.reservationId,
          evidenceId: receipt.evidence_id,
        });
        await expect(
          receipts.resolveEvidence(tx, receipt.evidence_id),
        ).resolves.toMatchObject({ outcome: "confirmed_failure" });
      });
    });
    it.each(["known_not_submitted", "response", "invalid_response"] as const)(
      "fences a lost intent and accepts only one authenticated late %s without publishing or dispatching twice",
      async (status) => {
        const t = await fixture();
        await db.transaction(t.enqueue);
        // A worker stops responding after intent commit. A second process
        // expires its lease and must keep the reservation pending.
        const sent = Promise.withResolvers<void>(),
          resume = Promise.withResolvers<void>();
        t.model.generate.mockImplementationOnce(async () => {
          sent.resolve();
          await resume.promise;
          return { status: "provider_unknown" };
        });
        const original = t.run();
        await Promise.race([
          sent.promise,
          original.then(() => {
            throw new Error("missing dispatch");
          }),
        ]);
        t.advance(90001);
        const pending = await t.run();
        expect(pending.phase).toBe("reconciliation_pending");
        expect(pending.admitted[0].outcome).toBe("provider_unknown");
        t.stop();
        expect(await t.restart().reconcile(t.id)).toEqual(pending);
        const [row] =
          await client`select evidence_id from creative_social_delivery_receipts where operation_id=${t.id.operationId} and outcome='unknown'`;
        const locator = {
          ...t.id,
          reservationId: t.reservationId,
          evidenceId: row.evidence_id,
        };
        vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
        vi.stubEnv("INTERNAL_JOB_TOKEN", "test".repeat(10));
        const service = serviceCapabilityForCli("creative.jobs.run");
        const attemptObservation = observation(manifest.generationId);
        const verify = vi.fn(
          async (_tx: AppTx, binding: SocialLateChallenge) => ({
            binding,
            outcome:
              status === "known_not_submitted"
                ? { status }
                : { status, observation: attemptObservation },
          }),
        );
        const resolve = (
          adapter: Parameters<typeof resolveLateSocialAttempt>[4],
        ) =>
          db.transaction((tx) =>
            resolveLateSocialAttempt(tx, service, locator, receipts, adapter),
          );
        await expect(resolve(async () => null)).resolves.toBeNull();
        if (status === "response") {
          vi.stubEnv("INTERNAL_JOB_SCOPES", "");
          await expect(resolve(verify)).rejects.toMatchObject({
            code: "FORBIDDEN",
          });
          vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
          await expect(
            db.transaction((tx) =>
              resolveLateSocialAttempt(
                tx,
                service,
                { ...locator, actorId: randomUUID() },
                receipts,
                verify,
              ),
            ),
          ).rejects.toMatchObject({ code: "NOT_FOUND" });
          expect(verify).not.toHaveBeenCalled();
          for (const key of [
            "workspaceId",
            "actorId",
            "operationId",
            "reservationId",
            "evidenceId",
            "lease",
            "attemptId",
            "inputHash",
            "requestHash",
            "operationVersion",
            "settlementPolicyVersion",
            "step",
            "attempt",
            "requestedModelId",
          ] as const) {
            await expect(
              resolve(async (_tx, binding) => ({
                binding: {
                  ...binding,
                  [key]: typeof binding[key] === "number" ? 0 : "wrong",
                },
                outcome: {
                  status: "response",
                  observation: attemptObservation,
                },
              })),
            ).rejects.toThrow("SOCIAL_EVIDENCE_INVALID");
          }
          await expect(
            resolve(async (_tx, binding) => ({
              binding,
              outcome: {
                status: "response",
                observation: {
                  ...attemptObservation,
                  servedModelId: "mock/substitution",
                },
              },
            })),
          ).rejects.toThrow("SOCIAL_EVIDENCE_INVALID");
          expect(await t.run()).toEqual(pending);
        }
        const raced = await Promise.allSettled([
          resolve(verify),
          resolve(verify),
        ]);
        expect(raced.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(verify).toHaveBeenCalledTimes(1);
        await expect(resolve(verify)).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
        resume.resolve();
        const final = await original;
        expect(final.version).toBe(pending.version + 1);
        expect(final.phase).toBe("failed");
        expect(final.stageEvidence).toEqual({
          "generator:full": "late_evidence",
        });
        expect(final.admitted[0].outcome).toBe(
          status === "invalid_response" ? "known_invalid_response" : status,
        );
        expect(await t.run()).toEqual(final);
        expect(t.reserve).toHaveBeenCalledTimes(1);
        expect(t.model.generate).toHaveBeenCalledTimes(1);
        expect(t.model.validate).not.toHaveBeenCalled();
        expect(await t.drafts()).toHaveLength(0);
        expect(await t.evidence()).toMatchObject([
          { outcome: "unknown" },
          { outcome: "confirmed_failure" },
        ]);
      },
    );
    it("uses the historical policy after erasure without reading work or reviving the private checkpoint", async () => {
      const t = await fixture();
      await db.transaction(t.enqueue);
      await t.run();
      t.model.validate.mockResolvedValueOnce({ status: "provider_unknown" });
      const pending = await t.run();
      expect(pending.phase).toBe("reconciliation_pending");
      t.stop();
      // Model the data ERASE retains for an unresolved financial effect.
      await client`update creative_social_text_operations set result=null where operation_id=${t.id.operationId} and workspace_id=${workspaceId}`;
      await client`delete from creative_social_operation_work where operation_id=${t.id.operationId} and workspace_id=${workspaceId}`;
      vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
      vi.stubEnv("INTERNAL_JOB_TOKEN", "test".repeat(10));
      vi.stubEnv(
        "SOCIAL_SETTLEMENT_HISTORY",
        JSON.stringify([
          {
            platform: "x",
            settlementPolicyVersion: "test-settlement",
            stagePlanVersion: "social-text-v1",
            manifest: {
              version: manifest.version,
              generationId: manifest.generationId,
              generationServedId: manifest.generationServedId,
              checkerId: manifest.checkerId,
              checkerServedId: manifest.checkerServedId,
            },
          },
        ]),
      );
      const service = serviceCapabilityForCli("creative.jobs.run");
      const history = historicalSocialReceipts(
        "x",
        manifest.version,
        "social-text-v1",
        "test-settlement",
      );
      const resolve = vi.fn(async (id: SocialOperationId, version: number) => {
        const [r] =
          await client`select evidence_id from creative_social_delivery_receipts where workspace_id=${id.workspaceId} and actor_id=${id.actorId} and operation_id=${id.operationId} and operation_version=${version}`;
        const receipt = await db.transaction((tx) =>
          resolveLateSocialAttempt(
            tx,
            service,
            {
              ...id,
              reservationId: t.reservationId,
              evidenceId: r.evidence_id,
            },
            history,
            async (_tx, binding) => ({
              binding,
              outcome: {
                status: "response",
                observation: observation(manifest.checkerId),
              },
            }),
          ),
        );
        expect(receipt?.operationVersion).toBe(version + 1);
        expect(receipt?.outcome).not.toBe("delivered");
      });
      const final = await t.restart(resolve).reconcile(t.id);
      expect(final.phase).toBe("failed");
      expect(await t.restart(resolve).reconcile(t.id)).toEqual(final);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(
        await client`select result from creative_social_text_operations where workspace_id=${workspaceId} and operation_id=${t.id.operationId}`,
      ).toEqual([{ result: null }]);
      expect(t.reserve).toHaveBeenCalledTimes(1);
      expect(t.model.validate).toHaveBeenCalledTimes(1);
      expect(await t.drafts()).toHaveLength(0);
    });
    it.each(["INSUFFICIENT_EXAMPLES", "CONTEXT_TOO_LARGE"] as const)(
      "records %s before embedding without consuming an allowance or attempting a call",
      async (code) => {
        const t = await fixture("rag", true);
        const queued = await db.transaction(t.enqueue);
        t.retrieval.reserve.mockImplementationOnce(async (tx) => {
          await tx.execute(
            sql`insert into runner_test_allowances(id) values (${t.id.operationId})`,
          );
          throw new SocialPostError(code, 422);
        });
        const state = await t.run();
        expect(state).toMatchObject({
          phase: "failed",
          version: queued.version + 1,
          admitted: [],
          checks: {},
          stageEvidence: { "embedding:query": "local_preflight_failure" },
        });
        expect(await t.run()).toEqual(state);
        expect(t.retrieval.reserve).toHaveBeenCalledOnce();
        expect(t.model.embedQuery).not.toHaveBeenCalled();
        expect(t.model.prepare).not.toHaveBeenCalled();
        expect(
          await client`select 1 from runner_test_allowances where id=${t.id.operationId}`,
        ).toHaveLength(0);
        expect(
          await client`select 1 from creative_social_attempt_receipts where operation_id=${t.id.operationId}`,
        ).toHaveLength(0);
        expect(await t.evidence()).toEqual([{ outcome: "confirmed_failure" }]);
      },
    );
    it.each([
      ["CONTEXT_TOO_LARGE", 503],
      ["RETRIEVAL_UNAVAILABLE", 422],
    ] as const)(
      "keeps %s with status %i outside the local no-call evidence path",
      async (code, status) => {
        const t = await fixture("rag", true);
        const queued = await db.transaction(t.enqueue);
        t.retrieval.reserve.mockRejectedValueOnce(
          new SocialPostError(code, status),
        );
        await expect(t.run()).rejects.toThrow(code);
        expect(
          await db.transaction((tx) => t.restart().lookup(tx, t.key)),
        ).toEqual(queued);
        expect(await t.evidence()).toHaveLength(0);
        expect(t.model.embedQuery).not.toHaveBeenCalled();
      },
    );
    it("does not issue no-call evidence against a replaced hold", async () => {
      const t = await fixture("rag", true);
      const queued = await db.transaction(t.enqueue);
      t.retrieval.reserve.mockRejectedValueOnce(
        new SocialPostError("CONTEXT_TOO_LARGE", 422),
      );
      t.lookup.mockResolvedValueOnce({
        reservationId: randomUUID(),
        state: "held",
      });
      await expect(t.run()).rejects.toThrow("RESERVATION_REQUIRED");
      expect(
        await db.transaction((tx) => t.restart().lookup(tx, t.key)),
      ).toEqual(queued);
      expect(await t.evidence()).toHaveLength(0);
    });
    it.each(["INSUFFICIENT_EXAMPLES", "CONTEXT_TOO_LARGE"] as const)(
      "records %s during ranking separately from a retrieval outage",
      async (code) => {
        const t = await fixture("rag");
        t.retrieval.rank.mockRejectedValueOnce(new SocialPostError(code, 422));
        await db.transaction(t.enqueue);
        const state = await t.run();
        expect(state.stageEvidence).toEqual({
          "embedding:query": code.toLowerCase(),
        });
        expect(state.phase).toBe("failed");
        expect(state.admitted[0].outcome).toBe("response");
        expect(t.model.prepare).not.toHaveBeenCalled();
        expect(t.model.embedQuery).toHaveBeenCalledTimes(1);
      },
    );
    it("keeps v2 text work valid across retrieval changes without downgrading a v1 request or RAG", async () => {
      const t = await fixture("brand_only", true);
      await db.transaction(t.enqueue);
      t.model.manifest.dimensions = 0;
      await db.transaction(t.enqueue);
      expect((await t.run()).phase).toBe("completed");
      expect(t.reserve).toHaveBeenCalledTimes(1);
      expect(t.model.prepare).toHaveBeenCalledTimes(1);
      for (const job of [
        await fixture("brand_only"),
        await fixture("rag", true),
      ]) {
        job.model.manifest.dimensions = 3;
        await expect(db.transaction(job.enqueue)).rejects.toThrow(
          "IDEMPOTENCY_CONFLICT",
        );
        expect(job.reserve).not.toHaveBeenCalled();
      }
      const changed = await fixture("brand_only", true);
      await db.transaction(changed.enqueue);
      changed.model.manifest.generationId = "other/generator";
      await expect(changed.run()).rejects.toThrow("IDEMPOTENCY_CONFLICT");
      expect(changed.model.prepare).not.toHaveBeenCalled();
    });
    it("denies new dispatch after rollout stop but still expires a queued hold", async () => {
      const t = await fixture();
      await db.transaction(t.enqueue);
      t.stop();
      await expect(t.run()).rejects.toThrow("ROLLOUT_DISABLED");
      t.advance(600001);
      expect((await t.run()).phase).toBe("expired");
      expect(t.model.generate).not.toHaveBeenCalled();
      expect(t.reserve).toHaveBeenCalledTimes(1);
      expect(await t.evidence()).toEqual([{ outcome: "confirmed_failure" }]);
    });
    it("records a local block without inventing a checker receipt", async () => {
      const t = await fixture();
      t.output.variants[0].text = "{{brand}}";
      await db.transaction(t.enqueue);
      await t.run();
      await t.run();
      await t.run();
      const final = await t.run();
      expect(final.phase).toBe("completed");
      const blocked = Object.keys(final.checks).find(
        (id) => final.checks[id] === "blocked",
      );
      expect(final.stageEvidence).toEqual({
        [`checker:${blocked}`]: "local_block",
      });
      expect(final.admitted).toHaveLength(3);
      expect(t.model.validate).toHaveBeenCalledTimes(2);
      expect(await t.drafts()).toHaveLength(3);
    });
    it("records a checker preflight failure separately from exhausted provider recovery", async () => {
      const t = await fixture();
      t.model.preflight.validate.mockImplementationOnce(() => {
        throw new SocialPostError("INPUT_TOO_LARGE", 422);
      });
      for (let i = 0; i < 2; i++)
        t.model.validate.mockResolvedValueOnce({
          status: "invalid_response",
          observation: observation(manifest.checkerId),
        });
      await db.transaction(t.enqueue);
      await t.run();
      await t.run();
      await t.run();
      await t.run();
      const final = await t.run();
      expect(final.phase).toBe("completed");
      expect(Object.values(final.stageEvidence ?? {}).sort()).toEqual([
        "local_preflight_failure",
        "recovery_exhausted",
      ]);
      expect(final.admitted.map((a) => a.outcome)).toEqual([
        "response",
        "known_invalid_response",
        "known_invalid_response",
        "response",
      ]);
      expect(t.model.validate).toHaveBeenCalledTimes(3);
      expect(t.reserve).toHaveBeenCalledTimes(1);
    });
    it("keeps noncontent evidence of negative preparation and insufficient retrieval", async () => {
      const t = await fixture("brand_only");
      t.prepared.conflicts.push({
        factIds: ["brand-name"],
        verdict: "conflict",
        reason: "example",
      });
      await db.transaction(t.enqueue);
      expect((await t.run()).stageEvidence).toEqual({
        "checker:prepare": "negative_preparation",
      });
      const rag = await fixture("rag");
      rag.retrieval.rank.mockResolvedValueOnce([]);
      await db.transaction(rag.enqueue);
      expect((await rag.run()).stageEvidence).toEqual({
        "embedding:query": "insufficient_examples",
      });
      expect(rag.model.prepare).not.toHaveBeenCalled();
    });
    it("distinguishes invalid vectors from an unavailable retriever without repeating a paid query", async () => {
      const invalid = await fixture("rag");
      invalid.model.embedQuery.mockResolvedValueOnce(
        response([0, 0], manifest.embeddingId),
      );
      await db.transaction(invalid.enqueue);
      const done = await invalid.run();
      expect(done.stageEvidence).toEqual({
        "embedding:query": "recovery_exhausted",
      });
      expect(done.admitted[0].outcome).toBe("known_invalid_response");
      expect(invalid.retrieval.rank).not.toHaveBeenCalled();
      const down = await fixture("rag");
      down.retrieval.rank.mockRejectedValueOnce(
        new SocialPostError("RETRIEVAL_UNAVAILABLE", 503),
      );
      await db.transaction(down.enqueue);
      const unavailable = await down.run();
      expect(unavailable.stageEvidence).toEqual({
        "embedding:query": "retrieval_unavailable",
      });
      expect(unavailable.admitted[0].outcome).toBe("response");
      for (const job of [invalid, down]) {
        expect((await job.run()).phase).toBe("failed");
        expect(job.model.embedQuery).toHaveBeenCalledTimes(1);
        expect(job.model.prepare).not.toHaveBeenCalled();
        expect(job.retrieval.reserve).toHaveBeenCalledTimes(1);
      }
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
