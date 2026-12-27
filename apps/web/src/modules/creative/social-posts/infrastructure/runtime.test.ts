import { randomUUID } from "node:crypto";
import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import * as db from "@/lib/db";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { socialIdentity } from "@/modules/identity/application/social-access";
import {
  capabilities,
  generation,
  isolated,
  nativeEnabled,
  request,
  response,
  tenant,
  workflow,
} from "@/test/social-posts/retrieval-runtime.postgres.test";
import type { SocialAccess } from "../application/ports";
import * as retrieval from "../application/rag-preparation";
import { confirmedContext } from "../domain/context";
import * as operations from "../domain/operations";
import * as modelRuntime from "./model-runtime";
import * as readiness from "./readiness";
import {
  enqueueSocialWork,
  replayGenerationQuote,
  socialServices,
  socialWorkerRuntime,
} from "./runtime";
import * as late from "./social-reconciliation";
import {
  loadContext,
  saveConfirmed,
  savePreparation,
  savePreview,
} from "./source-repository";

function configure() {
  vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "60");
  vi.stubEnv("SOCIAL_DEPLOYMENT_ID", "local");
  vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "v");
  vi.stubEnv("SOCIAL_POLICY_VERSION", "v");
  vi.stubEnv("DATASETS_ENABLED", "true");
  vi.stubEnv("DATASET_EMBEDDING_MODEL", "e");
  vi.stubEnv("DATASET_MAX_AI_CALLS", "1");
  vi.spyOn(modelRuntime, "loadSocialModelConfig").mockReturnValue({
    enabled: true,
    pins: {
      generationProvider: "fixture",
      checkerProvider: "fixture",
      embeddingProvider: "fixture",
      embeddingVersion: "e1",
    },
    manifest: {
      version: "v",
      promptVersion: "social-prompts-v1",
      schemaVersion: "social-schemas-v1",
      budgetVersion: "social-limits-v1",
      generationId: "fixture/g",
      checkerId: "fixture/c",
      generationServedId: "g",
      checkerServedId: "c",
      embeddingId: "fixture/e",
      embeddingServedId: "e",
      dimensions: 3,
      contextWindow: 32000,
      framingTokenReserve: 32,
      inputBudgetVersion: "utf8-bytes-v1",
    },
    generator: new MockLanguageModelV4(),
    checker: new MockLanguageModelV4(),
    embedding: new MockEmbeddingModelV4(),
  });
}
describe("social service composition", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  it("fails closed on cold and repeated construction without live probes", async () => {
    const transport = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("no network"));
    vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", "");
    vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "60");
    vi.stubEnv("SOCIAL_DEPLOYMENT_ID", "local");
    vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "v");
    vi.stubEnv("SOCIAL_POLICY_VERSION", "v");
    for (const build of [
      socialServices,
      socialServices,
      (await import("./runtime")).socialServices,
    ]) {
      expect(() => build("x")).toThrow("FOUNDATION_UNAVAILABLE");
      expect(() => build("linkedin")).toThrow("FOUNDATION_UNAVAILABLE");
    }
    expect(transport).not.toHaveBeenCalled();
  });
  it("constructs fresh retrieval adapters directly for each request without startup registration", () => {
    configure();
    const first = socialServices("x");
    const second = socialServices("x");
    expect(first.retrieval?.stage.reserve).toBeTypeOf("function");
    expect(first.policy.retrieval).toBe(first.retrieval?.sources);
    expect(second.retrieval?.canRetrieve).toBeTypeOf("function");
    expect(second.retrieval).not.toBe(first.retrieval);
  });
  it("isolates faulty retrieval factories from the approved text model", () => {
    configure();
    const factory = vi
      .spyOn(retrieval, "createSocialRetrieval")
      .mockImplementationOnce(() => {
        throw new Error("retrieval unavailable");
      })
      .mockReturnValueOnce({
        sources: {},
        stage: {},
        canRetrieve: async () => true,
      } as unknown as ReturnType<typeof retrieval.createSocialRetrieval>);
    for (let i = 0; i < 2; i++) {
      const runtime = socialServices("x");
      expect(runtime.model.available("x", "brand_only")).toBe(true);
      expect(runtime.retrieval).toBeUndefined();
      expect(runtime.policy.retrieval).toBeUndefined();
    }
    expect(factory).toHaveBeenCalledTimes(2);
  });
  it("distinguishes an actor denial from a failed dispatch service", async () => {
    configure();
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    vi.stubEnv("INTERNAL_JOB_TOKEN", "fixture".repeat(6));
    const service = serviceCapabilityForCli("creative.jobs.run");
    vi.spyOn(db, "getDb").mockReturnValue({} as db.AppDb);
    const createRunner = vi.spyOn(operations, "createSocialTextRunner");
    socialWorkerRuntime(service, "x");
    const { authorize } = createRunner.mock.calls[0][0];
    const tx = {} as db.AppTx;
    const id = {
      workspaceId: "workspace",
      actorId: "actor",
      operationId: "job",
    };
    const outage = new IdentityError("PROVIDER_UNAVAILABLE", "unavailable");
    vi.spyOn(socialIdentity, "authorizeDispatch")
      .mockRejectedValueOnce(new IdentityError("NOT_FOUND", "removed"))
      .mockRejectedValueOnce(
        new IdentityError("FORBIDDEN", "Social permission required."),
      )
      .mockRejectedValueOnce(outage)
      .mockRejectedValueOnce(new IdentityError("FORBIDDEN", "disabled"));
    for (let denial = 0; denial < 2; denial++)
      await expect(authorize(tx, id)).rejects.toMatchObject({
        code: "DISPATCH_DENIED",
        status: 403,
      });
    await expect(authorize(tx, id)).rejects.toBe(outage);
    vi.stubEnv("INTERNAL_JOB_SCOPES", "");
    await expect(authorize(tx, id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("checks scoped proof and Dataset pins at each dispatch but only checks allowance for new retrieval", async () => {
    configure();
    const runtime = socialServices("x");
    expect(runtime.policy.policyVersion).toBe("v2@v");
    expect(runtime.policy.pins?.embeddingVersion).toBe("e1");
    const access = {
      permission: "generate",
      workspaceId: "workspace",
    } as SocialAccess;
    const tx = {} as db.AppTx;
    const selection = {
      platform: "x" as const,
      subject: { brandId: "brand", productId: null, speakerId: null },
    };
    const probe = vi
      .spyOn(readiness, "socialModeHealth")
      .mockResolvedValue(
        {} as NonNullable<
          Awaited<ReturnType<typeof readiness.socialModeHealth>>
        >,
      );
    const legacy = vi.spyOn(readiness, "socialHealth");
    if (!runtime.retrieval) throw new Error("Missing retrieval");
    const canRetrieve = vi
      .spyOn(runtime.retrieval, "canRetrieve")
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    const gate = (preparing = false) =>
      runtime.gates(tx, access, "rag", selection, preparing, ["excluded"]);
    await gate(true);
    expect(canRetrieve).toHaveBeenCalledWith(tx, access, selection, [
      "excluded",
    ]);
    await gate();
    expect(canRetrieve).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(
      tx,
      "workspace",
      "x",
      "rag",
      runtime.policy,
    );
    await expect(gate(true)).rejects.toThrow("FOUNDATION_UNAVAILABLE");
    for (const [key, value] of [
      ["DATASETS_ENABLED", "false"],
      ["DATASET_EMBEDDING_MODEL", "other"],
      ["DATASET_MAX_AI_CALLS", "0"],
    ]) {
      const previous = process.env[key];
      vi.stubEnv(key, value);
      await expect(gate()).rejects.toThrow("FOUNDATION_UNAVAILABLE");
      await runtime.gates(tx, access, "brand_only", selection);
      vi.stubEnv(key, previous);
    }
    probe.mockResolvedValueOnce(null);
    await expect(gate()).rejects.toThrow("FOUNDATION_UNAVAILABLE");
    expect(legacy).not.toHaveBeenCalled();
  });
  it("wires the scoped late-evidence callback and identical model pins into the worker", () => {
    configure();
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    vi.stubEnv("INTERNAL_JOB_TOKEN", "fixture".repeat(6));
    const service = serviceCapabilityForCli("creative.jobs.run");
    const local = {} as db.AppDb;
    vi.spyOn(db, "getDb").mockReturnValue(local);
    const reconcile = vi.fn(async () => {});
    const resolver = vi
      .spyOn(late, "createSocialReconciler")
      .mockReturnValue(reconcile);
    const runner = vi.spyOn(operations, "createSocialTextRunner");
    const rt = socialWorkerRuntime(service, "x");
    expect(resolver).toHaveBeenCalledWith(local, service);
    expect(runner.mock.calls[0][0].reconcile).toBe(reconcile);
    expect(runner.mock.calls[0][0].pins).toBe(rt.policy.pins);
    expect(rt.modeReady("rag")).toBe(true);
    vi.stubEnv("DATASETS_ENABLED", "false");
    expect(rt.modeReady("rag")).toBe(false);
    expect(rt.modeReady("brand_only")).toBe(true);
  });
  it("requires an authenticated service capability before consulting policy", () => {
    expect(() =>
      socialWorkerRuntime(
        { purpose: "creative.jobs.run" } as ServiceCapability,
        "x",
      ),
    ).toThrow("Service purpose");
  });
});

it.runIf(nativeEnabled)(
  "requires scoped health and replays an authorized refinement after a later edit without a second hold or model call",
  async () => {
    await isolated(false, async (client, transport) => {
      const { runSocialBatch } = await import("./social-worker");
      const { requireActor } = await import("@/lib/auth/actor");
      const { revisionCommand } = await import(
        "../presentation/revision-commands"
      );
      const t = await tenant(client);
      const { workspaceId, command } = t;
      const service = serviceCapabilityForCli("creative.jobs.run");
      // This test isolates replay at the composition boundary. Real health
      // emission is covered by the integrated worker suite.
      const health = vi
        .spyOn(readiness, "socialModeHealth")
        .mockResolvedValue(null);
      try {
        expect((await capabilities(workspaceId)).status).toBe(503);
        health.mockResolvedValue(
          {} as NonNullable<
            Awaited<ReturnType<typeof readiness.socialModeHealth>>
          >,
        );
        expect(await (await capabilities(workspaceId)).json()).toEqual({
          available: true,
          modes: ["brand_only"],
        });
        const { revisionId, setId } = await workflow(
          client,
          t,
          transport,
          "brand_only",
        );
        const [original] =
          await client`select context_id from creative_social_revisions where workspace_id=${workspaceId} and revision_id=${revisionId}`;
        const contextId: string = original.context_id;
        async function selectionVersion() {
          const [row] =
            await client`select max(version) as version from creative_social_selections where workspace_id=${workspaceId} and set_id=${setId}`;
          return Number(row.version);
        }
        const refine = {
          revisionId,
          expectedSelectionVersion: await selectionVersion(),
          processing: "allowed" as const,
          instruction: "Keep it short.",
        };
        const operationId = randomUUID();
        const access = await db
          .getDb()
          .transaction(async (tx) =>
            socialIdentity.authorize(
              tx,
              { actor: await requireActor({ tx }), workspaceId },
              "generate",
            ),
          );
        const prior = (input = refine) =>
          db
            .getDb()
            .transaction((tx) =>
              replayGenerationQuote(tx, access, operationId, contextId, input),
            );
        expect(await prior()).toBeNull();
        const quote = await command("generationQuote", contextId, {
          operationId,
          refine,
        });
        expect(await prior()).toEqual(quote);
        const creditExpiry = (expired: boolean) => client`
          update billing_credit_lots l
          set expires_at=case when ${expired} then now()-interval '1 day' end
          from billing_quotes q where q.id=${quote.quoteId} and q.account_id=l.account_id`;
        const quotes = () => client`
          select id,expires_at::text,accepted_operation_id from billing_quotes
          where workspace_id=${workspaceId} order by id`;
        const before = await quotes();
        await creditExpiry(true);
        await expect(prior()).rejects.toMatchObject({
          code: "INSUFFICIENT_CREDITS",
        });
        expect(await quotes()).toEqual(before);
        await creditExpiry(false);
        const originalExpiry = before.find(
          (row) => row.id === quote.quoteId,
        )?.expires_at;
        await client`update billing_quotes set expires_at=now()-interval '1 second'
          where id=${quote.quoteId}`;
        const expired = await quotes();
        await expect(prior()).rejects.toMatchObject({
          code: "IDEMPOTENCY_CONFLICT",
        });
        expect(await quotes()).toEqual(expired);
        await client`update billing_quotes set expires_at=${originalExpiry}::timestamptz
          where id=${quote.quoteId}`;
        expect(await prior()).toEqual(quote);
        const replay = (quoteId = quote.quoteId) =>
          db
            .getDb()
            .transaction((tx) =>
              enqueueSocialWork(tx, access, operationId, quoteId),
            );
        vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "other");
        await expect(replay()).rejects.toThrow("SETTLEMENT_POLICY_UNAVAILABLE");
        expect(
          await client`select id from billing_operations where workspace_id=${workspaceId}`,
        ).toHaveLength(2);
        vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "v1");
        const submit = { operationId, quoteId: quote.quoteId, consent: true };
        await command("run", "", submit);
        vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "other");
        await expect(
          socialWorkerRuntime(service, "x").runner.runStep({
            workspaceId,
            actorId: t.actorId,
            operationId,
          }),
        ).rejects.toThrow("SETTLEMENT_POLICY_UNAVAILABLE");
        expect(transport).toHaveBeenCalledTimes(5);
        vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "v1");
        const refined = await response("generate").json();
        refined.content[0].text = JSON.stringify({
          ...generation,
          variants: [generation.variants[0]],
        });
        transport
          .mockResolvedValueOnce(Response.json(refined))
          .mockResolvedValueOnce(response("validate"));
        for (let i = 0; i < 2; i++)
          expect((await runSocialBatch(service)).claimed).toBe(1);
        const [child] =
          await client`select revision_id,variant_id from creative_social_revisions where workspace_id=${workspaceId} and parent_id=${revisionId} and is_head`;
        expect(child).toBeDefined();
        const res = await revisionCommand("edit")(
          request(
            "edit",
            {
              workspaceId,
              operationId: randomUUID(),
              revisionId: child.revision_id,
              expectedSelectionVersion: await selectionVersion(),
              body: "Newer version.",
            },
            "PATCH",
          ),
          { params: Promise.resolve({ id: child.variant_id }) },
        );
        expect(res.status).toBe(200);
        vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "other");
        await creditExpiry(true);
        expect(await prior()).toEqual(quote);
        expect(await replay()).toMatchObject({
          purpose: "refine",
          phase: "completed",
          checks: {},
        });
        await expect(
          prior({ ...refine, instruction: "Changed." }),
        ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
        await expect(replay(randomUUID())).rejects.toThrow(
          "IDEMPOTENCY_CONFLICT",
        );
        await client`update creative_social_permissions set can_read=false,version=version+1 where workspace_id=${workspaceId}`;
        await expect(prior()).rejects.toThrow();
        await expect(replay()).rejects.toThrow();
        expect(
          await client`select id from billing_operations where workspace_id=${workspaceId}`,
        ).toHaveLength(3);
        expect(transport).toHaveBeenCalledTimes(7);
      } finally {
        health.mockRestore();
      }
    });
  },
  60000,
);

it.runIf(nativeEnabled)(
  "pins new legacy-context quotes and rejects a rotated unpinned hold before first evidence",
  async () => {
    await isolated(false, async (client, transport) => {
      const scope = await tenant(client);
      const { workspaceId, actorId, command } = scope;
      const health = vi
        .spyOn(readiness, "socialModeHealth")
        .mockResolvedValue(
          {} as NonNullable<
            Awaited<ReturnType<typeof readiness.socialModeHealth>>
          >,
        );
      try {
        const { revisionId } = await workflow(
          client,
          scope,
          transport,
          "brand_only",
        );
        const [original] = await client`
          select context_id from creative_social_revisions
          where workspace_id=${workspaceId} and revision_id=${revisionId}`;
        const legacyId = randomUUID();
        await db.getDb().transaction(async (tx) => {
          const saved = await loadContext(tx, workspaceId, original.context_id);
          if (saved.stage !== "confirmed" || !saved.parentId)
            throw new Error("Expected a confirmed generation context");
          const preview = await loadContext(tx, workspaceId, saved.parentId);
          if (preview.stage !== "preview")
            throw new Error("Expected a preview");
          const prepId = randomUUID();
          const previewId = randomUUID();
          const { examples: _examples, ...prepInput } = preview.context;
          const legacyScope = { workspaceId, actorId };
          await savePreparation(tx, legacyScope, {
            ...prepInput,
            id: prepId,
            policyVersion: "v1",
            candidates: [],
          });
          await savePreview(tx, legacyScope, prepId, {
            ...preview.context,
            id: previewId,
            policyVersion: "v1",
          });
          const { signature: _signature, ...input } = saved.context;
          await saveConfirmed(
            tx,
            { workspaceId, actorId },
            previewId,
            confirmedContext({ ...input, id: legacyId, policyVersion: "v1" }),
          );
        });
        const operationId = randomUUID();
        const { quoteId } = await command("generationQuote", legacyId, {
          operationId,
        });
        const submit = { operationId, quoteId, consent: true };
        await command("run", "", submit);
        const [audit] =
          await client`delete from identity_audit_events where id=${quoteId}
          returning metadata`;
        // A retained legacy hold has no quote audit and no prior delivery receipt.
        vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "rotated");
        const service = serviceCapabilityForCli("creative.jobs.run");
        const locator = { workspaceId, actorId, operationId };
        const run = () =>
          socialWorkerRuntime(service, "x").runner.runStep(locator);
        await expect(run()).rejects.toThrow("SETTLEMENT_POLICY_UNAVAILABLE");
        expect(await command("run", "", submit)).toMatchObject({
          phase: "queued",
        });
        await client`update creative_social_text_operations set state=jsonb_set(state,'{deadline}','1')
          where workspace_id=${workspaceId} and operation_id=${operationId}`;
        await expect(run()).rejects.toThrow("SETTLEMENT_POLICY_UNAVAILABLE");
        expect(
          await client`select state->>'phase' as phase, state->'admitted' as attempts
          from creative_social_text_operations where operation_id=${operationId}`,
        ).toEqual([{ phase: "queued", attempts: [] }]);
        expect(
          await client`select id from billing_operations where quote_id=${quoteId}
          and state='reserved'`,
        ).toHaveLength(1);
        expect(
          await client`select evidence_id from creative_social_delivery_receipts
          where operation_id=${operationId}`,
        ).toHaveLength(0);
        expect(transport).toHaveBeenCalledTimes(5);
        expect(audit?.metadata).toMatchObject({
          policyVersion: "v1",
          settlementPolicyVersion: "v1",
        });
      } finally {
        health.mockRestore();
      }
    });
  },
  60000,
);
