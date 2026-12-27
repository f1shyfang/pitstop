import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { describe, expect, it, vi } from "vitest";
import {
  capabilities,
  isolated,
  nativeEnabled,
  request,
  response,
  review,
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
    recording,
    revoke: () =>
      db`update dataset_recordings set permissions=permissions-'externalModel',permission_version=permission_version+1 where id=${recording}`,
  };
}
async function examples(db: Sql, t: Tenant) {
  const first = await record(
    db,
    t.dataset,
    "List tomorrow’s priorities before leaving work.",
    t.platform,
  );
  const second = await record(
    db,
    t.dataset,
    "Schedule a quiet hour for deep work.",
    t.platform,
  );
  return { ids: [first.id, second.id], revoke: first.revoke, first };
}
function linkedInPolicy() {
  for (const key of [
    "SOCIAL_GENERATION_MODEL_MANIFEST",
    "SOCIAL_GENERATION_MODEL_EVIDENCE",
  ]) {
    vi.stubEnv(
      key,
      JSON.stringify({
        ...JSON.parse(process.env[key] ?? "{}"),
        promptVersion: "social-prompts-v2",
      }),
    );
  }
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
async function preparation(
  t: Tenant,
  mode: "rag" | "brand_only",
  exclusions: string[],
) {
  const brief = await t.command("create", "", {
    operationId: randomUUID(),
    fields: {
      platform: t.platform,
      subject: { brandId: t.brandId, productId: null, speakerId: null },
      audience: "makers",
      topic: "work",
      objective: "inspire",
      takeaway: "start small",
    },
  });
  const input = {
    operationId: randomUUID(),
    briefRevision: brief.revision,
    mode,
    exclusions,
    briefProcessing: "allowed",
  };
  const { socialCommand } = await import(
    "@/modules/creative/social-posts/presentation/commands"
  );
  return {
    quote: () => t.command("preparationQuote", brief.id, input),
    rawQuote: () =>
      socialCommand("preparationQuote")(
        request("quote", { workspaceId: t.workspaceId, ...input }),
        { params: Promise.resolve({ id: brief.id }) },
      ),
    submit: (quoteId: string) =>
      t.command("prepare", brief.id, {
        operationId: input.operationId,
        quoteId,
        consent: true,
      }),
  };
}
async function queued(
  t: Tenant,
  mode: "rag" | "brand_only" = "rag",
  exclusions: string[] = [],
) {
  const draft = await preparation(t, mode, exclusions);
  const { operationId, quoteId } = await draft.quote();
  await draft.submit(quoteId);
  return operationId as string;
}
async function blockedQuote(t: Tenant, exclusions: string[] = []) {
  const result = await (await preparation(t, "rag", exclusions)).rawQuote();
  expect(result.status).toBe(503);
  expect(await result.json()).toEqual({
    error: { code: "FOUNDATION_UNAVAILABLE" },
  });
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
    it.each([
      ["brand_only", false, false],
      ["rag", false, false],
      ["rag", true, false],
      ["rag", false, true],
    ] as const)(
      "preserves the preparation decision after erasure (%s, negative %s, legacy %s)",
      async (mode, negative, legacy) => {
        await isolated(mode === "rag", async (db, transport) => {
          const { closeDb, getDb } = await import("@/lib/db");
          const { serviceCapabilityForCli } = await import(
            "@/lib/jobs/service"
          );
          const { createSocialSettlement } = await import(
            "@/modules/billing/infrastructure/social-settlement"
          );
          const { socialWorkerRuntime } = await import(
            "@/modules/creative/social-posts/infrastructure/runtime"
          );
          const { purgeSocialPartials } = await import(
            "@/modules/creative/social-posts/infrastructure/social-cleanup"
          );
          const { historicalSocialReceipts } = await import(
            "@/modules/creative/social-posts/infrastructure/social-receipts"
          );
          const t = await tenant(db);
          const { workspaceId, actorId } = t;
          const ids = mode === "rag" ? (await examples(db, t)).ids : [];
          const operationId = await queued(t, mode);
          const id = { workspaceId, actorId, operationId };
          const service = serviceCapabilityForCli("creative.jobs.run");
          const runtime = socialWorkerRuntime(service, "x");
          if (mode === "rag") {
            transport.mockResolvedValueOnce(response("embed"));
            expect((await runtime.runner.runStep(id)).phase).toBe("generating");
          }
          let prepared = response("prepare", ids);
          if (negative) {
            const envelope = await prepared.json();
            const checked = review(ids);
            envelope.content[0].text = JSON.stringify({
              ...checked,
              relevance: checked.relevance.map((entry) => ({
                ...entry,
                topic: "unrelated",
              })),
            });
            prepared = Response.json(envelope);
          }
          transport.mockResolvedValueOnce(prepared);
          expect((await runtime.runner.runStep(id)).phase).toBe("completed");
          const [receipt] =
            await db`select * from creative_social_delivery_receipts
            where workspace_id=${workspaceId} and actor_id=${actorId} and operation_id=${operationId}`;
          expect(receipt).toMatchObject({
            outcome: "delivered",
            billing_outcome: negative ? "unknown" : "delivered",
            had_result: true,
            settlement_policy_version: "v1",
          });
          const evidenceId = receipt.evidence_id;
          const reservationId = receipt.reservation_id;
          const locator = { ...id, evidenceId, reservationId };
          const ledger = () =>
            db`select event_kind from billing_ledger where operation_id=${reservationId} order by event_kind`;
          expect(await ledger()).toEqual([{ event_kind: "reserve" }]);
          const links = () =>
            db`select * from creative_social_delivery_attempts where evidence_id=${evidenceId} order by operation_version`;
          const before = await links();
          if (legacy) {
            // Model an already-issued pre-migration receipt with its original
            // immutable fields and links, and the new projection left absent.
            await db.begin(async (tx) => {
              await tx`delete from creative_social_delivery_attempts where evidence_id=${evidenceId}`;
              await tx`delete from creative_social_delivery_receipts where evidence_id=${evidenceId}`;
              await tx`insert into creative_social_delivery_receipts(workspace_id,actor_id,operation_id,evidence_id,reservation_id,input_hash,request_hash,purpose,operation_version,settlement_policy_version,outcome,created_at)
                values(${workspaceId},${actorId},${operationId},${evidenceId},${reservationId},${receipt.input_hash},${receipt.request_hash},${receipt.purpose},${receipt.operation_version},${receipt.settlement_policy_version},${receipt.outcome},${receipt.created_at})`;
              for (const link of before)
                await tx`insert into creative_social_delivery_attempts(workspace_id,actor_id,operation_id,evidence_id,attempt_id,operation_version)
                  values(${workspaceId},${actorId},${operationId},${evidenceId},${link.attempt_id},${link.operation_version})`;
            });
          }
          const [binding] =
            await db`select context_id from creative_social_operation_bindings
            where workspace_id=${workspaceId} and actor_id=${actorId} and operation_id=${operationId}`;
          const resource =
            mode === "rag" ? "dataset_candidates" : "orphan_context";
          await db`insert into creative_social_cleanup(workspace_id,resource_type,resource_id,purge_at)
            values(${workspaceId},${resource},${binding.context_id},now())`;
          await getDb().transaction((tx) => purgeSocialPartials(tx, service));
          expect(
            await db`select result from creative_social_text_operations where operation_id=${operationId}`,
          ).toEqual([
            {
              result: {
                preparation: {
                  conflictsCompleted: true,
                  conflicts: [],
                  relevanceCompleted: true,
                  relevance: [],
                },
              },
            },
          ]);
          expect(
            await db`select erased from creative_social_replay_tombstones where operation_id=${operationId}`,
          ).toEqual([{ erased: true }]);
          expect(
            await db`select context_id from creative_social_operation_work where operation_id=${operationId}`,
          ).toEqual([]);
          expect(await links()).toEqual(before);
          expect(await ledger()).toEqual([{ event_kind: "reserve" }]);
          await closeDb();
          vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "rotated");
          vi.stubEnv(
            "SOCIAL_SETTLEMENT_HISTORY",
            JSON.stringify([
              {
                platform: "x",
                settlementPolicyVersion: "v1",
                stagePlanVersion: "social-text-v1",
                manifest: {
                  version: "v1",
                  generationId: "vendor/write",
                  generationServedId: "write-release",
                  checkerId: "vendor/check",
                  checkerServedId: "check-release",
                  ...(mode === "rag"
                    ? {
                        embeddingId: "openai/vector",
                        embeddingServedId: "vector",
                      }
                    : {}),
                },
              },
            ]),
          );
          const settlement = createSocialSettlement(
            historicalSocialReceipts("x", "v1", "social-text-v1", "v1"),
          );
          const settled =
            negative || legacy ? "reconciliation_pending" : "settled";
          const finish = () =>
            getDb().transaction((tx) =>
              settlement.finish(tx, service, locator),
            );
          expect(await Promise.all([finish(), finish()])).toEqual([
            settled,
            settled,
          ]);
          expect(await ledger()).toEqual(
            negative || legacy
              ? [{ event_kind: "reserve" }]
              : [{ event_kind: "captured" }, { event_kind: "reserve" }],
          );
          expect(await links()).toEqual(before);
        });
      },
      60000,
    );

    it("scopes GET to current rights, platform, usable model, remaining allowance and workspace rollout", async () => {
      await isolated(true, async (db, transport) => {
        const t = await tenant(db);
        await probe(t, false);
        await record(db, t.dataset, "A different channel.", "linkedin");
        await record(db, t.dataset, "One X post.");
        await probe(t, false);
        await record(db, t.dataset, "  ＯＮＥ   X POST.  ");
        await probe(t, false);
        await record(db, t.dataset, "Second X post.");
        await probe(t, true);
        await db`update dataset_embeddings set model='other'`;
        await probe(t, false);
        await db`update dataset_embeddings set model='vector',vector='[1,0]'::vector`;
        await probe(t, false);
        await db`update dataset_embeddings set vector='[0,0,0]'::vector`;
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
        await db`insert into dataset_budget(workspace_id,calls,call_limit) values(${t.dataset},0,1)`;
        const { setId, exportText } = await workflow(
          db,
          t,
          transport,
          "rag",
          ids,
        );
        expect(transport).toHaveBeenCalledTimes(6);
        await probe(t, false);
        await blockedQuote(t);
        expect(await db`select id from billing_quotes`).toHaveLength(2);
        expect(
          await db`select requested_model_id, served_model_id, provider_response_id
          from creative_social_attempt_receipts where step='embedding:query' and outcome='response'`,
        ).toEqual([
          {
            requested_model_id: "openai/vector",
            served_model_id: "vector",
            provider_response_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
          },
        ]);
        await revoke();
        const denied = await exportText();
        expect(denied.status).toBe(409);
        expect(await denied.json()).toEqual({
          error: { code: "SOURCE_QUARANTINED" },
        });
        await db`update creative_social_rollouts set rag=false where workspace_id=${t.workspaceId}`;
        await probe(t, false);
        const { revisionCommand } = await import(
          "@/modules/creative/social-posts/presentation/revision-commands"
        );
        const erased = await revisionCommand("erase")(
          request("erase", {
            workspaceId: t.workspaceId,
            operationId: randomUUID(),
            expectedSelectionVersion: 1,
          }),
          { params: Promise.resolve({ id: setId }) },
        );
        expect(erased.status).toBe(200);
        expect(await erased.json()).toEqual({
          setId,
          archived: true,
          erased: true,
        });
        await step();
        expect(
          await db`select revision_id from creative_social_revisions where set_id=${setId}`,
        ).toHaveLength(0);
        expect(
          await db`select context_id from creative_social_contexts`,
        ).toHaveLength(0);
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
        const { first } = await examples(db, t);
        // Add a second supporting recording, independently governed by its own rights.
        const secondary = await record(
          db,
          t.dataset,
          "Unrelated LinkedIn source.",
          "linkedin",
        );
        await db`insert into dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics)
          values(${t.dataset},${first.id},${secondary.recording},1,'secondary','[]','[]')`;
        const id = await queued(t);
        expect(transport).not.toHaveBeenCalled();
        transport.mockResolvedValueOnce(response("embed"));
        await step();
        expect(transport).toHaveBeenCalledTimes(1);
        const [row] =
          await db`select result from creative_social_text_operations where operation_id=${id}`;
        expect(row.result.candidates).toHaveLength(2);
        await secondary.revoke();
        await probe(t, false);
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
        expect(
          await db`select captured::int,reserved::int from billing_credit_lots`,
        ).toEqual([{ captured: 0, reserved: 1 }]);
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
        await blockedQuote(t);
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
        await step();
        expect(transport).toHaveBeenCalledTimes(1);
        expect(await db`select calls from dataset_budget`).toHaveLength(0);
        expect(await db`select count(*)::int as n from billing_ledger`).toEqual(
          [{ n: 4 }],
        );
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
        const pin = process.env.SOCIAL_GENERATION_EMBEDDING;
        vi.stubEnv("SOCIAL_GENERATION_EMBEDDING", "");
        await step();
        vi.stubEnv("SOCIAL_GENERATION_EMBEDDING", pin);
        // A fully configured API cannot reuse an older RAG heartbeat.
        await probe(t, false);
        await blockedQuote(t);
        await step();
        await probe(t, true);
        vi.stubEnv("DATASETS_ENABLED", "false");
        await step();
        await probe(t, false);
        await workflow(db, t, transport, "brand_only");
        expect(transport).toHaveBeenCalledTimes(5);
        expect(await db`select calls from dataset_budget`).toHaveLength(0);
      });
    }, 60000);

    it("denies known exclusions before spending and fits viable hits beyond excluded or oversized leaders", async () => {
      await isolated(true, async (db, transport) => {
        const t = await tenant(db);
        const { ids } = await examples(db, t);
        await probe(t, true);
        await blockedQuote(t, [ids[0]]);
        expect(await db`select id from billing_quotes`).toHaveLength(0);
        expect(await db`select id from billing_operations`).toHaveLength(0);
        expect(await db`select calls from dataset_budget`).toHaveLength(0);
        expect(transport).not.toHaveBeenCalled();
        // Rank the other rows first by both vector and keyword. The large
        // double-escaped leader cannot fit in the checker budget.
        await db`update dataset_embeddings set vector='[0,1,0]'::vector`;
        const exclusions: string[] = [];
        for (let i = 0; i < 12; i++)
          exclusions.push(
            (
              await record(
                db,
                t.dataset,
                `Work makers inspire start small ${i}`,
              )
            ).id,
          );
        await record(
          db,
          t.dataset,
          `Work makers inspire start small ${'"'.repeat(4800)}`,
        );
        const operationId = await queued(t, "rag", exclusions);
        transport
          .mockResolvedValueOnce(response("embed"))
          .mockResolvedValueOnce(response("prepare", ids));
        await step();
        const [row] =
          await db`select result from creative_social_text_operations where operation_id=${operationId}`;
        expect(
          row.result.candidates
            .map((e: { ref: { id: string } }) => e.ref.id)
            .sort(),
        ).toEqual([...ids].sort());
        await step();
        const preview = await t.command("preview", operationId, {});
        expect(
          preview.examples.map((e: { sourceId: string }) => e.sourceId).sort(),
        ).toEqual([...ids].sort());
        expect(transport).toHaveBeenCalledTimes(2);
        expect(await db`select calls from dataset_budget`).toEqual([
          { calls: 1 },
        ]);
      });
    }, 60000);

    it("uses the reviewed LinkedIn prompt for the complete same-platform RAG journey", async () => {
      await isolated(true, async (db, transport) => {
        linkedInPolicy();
        const t = await tenant(db, "linkedin");
        await record(db, t.dataset, "Work makers inspire start small.", "x");
        // Keep the named authors. The conservative 3,000-character candidate
        // reserve leaves very little room for the two comparison texts.
        const ids = [
          (await record(db, t.dataset, "Set a timer.", "linkedin")).id,
          (await record(db, t.dataset, "Write one line.", "linkedin")).id,
        ];
        await probe(t, true);
        await workflow(db, t, transport, "rag", ids);
        expect(transport).toHaveBeenCalledTimes(6);
        expect(await db`select calls from dataset_budget`).toEqual([
          { calls: 1 },
        ]);
      });
    }, 60000);

    it("stops without fallback when both LinkedIn hits exceed downstream validation headroom", async () => {
      await isolated(true, async (db, transport) => {
        linkedInPolicy();
        const t = await tenant(db, "linkedin");
        await examples(db, t);
        await probe(t, true);
        const operationId = await queued(t);
        await step();
        await step();
        const [job] =
          await db`select state from creative_social_text_operations where operation_id=${operationId}`;
        expect(job.state).toMatchObject({
          phase: "failed",
          stageEvidence: { "embedding:query": "local_preflight_failure" },
          admitted: [],
        });
        expect(transport).not.toHaveBeenCalled();
        expect(await db`select calls from dataset_budget`).toHaveLength(0);
        expect(
          await db`select step from creative_social_attempt_receipts`,
        ).toHaveLength(0);
        expect(await db`select state from billing_operations`).toEqual([
          { state: "released" },
        ]);
        expect(await db`select count(*)::int as n from billing_ledger`).toEqual(
          [{ n: 2 }],
        );
        expect(
          await db`select context_id from creative_social_contexts where stage in ('preview','confirmed')`,
        ).toHaveLength(0);
        expect(
          await db`select captured::int,reserved::int from billing_credit_lots`,
        ).toEqual([{ captured: 0, reserved: 0 }]);
      });
    }, 60000);
  },
);
