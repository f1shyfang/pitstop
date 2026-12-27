import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { expect, it } from "vitest";
import {
  capabilities,
  isolated,
  nativeEnabled,
  tenant,
} from "../src/test/social-posts/retrieval-runtime.postgres.test";
import { run } from "./social-rollout.mjs";

function operator(
  { workspaceId, actorId },
  { publicKey, privateKey } = generateKeyPairSync("ed25519"),
) {
  const env = {
    ...process.env,
    SOCIAL_ROLLOUT_PUBLIC_KEY: publicKey.export({
      type: "spki",
      format: "pem",
    }),
  };
  const args = (mode, action) => [workspaceId, "local", actorId, mode, action];
  const dry = (mode, action = "stop") => run(args(mode, action), env);
  function approve(plan) {
    return JSON.stringify({
      plan,
      signature: sign(
        null,
        Buffer.from(JSON.stringify(plan)),
        privateKey,
      ).toString("base64"),
    });
  }
  function apply(plan, raw = approve(plan)) {
    return run(
      [...args(plan.scope.mode, plan.scope.action), "--apply"],
      env,
      () => raw,
    );
  }
  return { dry, approve, apply };
}

it("requires explicit scoped changes and rejects unsigned writes before connecting", async () => {
  const args = [randomUUID(), "local", randomUUID(), "both", "stop"];
  const env = {
    SOCIAL_DEPLOYMENT_ID: "local",
    DATABASE_URL_UNPOOLED: "invalid",
  };
  await expect(run([...args, "--apply"], env, () => "{}")).rejects.toThrow();
  await expect(run([...args, "--force"], env)).rejects.toThrow("refused");
  await expect(run([...args.slice(0, -1), "enable"], env)).rejects.toThrow();
  await expect(
    run(args, { ...env, SOCIAL_DEPLOYMENT_ID: "other" }),
  ).rejects.toThrow("refused");
});

it.runIf(nativeEnabled)(
  "checks current owner, scope, time, signature and prior version, auditing only the winner",
  async () => {
    await isolated(false, async (db) => {
      const t = await tenant(db);
      const other = await tenant(db);
      const keys = generateKeyPairSync("ed25519");
      const op = operator(t, keys);
      await expect(
        operator({ ...t, actorId: other.actorId }).dry("rag"),
      ).rejects.toThrow("refused");
      const proposal = await op.dry("rag");
      expect(proposal.next).toEqual({ brand_only: true, rag: false });
      const proof = op.approve(proposal);
      await expect(
        operator(other, keys).apply(proposal, proof),
      ).rejects.toThrow("refused");
      await expect(operator(t).apply(proposal, proof)).rejects.toThrow(
        "refused",
      );
      await expect(
        op.apply(
          { ...proposal, scope: { ...proposal.scope, mode: "both" } },
          proof,
        ),
      ).rejects.toThrow("refused");
      await expect(
        op.apply(
          proposal,
          proof.replace('"rag","action"', '"brand_only","action"'),
        ),
      ).rejects.toThrow("refused");
      for (const shift of [-301000, 60000]) {
        await expect(
          op.apply({ ...proposal, issuedAt: proposal.issuedAt + shift }),
        ).rejects.toThrow("refused");
      }
      const events = () =>
        db`select a.workspace_id,a.actor_user_id,a.id,a.metadata,a.created_at=r.approved_at as exact_application_time
        from identity_audit_events a join creative_social_rollouts r using(workspace_id)
        where a.action='creative.social_rollout.changed'`;
      expect(await events()).toHaveLength(0);
      const stale = await op.dry("both");
      const races = await Promise.allSettled([
        op.apply(proposal),
        op.apply(proposal),
      ]);
      expect(races.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      await expect(op.apply(stale)).rejects.toThrow("refused");
      expect(await events()).toMatchObject([
        {
          id: proposal.id,
          workspace_id: t.workspaceId,
          actor_user_id: t.actorId,
          metadata: { deployment: "local", next: proposal.next },
          exact_application_time: true,
        },
      ]);
      expect(
        await db`select brand_only,rag from creative_social_rollouts where workspace_id=${other.workspaceId}`,
      ).toEqual([{ brand_only: true, rag: true }]);
      await db`delete from creative_social_rollouts where workspace_id=${t.workspaceId}`;
      const first = await op.dry("brand_only", "enable");
      expect(first.previous).toBeNull();
      await op.apply(first);
      expect((await events()).find(({ id }) => id === first.id)).toMatchObject({
        exact_application_time: true,
      });
      expect((await op.dry("both")).previous).toMatchObject({
        brand_only: true,
        rag: false,
      });
      await db`update creative_social_rollouts set deployment_id='elsewhere' where workspace_id=${t.workspaceId}`;
      await expect(op.dry("both")).rejects.toThrow("refused");
      await expect(op.dry("both", "transfer")).rejects.toThrow("refused");
      await db`update creative_social_rollouts set brand_only=false where workspace_id=${t.workspaceId}`;
      const transfer = await op.dry("both", "transfer");
      expect(transfer.previous.deployment).toBe("elsewhere");
      await op.apply(transfer);
      expect((await op.dry("both")).previous).toMatchObject({
        deployment: "local",
        brand_only: false,
        rag: false,
      });
    });
  },
  60000,
);

async function seed(db, { dataset }) {
  for (const body of ["Write a sentence.", "Share a practical example."]) {
    const id = randomUUID(),
      revision = randomUUID(),
      recording = randomUUID();
    await db`insert into dataset_posts(id,workspace_id) values(${id},${dataset})`;
    await db`insert into dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by)
   values(${revision},${dataset},${id},${db.json({ body, platform: "x", completeness: "complete" })},'{}','approved','reviewer')`;
    await db`update dataset_posts set current_revision_id=${revision} where id=${id}`;
    await db`insert into dataset_embeddings(workspace_id,revision_id,model,content_hash,vector) values(${dataset},${revision},'vector','hash','[1,0,0]'::vector)`;
    await db`insert into dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,declaration,upload_state,permissions)
  values(${recording},${dataset},'uploader','example.mp4','video/mp4',1,'object','fixture','ready','{"internalReview":"allowed","downstreamUse":"allowed","externalModel":"allowed"}')`;
    await db`insert into dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics)
   values(${dataset},${id},${recording},1,'sample','[]','[]')`;
  }
}
async function queue(t, mode) {
  const brief = await t.command("create", "", {
    operationId: randomUUID(),
    fields: {
      platform: "x",
      subject: { brandId: t.brandId, productId: null, speakerId: null },
      audience: "writers",
      topic: "work",
      objective: "teach",
      takeaway: "start",
    },
  });
  const operationId = randomUUID();
  const { quoteId } = await t.command("preparationQuote", brief.id, {
    operationId,
    briefRevision: brief.revision,
    mode,
    exclusions: [],
    briefProcessing: "allowed",
  });
  const job = await t.command("prepare", brief.id, {
    operationId,
    quoteId,
    consent: true,
  });
  return { operationId, version: job.version };
}
it.runIf(nativeEnabled).each(["brand_only", "rag", "both"])(
  "stops %s before intent and still drains cancellation and diagnostic data",
  async (mode) => {
    await isolated(true, async (db, transport) => {
      const t = await tenant(db);
      await seed(db, t);
      const modes = async () => {
        const response = await capabilities(t.workspaceId);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        return (await response.json()).modes;
      };
      const all = ["brand_only", "rag"];
      expect(await modes()).toEqual(all);
      const jobs = [];
      for (const m of all)
        if (m === mode || mode === "both") jobs.push(await queue(t, m));
      const op = operator(t);
      const draft = await op.dry(mode);
      expect(await modes()).toEqual(all);
      const health = () => db`select * from creative_social_health`;
      const before = await health();
      await op.apply(draft);
      expect(await health()).toEqual(before);
      expect(await modes()).toEqual(
        mode === "both" ? [] : all.filter((m) => m !== mode),
      );
      const { serviceCapabilityForCli } = await import("@/lib/jobs/service");
      const { runSocialBatch } = await import(
        "@/modules/creative/social-posts/infrastructure/social-worker"
      );
      const step = () =>
        runSocialBatch(serviceCapabilityForCli("creative.jobs.run"));
      await step();
      expect(
        await db`select state->'admitted' as intents from creative_social_text_operations`,
      ).toEqual(jobs.map(() => ({ intents: [] })));
      for (const { operationId, version } of jobs)
        await t.command("cancel", operationId, { version });
      const id = randomUUID();
      await db`insert into creative_social_text_operations(workspace_id,actor_id,operation_id,request,reservation_id,state,result)
    values(${t.workspaceId},${t.actorId},${id},${db.json({ purpose: "prepare", inputHash: "a".repeat(64) })},${randomUUID()},
    ${db.json({ id, purpose: "prepare", version: 1, phase: "failed" })},'{"preparation":{}}')`;
      await step();
      expect(
        await db`select result from creative_social_text_operations where operation_id=${id}`,
      ).toEqual([{ result: null }]);
      expect(
        await db`select reserved::int,captured::int from billing_credit_lots`,
      ).toEqual([{ reserved: 0, captured: 0 }]);
      expect(
        await db`select * from creative_social_attempt_receipts`,
      ).toHaveLength(0);
      expect(transport).not.toHaveBeenCalled();
    });
  },
  60000,
);
