import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { closeDb, getDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  capabilities,
  isolated,
  nativeEnabled,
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
      const first = await tenant(db),
        second = await tenant(db);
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
        await db`select workspace_id from creative_social_attempt_receipts where step='embedding'`,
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
      const { workspaceId } = await tenant(db);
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
      const { workspaceId, brandId, command, account } = await tenant(db);
      const { socialCommand } = await import(
        "@/modules/creative/social-posts/presentation/commands"
      );
      const { request } = await import("./retrieval-runtime.postgres.test");
      const brief = await command("create", "", {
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
      const { generation, response } = await import(
        "./retrieval-runtime.postgres.test"
      );
      const { runSocialBatch } = await import(
        "@/modules/creative/social-posts/infrastructure/social-worker"
      );
      const t = await tenant(db);
      const current = await workflow(db, t, transport, "brand_only");
      const [row] =
        await db`select r.context_id, s.version from creative_social_revisions r join creative_social_selections s using(workspace_id,set_id,revision_id)
    where r.workspace_id=${t.workspaceId} and r.revision_id=${current.revisionId} order by s.version desc limit 1`;
      const operationId = randomUUID();
      const quote = await t.command("generationQuote", row.context_id, {
        operationId,
        refine: {
          revisionId: current.revisionId,
          expectedSelectionVersion: row.version,
          instruction: "Give one alternative.",
          processing: "allowed",
        },
      });
      await t.command("run", "", {
        operationId,
        quoteId: quote.quoteId,
        consent: true,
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
      expect((await current.exportText()).ok).toBe(false);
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
  "replays a paid refinement and returns all three current slots from the original run",
  async () => {
    await isolated(false, async (db, transport) => {
      const t = await tenant(db);
      const original = await workflow(db, t, transport, "brand_only");
      const operationId = randomUUID();
      const { quoteId } = await t.command(
        "generationQuote",
        original.contextId,
        {
          operationId,
          refine: {
            revisionId: original.revisionId,
            expectedSelectionVersion: original.expectedSelectionVersion,
            instruction: "Make it practical.",
            processing: "allowed",
          },
        },
      );
      transport
        .mockResolvedValueOnce(response("refine"))
        .mockResolvedValueOnce(response("validate"));
      const submit = () =>
        t.command("run", "", { quoteId, operationId, consent: true });
      await submit();
      const refined = await original.drain(operationId);
      expect(refined.variants[0].revisionId).not.toBe(original.revisionId);
      expect(await submit()).toMatchObject({ operationId, phase: "completed" });
      const current = await t.command(
        "status",
        original.operationId,
        {},
        "GET",
      );
      expect(current.variants).toHaveLength(3);
      expect(current.variants[0]).toEqual(refined.variants[0]);
      expect(transport).toHaveBeenCalledTimes(7);
      const [lot] =
        await db`select captured::int,reserved::int from billing_credit_lots where account_id=${t.account}`;
      expect(lot).toMatchObject({ captured: 3, reserved: 0 });
    });
  },
  90000,
);
