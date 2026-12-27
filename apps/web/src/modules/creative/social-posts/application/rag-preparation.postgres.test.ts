import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { decideSocialAttestations } from "@/modules/brand/application/social-attestations";
import { bindDatasetWorkspaceWithDb } from "@/modules/identity/application/dataset-bindings";
import {
  setSocialPermissionsInTransaction,
  socialIdentity,
} from "@/modules/identity/application/social-access";
import { userId } from "@/modules/identity/domain/ids";
import { hash } from "../domain/context";
import { preflightSocialFit } from "../infrastructure/ai";
import {
  attachReservation,
  saveBrief,
  saveOperationSource,
} from "../infrastructure/source-repository";
import { socialStageBudget } from "./ports";
import {
  buildPreparation,
  confirmPreview,
  preparePreview,
} from "./preparation";
import { createSocialRetrieval } from "./rag-preparation";
import { authorizeSocialContext } from "./source-authorization";

const config = {
  migrationsFolder: fileURLToPath(
    new URL("../../../../../drizzle/", import.meta.url),
  ),
};
const target = process.env.TEST_DATABASE_URL_UNPOOLED;

function controlUrl(raw: string) {
  const u = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    u.hostname !== "127.0.0.1" ||
    !u.port ||
    u.pathname !== "/test_social_r2" ||
    u.search ||
    u.hash
  )
    throw new Error(
      "Use an isolated loopback test_social_r2 control database.",
    );
  return u;
}

// The history uses public-qualified objects. Create an empty database per
// scenario rather than rewriting the migrations or clearing a shared schema.
async function isolated(run: (client: Sql) => Promise<void>) {
  const url = controlUrl(target ?? "");
  const options = { prepare: false, onnotice: () => {}, connect_timeout: 5 };
  const control = postgres(url.href, { ...options, max: 1 });
  const name = `test_social_${randomUUID().replaceAll("-", "")}`;
  try {
    const [identity] =
      await control`select current_database() as db,inet_server_addr()::text as host`;
    expect(identity.db).toBe("test_social_r2");
    await control`create database ${control(name)} template template0`;
    url.pathname = `/${name}`;
    const client = postgres(url.href, { ...options, max: 3 });
    try {
      const [actual] =
        await client`select current_database() as db,inet_server_addr()::text as host`;
      expect(actual).toMatchObject({ db: name, host: identity.host });
      await run(client);
    } finally {
      await client.end();
      await control`drop database ${control(name)}`;
    }
  } finally {
    await control.end();
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});
describe.skipIf(!target?.includes("/test_social_r2"))(
  "Budgeted social retrieval",
  () => {
    it("reserves once with worker intent, ranks current posts and blocks revoked preview, confirmation and export", async () => {
      await isolated(async (client) => {
        vi.stubEnv("DATASETS_ENABLED", "true");
        vi.stubEnv("DATASET_EMBEDDING_MODEL", "fixture/model");
        vi.stubEnv("DATASET_MAX_AI_CALLS", "1");
        vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
        vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
        const db = drizzle(client, { schema });
        await migrate(db, config);
        const actor = () =>
          ({
            userId: userId(randomUUID()),
            clerkUserId: `user_${randomUUID()}`,
            sessionId: "session",
          }) as Actor;
        const owner = actor(),
          member = actor();
        const workspaceId = randomUUID(),
          datasetWorkspaceId = randomUUID();
        const membershipId = randomUUID();
        await client.begin(async (tx) => {
          for (const a of [owner, member]) {
            await tx`INSERT INTO users (id, clerk_user_id) VALUES (${a.userId}, ${a.clerkUserId})`;
          }
          await tx`INSERT INTO identity_workspaces (id, name, owner_user_id)
      VALUES (${workspaceId}, 'Social', ${owner.userId})`;
          await tx`INSERT INTO identity_memberships (id, workspace_id, user_id) VALUES
      (gen_random_uuid(), ${workspaceId}, ${owner.userId}),
      (${membershipId}, ${workspaceId}, ${member.userId})`;
          await tx`INSERT INTO dataset_workspaces (id, name) VALUES (${datasetWorkspaceId}, 'Dataset')`;
          await tx`INSERT INTO dataset_memberships (workspace_id, user_id, role) VALUES
      (${datasetWorkspaceId}, ${owner.clerkUserId}, 'administrator'),
      (${datasetWorkspaceId}, ${member.clerkUserId}, 'consumer')`;
        });
        await bindDatasetWorkspaceWithDb(db, owner, workspaceId, {
          datasetWorkspaceId,
          expectedVersion: 0,
          enabled: true,
        });
        const profileId = randomUUID();
        const field = (value: string) => ({
          value,
          provenance: { source: "user", actorId: owner.userId },
        });
        const initial = { name: field("Acme"), whatYouDo: field("Make tools") };
        await client`insert into brand_profiles(id,workspace_id,revision,fields) values(${profileId},${workspaceId},1,${JSON.stringify(initial)}::jsonb)`;
        const scope = { workspaceId, actor: owner },
          user = { workspaceId, actor: member };
        const decision = {
          processing: "allowed",
          publicOutput: "allowed",
          qualifiers: ["US only"],
          validFrom: null,
          validUntil: null,
        };
        const input = {
          action: "confirm",
          expectedVersion: 0,
          expectedRevision: 1,
          identity: decision,
          business_summary: decision,
          platform: "x",
          productId: null,
          speakerId: null,
          modes: ["brand_only", "rag"],
          rules: [],
        };
        const operationId = randomUUID(),
          briefId = randomUUID(),
          briefRevision = randomUUID(),
          previewId = randomUUID(),
          contextId = randomUUID();
        const actorId = member.userId;
        const id = { workspaceId, actorId, operationId };
        const manifest = {
          version: "models-1",
          inputBudgetVersion: "utf8-bytes-v1",
          generationId: "fixture/generator",
          checkerId: "fixture/checker",
          embeddingId: "fixture/embedding",
          embeddingServedId: "fixture/model",
          dimensions: 3,
          contextWindow: 32000,
          framingTokenReserve: 32,
        };
        const worker = createSocialRetrieval(
          manifest,
          serviceCapabilityForCli("creative.jobs.run"),
        );
        const interactive = createSocialRetrieval(manifest);
        const policy = {
          retrieval: interactive.sources,
          manifest,
          policyVersion: "1",
          stagePlanVersion: "social-text-v1",
        };
        const subject = {
          brandId: profileId,
          speakerId: null,
          productId: null,
        };
        const fields = {
          subject,
          platform: "x" as const,
          topic: "Writing",
          objective: "Teach",
          audience: "Founders",
          takeaway: "Be clear.",
        };
        const grant = (expectedVersion: number, generate: boolean) =>
          db.transaction((tx) =>
            setSocialPermissionsInTransaction(tx, scope, {
              actorId,
              expectedVersion,
              generate,
              read: true,
              write: true,
            }),
          );
        await grant(0, true);
        await db.transaction((tx) =>
          decideSocialAttestations(tx, scope, input),
        );
        const access = await db.transaction((tx) =>
          socialIdentity.authorize(tx, user, "generate"),
        );
        await db.transaction((tx) =>
          saveBrief(tx, id, {
            fields,
            briefId,
            revision: briefRevision,
            expectedHeadVersion: 0,
          }),
        );
        // Equal ranks use ID order. Put an exclusion and duplicate bodies
        // ahead of both distinct examples outside the first ten results.
        const posts = Array.from({ length: 13 }, () => randomUUID()).sort();
        const command = {
          operationId,
          briefId,
          briefRevision,
          mode: "rag" as const,
          exclusions: [posts[0]],
          briefProcessing: "allowed" as const,
        };
        const prepare = () =>
          db.transaction((tx) => buildPreparation(tx, access, command, policy));
        const context = await prepare();
        const work = { purpose: "prepare" } as const;
        const key = {
          operationId,
          contextId: operationId,
          purpose: work.purpose,
          use: "generation",
          target: null,
        } as const;
        const inputHash = hash({
          ...id,
          ...key,
          work,
          signature: hash(context),
          manifest,
          plan: socialStageBudget("prepare", "rag"),
        });
        const request = { ...key, inputHash };
        const reservationId = randomUUID();
        await db.transaction(async (tx) => {
          await saveOperationSource(
            tx,
            access,
            {
              ...id,
              ...request,
              briefHeadVersion: 1,
              briefRevision,
              mode: context.mode,
              subject,
              platform: "x",
              modelManifestVersion: manifest.version,
              policyVersion: policy.policyVersion,
              stagePlanVersion: policy.stagePlanVersion,
              bindingVersion: access.bindingVersion,
              quoteId: randomUUID(),
              requestHash: "b".repeat(64),
            },
            work,
          );
          await attachReservation(tx, id, reservationId);
        });
        const preview = () =>
          db.transaction((tx) =>
            preparePreview(tx, access, { operationId, previewId }, policy),
          );
        await expect(preview()).rejects.toThrow("PREPARATION_REQUIRED");
        const state = {
          id: operationId,
          purpose: "prepare",
          phase: "queued",
          version: 1,
          deadline: Date.now() + 180000,
          admitted: [],
        };
        await client`INSERT INTO creative_social_text_operations(workspace_id,actor_id,operation_id,request,state,reservation_id)
 VALUES(${workspaceId},${actorId},${operationId},${JSON.stringify(request)}::jsonb,${JSON.stringify(state)}::jsonb,${reservationId})`;
        const reserve = () =>
          db.transaction((tx) => worker.stage.reserve(tx, id, context));
        const secondary = randomUUID();
        for (const [index, post] of posts.entries()) {
          if (index === 2) {
            await expect(reserve()).rejects.toThrow("RETRIEVAL_UNAVAILABLE");
            expect(
              await client`select calls from dataset_budget where calls>0`,
            ).toHaveLength(0);
          }
          const revision = randomUUID(),
            recording = index === 1 ? secondary : randomUUID();
          const observed = {
            platform: "x",
            body: `Writing for teams ${index > 0 && index <= 10 ? 1 : index}`,
            author: `author ${index}`,
            completeness: "complete",
          };
          await client`insert into dataset_posts(id,workspace_id) values(${post},${datasetWorkspaceId})`;
          await client`insert into dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by)
 values(${revision},${datasetWorkspaceId},${post},${JSON.stringify(observed)}::jsonb,'{"hook":"test"}','approved','reviewer')`;
          await client`update dataset_posts set current_revision_id=${revision} where id=${post}`;
          await client`insert into dataset_embeddings(workspace_id,revision_id,model,content_hash,vector) values(${datasetWorkspaceId},${revision},'fixture/model','hash','[1,0,0]'::vector)`;
          await client`insert into dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,declaration,upload_state,permissions)
 values(${recording},${datasetWorkspaceId},'uploader','feed.mp4','video/mp4',1,'object','permission declaration','ready','{"internalReview":"allowed","downstreamUse":"allowed","externalModel":"allowed"}')`;
          await client`insert into dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) values(${datasetWorkspaceId},${post},${recording},1,'post','[]','[]')`;
        }
        const canRetrieve = () =>
          db.transaction((tx) =>
            interactive.canRetrieve(tx, access, context.brief),
          );
        expect(await canRetrieve()).toBe(true);
        await expect(
          db.transaction((tx) => interactive.stage.reserve(tx, id, context)),
        ).rejects.toThrow("RETRIEVAL_UNAVAILABLE");
        await expect(
          db.transaction(async (tx) => {
            await worker.stage.reserve(tx, id, context);
            throw new Error("rolled back intent");
          }),
        ).rejects.toThrow("rolled back intent");
        expect(await canRetrieve()).toBe(true);
        // A text-only request just fits, but even the smallest RAG pair
        // cannot. Reject before consuming the sole remaining allowance.
        const { brief, briefProcessing, facts, rules } = context;
        const empty = { brief, briefProcessing, facts, rules, examples: [] };
        const bounds = preflightSocialFit(empty, manifest);
        const tight = {
          ...manifest,
          framingTokenReserve:
            manifest.framingTokenReserve +
            16000 -
            Math.max(...Object.values(bounds)),
        };
        expect(() => preflightSocialFit(empty, tight)).not.toThrow();
        const oversized = createSocialRetrieval(
          tight,
          serviceCapabilityForCli("creative.jobs.run"),
        );
        await expect(
          db.transaction((tx) => oversized.stage.reserve(tx, id, context)),
        ).rejects.toThrow("CONTEXT_TOO_LARGE");
        expect(
          await client`select calls from dataset_budget where calls>0`,
        ).toHaveLength(0);
        // Real candidates can exceed the downstream checker budget even
        // when the shortest theoretical pair fits. Leave the last call free.
        await expect(
          db.transaction(async (tx) => {
            await tx.execute(
              sql`update dataset_revisions set observed=jsonb_set(observed,'{body}',to_jsonb(post_id::text || repeat('"',4800))) where workspace_id=${datasetWorkspaceId}`,
            );
            await worker.stage.reserve(tx, id, context);
          }),
        ).rejects.toThrow("CONTEXT_TOO_LARGE");
        expect(
          await client`select calls from dataset_budget where calls>0`,
        ).toHaveLength(0);
        // The 100 shortest bodies are all too expensive once their pattern
        // IDs are included. Two slightly longer eligible examples still fit.
        const pair = [11, 12].map((index) => ({
          ref: {
            id: posts[index],
            revision: randomUUID(),
            contentHash: hash(index),
            permissionVersion: hash({ index }),
          },
          platform: "x" as const,
          body: `Writing for teams ${index}`,
          processing: "allowed" as const,
          publicOutput: "allowed" as const,
          authorId: hash({ author: index }),
          canonicalId: hash({ body: index }),
          patternIds: [hash("hook")],
        }));
        const pairBounds = preflightSocialFit(
          { ...empty, examples: pair },
          manifest,
        );
        const exactWorker = createSocialRetrieval(
          {
            ...manifest,
            framingTokenReserve:
              manifest.framingTokenReserve +
              16000 -
              Math.max(...Object.values(pairBounds)),
          },
          serviceCapabilityForCli("creative.jobs.run"),
        );
        const generating = {
          ...state,
          phase: "generating",
          version: 2,
          admitted: [
            {
              step: "embedding:query",
              attempt: 1,
              recovery: false,
              outcome: "submission_intent",
            },
          ],
        };
        await expect(
          db.transaction(async (tx) => {
            const records: { post: string; revision: string; body: string }[] =
              Array.from({ length: 100 }, (_, index) => ({
                post: randomUUID(),
                revision: randomUUID(),
                body: `Writing ${index}`,
              }));
            // Keep the lean originals as nearest neighbors, but make the
            // same-body alternatives win the probe's former ID tie-break.
            records.push(
              ...pair.map(({ body }, index) => ({
                post: `00000000-0000-4000-8000-00000000000${index + 1}`,
                revision: randomUUID(),
                body,
              })),
            );
            const rows = sql`jsonb_to_recordset(${JSON.stringify(records)}::jsonb) AS r(post uuid, revision uuid, body text)`;
            const patterns = Object.fromEntries(
              Array.from({ length: 30 }, (_, index) => [
                `pattern-${index}`,
                "theme",
              ]),
            );
            await tx.execute(sql`UPDATE dataset_revisions SET patterns=${JSON.stringify(patterns)}::jsonb
              WHERE workspace_id=${datasetWorkspaceId} AND post_id NOT IN (${pair[0].ref.id},${pair[1].ref.id})`);
            await tx.execute(sql`INSERT INTO dataset_posts(id,workspace_id)
              SELECT post,${datasetWorkspaceId} FROM ${rows}`);
            await tx.execute(sql`INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by)
              SELECT revision,${datasetWorkspaceId},post,
                jsonb_build_object('platform','x','body',body,'author','Writer','completeness','complete'),
                ${JSON.stringify(patterns)}::jsonb,'approved','reviewer' FROM ${rows}`);
            await tx.execute(sql`UPDATE dataset_posts SET current_revision_id=r.revision
              FROM ${rows} WHERE id=r.post`);
            await tx.execute(sql`INSERT INTO dataset_embeddings(workspace_id,revision_id,model,content_hash,vector)
              SELECT ${datasetWorkspaceId},revision,'fixture/model','hash','[0,1,0]'::vector FROM ${rows}`);
            await tx.execute(sql`INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics)
              SELECT ${datasetWorkspaceId},post,${secondary},1,post::text,'[]','[]' FROM ${rows}`);
            const query = "Writing\nFounders\nTeach\nBe clear.";
            await tx.execute(sql`UPDATE creative_social_text_operations SET state=${JSON.stringify(generating)}::jsonb
              WHERE workspace_id=${workspaceId} AND operation_id=${operationId}`);
            const ranked = await exactWorker.stage.rank(
              tx,
              id,
              context,
              query,
              [1, 0, 0],
              "fixture/model",
            );
            expect(ranked.map(({ ref }) => ref.id)).toEqual(
              pair.map(({ ref }) => ref.id),
            );
            await tx.execute(sql`UPDATE creative_social_text_operations SET state=${JSON.stringify(state)}::jsonb
              WHERE workspace_id=${workspaceId} AND operation_id=${operationId}`);
            expect(await exactWorker.stage.reserve(tx, id, context)).toBe(
              query,
            );
            throw new Error("rolled back broad corpus");
          }),
        ).rejects.toThrow("rolled back broad corpus");
        const query = await reserve();
        expect(query).toBe("Writing\nFounders\nTeach\nBe clear.");
        expect(await canRetrieve()).toBe(false);
        await expect(reserve()).rejects.toThrow();
        await client`update creative_social_text_operations set state=${JSON.stringify(generating)}::jsonb`;
        const rank = (vector: number[], served = "fixture/model") =>
          db.transaction((tx) =>
            worker.stage.rank(tx, id, context, query, vector, served),
          );
        await expect(rank([1, 0])).rejects.toThrow("INVALID_EMBEDDING");
        await expect(rank([Number.NaN, 0, 1])).rejects.toThrow(
          "INVALID_EMBEDDING",
        );
        await expect(rank([0, 0, 0])).rejects.toThrow("INVALID_EMBEDDING");
        await expect(rank([1, 0, 0], "wrong")).rejects.toThrow(
          "INVALID_EMBEDDING",
        );
        const candidates = await rank([1, 0, 0]);
        expect(candidates.map((item) => item.ref.id)).toEqual([
          posts[1],
          posts[11],
          posts[12],
        ]);
        await db.transaction((tx) =>
          worker.stage.recheck(tx, id, context, candidates),
        );
        await expect(
          db.transaction((tx) =>
            worker.stage.recheck(
              tx,
              id,
              context,
              candidates.map((e) => ({ ...e, body: "tampered" })),
            ),
          ),
        ).rejects.toThrow("SOURCE_QUARANTINED");
        // Check revocation while the embedding attempt is still current.
        await client`update dataset_recordings set permissions=permissions-'downstreamUse' where id=${secondary}`;
        await expect(
          db.transaction((tx) =>
            worker.stage.recheck(tx, id, context, candidates),
          ),
        ).rejects.toThrow("SOURCE_QUARANTINED");
        await client`update dataset_recordings set permissions=permissions || '{"downstreamUse":"allowed"}'::jsonb where id=${secondary}`;
        const result = {
          preparation: {
            conflictsCompleted: true,
            conflicts: [],
            relevanceCompleted: true,
            relevance: candidates.map((e) => ({
              exampleId: e.ref.id,
              topic: "direct",
              audience: "same",
              objective: "same",
            })),
          },
          candidates,
        };
        await client`update creative_social_text_operations set state=${JSON.stringify({ ...generating, phase: "completed", version: 5 })}::jsonb,result=${JSON.stringify(result)}::jsonb`;
        const reviewed = await preview();
        expect(reviewed.context.examples.map((e) => e.ref)).toEqual(
          candidates.map((e) => e.ref),
        );
        const confirm = () =>
          db.transaction((tx) =>
            confirmPreview(
              tx,
              access,
              { contextId, previewId, signature: reviewed.signature },
              policy,
            ),
          );
        const confirmed = await confirm();
        const expose = () =>
          db.transaction((tx) =>
            authorizeSocialContext(
              tx,
              access,
              confirmed,
              Date.now(),
              false,
              policy,
            ),
          );
        expect((await expose()).examples).toHaveLength(3);
        await client`update dataset_recordings set permissions=permissions-'downstreamUse' where id=${secondary}`;
        await expect(preview()).rejects.toThrow("SOURCE_QUARANTINED");
        await expect(confirm()).rejects.toThrow("SOURCE_QUARANTINED");
        await expect(expose()).rejects.toThrow("SOURCE_QUARANTINED");
        expect(await client`select calls from dataset_budget`).toEqual([
          { calls: 1 },
        ]);
      });
    }, 60000);
  },
);
