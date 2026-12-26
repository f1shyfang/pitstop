import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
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

type Tenant = Awaited<ReturnType<typeof tenant>>;

// Generated fixtures only. Each post has its own approved current revision,
// recording rights, evidence and vector in the bound Dataset workspace.
async function record(
  db: Sql,
  dataset: string,
  body: string,
  platform: "x" | "linkedin" = "x",
) {
  const id = randomUUID(),
    revision = randomUUID(),
    recording = randomUUID();
  const observed = {
    body,
    platform,
    author: randomUUID(),
    completeness: "complete",
  };
  await db.begin(async (tx) => {
    await tx`insert into dataset_posts(id,workspace_id) values(${id},${dataset})`;
    await tx`insert into dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by)
 values(${revision},${dataset},${id},${JSON.stringify(observed)}::text::jsonb,'{}','approved','reviewer')`;
    await tx`update dataset_posts set current_revision_id=${revision} where id=${id}`;
    await tx`insert into dataset_embeddings(workspace_id,revision_id,model,content_hash,vector)
 values(${dataset},${revision},'vector','fixture','[1,0,0]'::vector)`;
    await tx`insert into dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,declaration,upload_state,permissions)
 values(${recording},${dataset},'uploader','sample.mp4','video/mp4',1,'sample','fixture rights','ready','{"internalReview":"allowed","downstreamUse":"allowed","externalModel":"allowed"}')`;
    await tx`insert into dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics)
 values(${dataset},${id},${recording},1,'post','[]','[]')`;
  });
  return {
    id,
    revoke: () =>
      db`update dataset_recordings set permissions=permissions-'externalModel',permission_version=permission_version+1 where id=${recording}`,
  };
}
async function examples(db: Sql, t: Tenant) {
  const first = await record(
    db,
    t.dataset,
    "List tomorrow’s priorities before leaving work.",
  );
  const second = await record(
    db,
    t.dataset,
    "Schedule a quiet hour for deep work.",
  );
  return { ids: [first.id, second.id], revoke: first.revoke };
}
async function probe(t: Tenant, rag: boolean) {
  const res = await capabilities(t.workspaceId);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(await res.json()).toEqual({
    available: true,
    modes: rag ? ["brand_only", "rag"] : ["brand_only"],
  });
}
async function queued(t: Tenant, mode: "rag" | "brand_only" = "rag") {
  const brief = await t.command("create", "", {
    operationId: randomUUID(),
    fields: {
      platform: "x",
      subject: { brandId: t.brandId, productId: null, speakerId: null },
      audience: "makers",
      topic: "work",
      objective: "inspire",
      takeaway: "start small",
    },
  });
  const { operationId, quoteId } = await t.command(
    "preparationQuote",
    brief.id,
    {
      operationId: randomUUID(),
      briefRevision: brief.revision,
      mode,
      exclusions: [],
      briefProcessing: "allowed",
    },
  );
  await t.command("prepare", brief.id, { operationId, quoteId, consent: true });
  return operationId as string;
}
async function step(limit?: number) {
  const { serviceCapabilityForCli } = await import("@/lib/jobs/service");
  const { runSocialBatch } = await import(
    "@/modules/creative/social-posts/infrastructure/social-worker"
  );
  return runSocialBatch(serviceCapabilityForCli("creative.jobs.run"), limit);
}

describe.runIf(nativeEnabled)(
  "RAG release evidence on the deployed Node runtime",
  () => {
    it("scopes GET to current rights, platform, usable model, remaining allowance and workspace rollout", async () => {
      await isolated(true, async (db, transport) => {
        const t = await tenant(db);
        await probe(t, false);
        await record(db, t.dataset, "A different channel.", "linkedin");
        await record(db, t.dataset, "One X post.");
        await probe(t, false);
        await record(db, t.dataset, "Second X post.");
        await probe(t, true);
        await db`update dataset_embeddings set model='other'`;
        await probe(t, false);
        await db`update dataset_embeddings set model='vector',vector='[1,0]'::vector`;
        await probe(t, false);
        await db`update dataset_embeddings set vector='[1,0,0]'::vector`;
        await db`insert into dataset_budget(workspace_id,calls,call_limit) values(${t.dataset},1,1)`;
        await probe(t, false);
        await db`update dataset_budget set call_limit=2`;
        await probe(t, true);
        await db`update creative_social_rollouts set rag=false where workspace_id=${t.workspaceId}`;
        await probe(t, false);
        signIn(null);
        expect((await capabilities(t.workspaceId)).status).toBe(401);
        signIn(t.clerkId);
        expect([403, 404]).toContain((await capabilities(randomUUID())).status);
        expect(transport).not.toHaveBeenCalled();
        expect(await db`select id from billing_quotes`).toHaveLength(0);
        expect(await db`select calls from dataset_budget`).toEqual([
          { calls: 1 },
        ]);
      });
    }, 60000);

    it("prepares, confirms, generates, checks, accepts and exports once, then rejects revoked inspiration", async () => {
      await isolated(true, async (db, transport) => {
        const t = await tenant(db);
        const { ids, revoke } = await examples(db, t);
        await probe(t, true);
        const { exportText } = await workflow(db, t, transport, "rag", ids);
        expect(transport).toHaveBeenCalledTimes(6);
        await revoke();
        const denied = await exportText();
        expect(denied.status).toBe(409);
        expect(await denied.json()).toEqual({
          error: { code: "SOURCE_QUARANTINED" },
        });
        await probe(t, false);
        await step();
        expect(transport).toHaveBeenCalledTimes(6);
        expect(
          await db`select calls from dataset_budget where workspace_id=${t.dataset}`,
        ).toEqual([{ calls: 1 }]);
        expect(
          await db`select captured::int,reserved::int from billing_credit_lots where account_id=${t.account}`,
        ).toEqual([{ captured: 2, reserved: 0 }]);
        expect(await db`select id from billing_operations`).toHaveLength(2);
      });
    }, 60000);

    it("stops after embedding when a supporting recording loses rights before the checker", async () => {
      await isolated(true, async (db, transport) => {
        const t = await tenant(db);
        const { revoke } = await examples(db, t);
        const id = await queued(t);
        expect(transport).not.toHaveBeenCalled();
        transport.mockResolvedValueOnce(response("embed"));
        await step();
        expect(transport).toHaveBeenCalledTimes(1);
        const [row] =
          await db`select result from creative_social_text_operations where operation_id=${id}`;
        expect(row.result.candidates).toHaveLength(2);
        await revoke();
        await step();
        await step();
        expect(transport).toHaveBeenCalledTimes(1);
        const { socialCommand } = await import(
          "@/modules/creative/social-posts/presentation/commands"
        );
        const res = await socialCommand("preview")(
          request("preview", { workspaceId: t.workspaceId }),
          { params: Promise.resolve({ id }) },
        );
        expect(res.ok).toBe(false);
        expect(Object.keys(await res.json())).toEqual(["error"]);
        expect(
          await db`select context_id from creative_social_contexts where stage in ('preview','confirmed')`,
        ).toHaveLength(0);
        expect(await db`select calls from dataset_budget`).toEqual([
          { calls: 1 },
        ]);
        expect(await db`select id from billing_operations`).toHaveLength(1);
        expect(await db`select captured::int from billing_credit_lots`).toEqual(
          [{ captured: 0 }],
        );
      });
    }, 60000);

    it("preserves Brand-only health and the sole worker slot when queued RAG is disabled", async () => {
      await isolated(true, async (db, transport) => {
        const t = await tenant(db);
        await examples(db, t);
        const disabled = await queued(t);
        await db`update creative_social_rollouts set rag=false where workspace_id=${t.workspaceId}`;
        await step(1);
        await probe(t, false);
        expect(transport).not.toHaveBeenCalled();

        // Keep the older RAG hold queued until another job has completed.
        const ready = await queued(t, "brand_only");
        transport.mockResolvedValueOnce(response("prepare"));
        expect(await step(1)).toEqual({ claimed: 1, completed: 1 });
        const status = (id: string) => t.command("status", id, {}, "GET");
        expect((await status(ready)).phase).toBe("completed");
        await probe(t, false);
        const pending = await status(disabled);
        expect(pending.phase).toBe("queued");
        const stopped = await t.command("cancel", disabled, {
          version: pending.version,
        });
        expect(stopped.phase).toBe("cancelled");
        await step();
        expect(transport).toHaveBeenCalledTimes(1);
        expect(await db`select calls from dataset_budget`).toHaveLength(0);
        expect(
          await db`select captured::int,reserved::int from billing_credit_lots where account_id=${t.account}`,
        ).toEqual([{ captured: 1, reserved: 0 }]);
      });
    }, 60000);

    it("keeps the full explicit Brand-only journey available when retrieval is disabled", async () => {
      await isolated(true, async (db, transport) => {
        const t = await tenant(db);
        await examples(db, t);
        await probe(t, true);
        await db`update creative_social_rollouts set rag=false where workspace_id=${t.workspaceId}`;
        await probe(t, false);
        await workflow(db, t, transport, "brand_only");
        expect(transport).toHaveBeenCalledTimes(5);
        expect(await db`select calls from dataset_budget`).toHaveLength(0);
      });
    }, 60000);
  },
);
