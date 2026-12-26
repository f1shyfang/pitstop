import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { closeDb, getDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  capabilities,
  isolated,
  nativeEnabled,
  request,
  response,
  signIn,
  tenant,
  workflow,
} from "./retrieval-runtime.postgres.test";

it.runIf(nativeEnabled)(
  "drains, validates and settles three text-only variants independently for two workspaces",
  async () => {
    await isolated(false, async (db, transport) => {
      const { runSocialBatch } = await import(
        "@/modules/creative/social-posts/infrastructure/social-worker"
      );
      const first = await tenant(db, "x", { textOnly: true }),
        second = await tenant(db, "x", { textOnly: true });
      expect(process.env.DATASET_MAX_AI_CALLS).toBe("0");
      expect(
        await db`select 1 from creative_social_rollouts where rag`,
      ).toHaveLength(0);
      // A misrouted example read must fail even on an empty corpus.
      await db`alter table dataset_embeddings rename to absent_embeddings`;
      await db`alter table dataset_posts rename to absent_posts`;
      const ready = { available: true, modes: ["brand_only"] };
      expect((await capabilities(first.workspaceId)).status).toBe(404);
      for (const t of [first, second]) {
        signIn(t.clerkId);
        expect(await (await capabilities(t.workspaceId)).json()).toEqual(ready);
        const result = await workflow(db, t, transport, "brand_only");
        await closeDb();
        expect((await result.exportText()).status).toBe(200);
        await runSocialBatch(serviceCapabilityForCli("creative.jobs.run"));
        const [lot] =
          await db`select captured::int, reserved::int from billing_credit_lots where account_id=${t.account}`;
        expect(lot).toMatchObject({ captured: 2, reserved: 0 });
        await db`update creative_social_rollouts set brand_only=false where workspace_id=${t.workspaceId}`;
        expect((await capabilities(t.workspaceId)).status).toBe(503);
        await db`update creative_social_permissions set can_read=false, version=version+1 where workspace_id=${t.workspaceId}`;
        expect((await result.exportText()).status).toBe(403);
      }
      expect(transport).toHaveBeenCalledTimes(10);
      expect(
        await db`select workspace_id from creative_social_attempt_receipts where step like 'embedding:%'`,
      ).toHaveLength(0);
      expect(
        await db`select workspace_id from creative_social_acceptances`,
      ).toHaveLength(2);
    });
  },
  90000,
);

it.runIf(nativeEnabled)(
  "rolls back a failed local rollout transaction without side effects",
  async () => {
    await isolated(false, async (db, transport) => {
      const { workspaceId } = await tenant(db, "x", { textOnly: true });
      const operationId = randomUUID();
      await expect(
        getDb().transaction(async (tx) => {
          await tx.execute(
            sql`update creative_social_rollouts set brand_only=false where workspace_id=${workspaceId}`,
          );
          throw new Error(operationId);
        }),
      ).rejects.toThrow(operationId);
      expect((await capabilities(workspaceId)).status).toBe(200);
      vi.stubEnv("SOCIAL_GENERATION_MODEL_EVIDENCE", "");
      expect((await capabilities(workspaceId)).status).toBe(503);
      expect(transport).not.toHaveBeenCalled();
      expect(await db`select id from billing_operations`).toHaveLength(0);
    });
  },
  60000,
);

it.runIf(nativeEnabled)(
  "stops work before dispatch, rejects changed inputs and releases a cancelled hold after restart",
  async () => {
    await isolated(false, async (db, transport) => {
      const { runSocialBatch } = await import(
        "@/modules/creative/social-posts/infrastructure/social-worker"
      );
      const { workspaceId, brandId, command, account } = await tenant(db, "x", {
        textOnly: true,
      });
      const { socialCommand } = await import(
        "@/modules/creative/social-posts/presentation/commands"
      );
      const original = await command("create", "", {
        operationId: randomUUID(),
        fields: {
          platform: "x",
          subject: { brandId, productId: null, speakerId: null },
          audience: "writers",
          topic: "tools",
          objective: "teach",
          takeaway: "start",
        },
      });
      const patch = {
        operationId: randomUUID(),
        expectedHeadVersion: original.headVersion,
        fields: { topic: "Better tools" },
      };
      const brief = await command("edit", original.id, patch, "PATCH");
      expect(brief).toEqual({
        ...original,
        revision: patch.operationId,
        headVersion: original.headVersion + 1,
        topic: patch.fields.topic,
      });
      expect(await command("edit", original.id, patch, "PATCH")).toEqual(brief);
      expect(await command("brief", brief.id, {}, "GET")).toEqual(brief);
      const changedPatch = await socialCommand("edit")(
        request(
          "edit",
          { workspaceId, ...patch, fields: { topic: null } },
          "PATCH",
        ),
        { params: Promise.resolve({ id: brief.id }) },
      );
      expect(changedPatch.status).toBe(409);
      const operationId = randomUUID();
      const input = {
        operationId,
        briefRevision: brief.revision,
        mode: "brand_only",
        exclusions: [],
        briefProcessing: "allowed",
      };
      const quote = await command("preparationQuote", brief.id, input);
      const retry = await command("preparationQuote", brief.id, input);
      expect(retry.quoteId).toBe(quote.quoteId);
      const conflict = await socialCommand("preparationQuote")(
        request("quote", { ...input, workspaceId, exclusions: ["new"] }),
        { params: Promise.resolve({ id: brief.id }) },
      );
      expect(conflict.status).toBe(409);
      const job = await command("prepare", brief.id, {
        operationId,
        quoteId: quote.quoteId,
        consent: true,
      });
      await db`update creative_social_rollouts set brand_only=false where workspace_id=${workspaceId}`;
      await closeDb();
      const step = () =>
        runSocialBatch(serviceCapabilityForCli("creative.jobs.run"));
      await step();
      expect(transport).not.toHaveBeenCalled();
      for (let i = 0; i < 2; i++) {
        const result = await command("cancel", operationId, {
          version: job.version,
        });
        expect(result.phase).toBe("cancelled");
      }
      await closeDb();
      const approved = JSON.parse(
        process.env.SOCIAL_GENERATION_MODEL_MANIFEST ?? "{}",
      );
      vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", "");
      vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "v2");
      vi.stubEnv("SOCIAL_SETTLEMENT_HISTORY", "[]");
      await step();
      expect(
        await db`select reserved::int from billing_credit_lots where account_id=${account}`,
      ).toEqual([{ reserved: 1 }]);
      vi.stubEnv(
        "SOCIAL_SETTLEMENT_HISTORY",
        JSON.stringify([
          {
            platform: "x",
            stagePlanVersion: "social-text-v1",
            settlementPolicyVersion: "v1",
            manifest: {
              version: approved.version,
              generationId: approved.generator.id,
              generationServedId: approved.generator.servedId,
              checkerId: approved.checker.id,
              checkerServedId: approved.checker.servedId,
            },
          },
        ]),
      );
      await step();
      await step();
      expect(
        await db`select captured::int,reserved::int,available::int from billing_credit_lots where account_id=${account}`,
      ).toEqual([{ captured: 0, reserved: 0, available: 100 }]);
      expect(transport).not.toHaveBeenCalled();
    });
  },
  60000,
);

it.runIf(nativeEnabled)(
  "refines just the selected variant and invalidates the old export",
  async () => {
    await isolated(false, async (db, transport) => {
      const { generation } = await import("./retrieval-runtime.postgres.test");
      const { runSocialBatch } = await import(
        "@/modules/creative/social-posts/infrastructure/social-worker"
      );
      const t = await tenant(db, "x", { textOnly: true });
      const current = await workflow(db, t, transport, "brand_only");
      const [row] =
        await db`select r.context_id, s.version from creative_social_revisions r join creative_social_selections s using(workspace_id,set_id,revision_id)
    where r.workspace_id=${t.workspaceId} and r.revision_id=${current.revisionId} order by s.version desc limit 1`;
      const operationId = randomUUID();
      const quoteInput = {
        operationId,
        refine: {
          revisionId: current.revisionId,
          expectedSelectionVersion: row.version,
          instruction: "Give one alternative.",
          processing: "allowed",
        },
      };
      const price = () =>
        t.command("generationQuote", row.context_id, quoteInput);
      const quote = await price();
      const submit = { operationId, quoteId: quote.quoteId, consent: true };
      await t.command("run", "", submit);
      // A retrieval-only rotation cannot invalidate text admission or replay.
      vi.stubEnv(
        "SOCIAL_GENERATION_EMBEDDING",
        JSON.stringify({
          id: "openai/vector",
          servedId: "vector",
          provider: "openai",
          version: "v2",
          dimensions: 3,
        }),
      );
      expect(await (await capabilities(t.workspaceId)).json()).toEqual({
        available: true,
        modes: ["brand_only"],
      });
      const reply = await response("generate").json();
      const body = "Build a small habit this week.";
      reply.content[0].text = JSON.stringify({
        schemaVersion: 1,
        variants: [{ ...generation.variants[0], text: body }],
      });
      transport
        .mockResolvedValueOnce(Response.json(reply))
        .mockResolvedValueOnce(response("validate"));
      for (let i = 0; i < 2; i++)
        await runSocialBatch(serviceCapabilityForCli("creative.jobs.run"));
      const status = await t.command("status", operationId, {}, "GET");
      expect(status.phase).toBe("completed");
      expect(status.variants).toHaveLength(1);
      expect(status.variants[0]).toMatchObject({
        body,
        variantId: current.variantId,
      });
      expect(status.variants[0].revisionId).not.toBe(current.revisionId);
      await closeDb();
      const replay = async () => {
        expect(await price()).toEqual(quote);
        expect(await t.command("run", "", submit)).toEqual({
          operationId,
          version: status.version,
          phase: "completed",
          purpose: "refine",
          checks: {},
        });
      };
      await replay();
      const { socialCommand } = await import(
        "@/modules/creative/social-posts/presentation/commands"
      );
      const conflict = await socialCommand("generationQuote")(
        request("quote", {
          workspaceId: t.workspaceId,
          ...quoteInput,
          refine: {
            ...quoteInput.refine,
            instruction: "Changed after publication.",
          },
        }),
        { params: Promise.resolve({ id: row.context_id }) },
      );
      expect(conflict.status).toBe(409);
      const changed = await socialCommand("run")(
        request("run", {
          workspaceId: t.workspaceId,
          ...submit,
          quoteId: randomUUID(),
        }),
        { params: Promise.resolve({}) },
      );
      expect(changed.status).toBe(409);
      const original = await t.command("status", current.setId, {}, "GET");
      expect(original.variants).toHaveLength(3);
      expect(original.variants[0]).toEqual(status.variants[0]);
      expect(original.checks[status.variants[0].revisionId]).toBe("valid");
      expect(original.checks[current.revisionId]).toBeUndefined();
      const { revisionCommand } = await import(
        "@/modules/creative/social-posts/presentation/revision-commands"
      );
      const child = status.variants[0];
      const editedBody = "Start with a short routine.";
      const edit = await revisionCommand("edit")(
        request(
          "edit",
          {
            workspaceId: t.workspaceId,
            operationId: randomUUID(),
            revisionId: child.revisionId,
            expectedSelectionVersion: child.selection.version,
            body: editedBody,
          },
          "PATCH",
        ),
        { params: Promise.resolve({ id: child.variantId }) },
      );
      expect(edit.status).toBe(200);
      const edited = await edit.json();
      await replay();
      for (const id of [current.setId, operationId]) {
        const run = await t.command("status", id, {}, "GET");
        expect(run.variants[0]).toMatchObject({
          revisionId: edited.revisionId,
          selection: edited.selection,
          body: editedBody,
        });
        expect(run.checks[edited.revisionId]).toBe("unavailable");
        expect(run.checks[child.revisionId]).toBeUndefined();
        expect(run.checks[current.revisionId]).toBeUndefined();
      }
      expect(transport).toHaveBeenCalledTimes(7);
      expect((await current.exportText()).status).toBe(409);
      expect(
        await db`select id from billing_quotes where account_id=${t.account}`,
      ).toHaveLength(3);
      expect(
        await db`select operation_id from billing_ledger where account_id=${t.account} and event_kind='captured'`,
      ).toHaveLength(3);
      expect(
        await db`select revision_id from creative_social_revisions where set_id=${current.setId} and is_head`,
      ).toHaveLength(3);
      expect(
        await db`select captured::int,reserved::int from billing_credit_lots where account_id=${t.account}`,
      ).toEqual([{ captured: 3, reserved: 0 }]);
    });
  },
  60000,
);

it.runIf(nativeEnabled)(
  "withholds superseded drafts and erases the recovered set after unbinding without fresh spend",
  async () => {
    await isolated(false, async (db, transport) => {
      const t = await tenant(db, "x", { textOnly: true });
      const { workspaceId, actorId, command } = t;
      const { setId, revisionId, variantId, exportText } = await workflow(
        db,
        t,
        transport,
        "brand_only",
      );
      const { revisionCommand } = await import(
        "@/modules/creative/social-posts/presentation/revision-commands"
      );
      const { runSocialBatch } = await import(
        "@/modules/creative/social-posts/infrastructure/social-worker"
      );
      const before = await command("status", setId, {}, "GET");
      const expectedSelectionVersion = before.variants[0].selection.version;
      const revise = async (
        action: Parameters<typeof revisionCommand>[0],
        id: string,
        data: object,
      ) => {
        const res = await revisionCommand(action)(
          request(action, { workspaceId, ...data }),
          { params: Promise.resolve({ id }) },
        );
        const value = await res.json();
        expect(res.status, `${action} ${value.error?.code ?? ""}`).toBe(200);
        return value;
      };
      const operationId = randomUUID();
      const { quoteId } = await revise("recoveryQuote", revisionId, {
        operationId,
        expectedSelectionVersion,
        processing: "allowed",
      });
      await revise("recover", revisionId, {
        operationId,
        quoteId,
        expectedSelectionVersion,
        consent: true,
      });
      transport.mockResolvedValueOnce(response("prepare"));
      await runSocialBatch(serviceCapabilityForCli("creative.jobs.run"));
      const review = await command("preview", operationId, {});
      expect(review.examples).toEqual([]);
      const { contextId } = await command("confirm", review.previewId, {
        operationId: randomUUID(),
        signature: review.signature,
        confirmed: true,
      });
      const recovered = await revise("adopt", variantId, {
        operationId: randomUUID(),
        expectedSelectionVersion,
        revisionId,
        contextId,
      });
      expect(await command("status", setId, {}, "GET")).toStrictEqual({
        operationId: setId,
        phase: "completed",
        purpose: "full",
        version: before.version,
        superseded: true,
      });
      expect((await exportText()).status).toBe(409);
      const { POST } = await import(
        "@/app/api/identity/social-permissions/route"
      );
      const { requireActor } = await import("@/lib/auth/actor");
      const { bindDatasetWorkspaceWithDb } = await import(
        "@/modules/identity/application/dataset-bindings"
      );
      const grant = await POST(
        new Request(
          `https://social.test/api/identity/social-permissions?workspaceId=${workspaceId}`,
          {
            method: "POST",
            headers: {
              origin: "https://social.test",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              actorId,
              expectedVersion: 1,
              write: true,
              read: false,
              generate: false,
            }),
          },
        ),
      );
      expect(grant.status).toBe(200);
      expect((await capabilities(workspaceId)).status).toBe(403);
      expect((await exportText()).status).toBe(403);
      await bindDatasetWorkspaceWithDb(
        getDb(),
        await requireActor(),
        workspaceId,
        { datasetWorkspaceId: t.dataset, expectedVersion: 1, enabled: false },
      );
      const erase = {
        operationId: randomUUID(),
        expectedSelectionVersion: recovered.selection.version,
      };
      for (let i = 0; i < 2; i++)
        expect(await revise("erase", setId, erase)).toStrictEqual({
          setId,
          archived: true,
          erased: true,
        });
      expect(await db`select 1 from creative_social_revisions`).toHaveLength(0);
      expect(await db`select 1 from creative_social_contexts`).toHaveLength(0);
      expect(await db`select 1 from creative_social_acceptances`).toHaveLength(
        0,
      );
      for (const table of [
        "creative_social_operation_work",
        "creative_social_brief_versions",
        "creative_social_briefs",
      ])
        expect(await db`select 1 from ${db(table)}`).toHaveLength(0);
      // Migration 0060 requires a result on completed jobs. Assert the exact
      // noncontent settlement proof, including absence of candidates and text.
      const preparation = {
        preparation: {
          conflictsCompleted: true,
          relevanceCompleted: true,
          conflicts: [],
          relevance: [],
        },
      };
      expect(
        await db`select result from creative_social_text_operations order by state->>'purpose'`,
      ).toEqual([
        {
          result: {
            variants: Array.from({ length: 3 }, () => ({
              revisionId: expect.any(String),
              validation: { signature: expect.any(String), findings: [] },
            })),
          },
        },
        { result: preparation },
        { result: preparation },
      ]);
      expect(
        await db`select captured::int,reserved::int from billing_credit_lots where account_id=${t.account}`,
      ).toEqual([{ captured: 3, reserved: 0 }]);
      expect(transport).toHaveBeenCalledTimes(6);
    });
  },
  60000,
);
