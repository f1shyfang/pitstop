import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import type { SocialDispatchAccess } from "../application/ports";
import { createSocialDatasetGeneration } from "./dataset-generation";

const url = process.env.TEST_DATABASE_URL_UNPOOLED;
const namespace = `social_dataset_${randomUUID().replaceAll("-", "")}`;
const workspaceId = randomUUID(),
  datasetWorkspaceId = randomUUID(),
  actorId = randomUUID(),
  other = randomUUID();
const access: SocialDispatchAccess = {
  workspaceId,
  datasetWorkspaceId,
  actorId,
  operationId: randomUUID(),
  bindingVersion: 1,
  membershipVersion: 1,
  permission: "generate",
};
const selection = {
  platform: "x",
  subject: { brandId: randomUUID(), speakerId: null, productId: null },
} as const;
const query = {
  query: "writing",
  servedModelId: "fixture/model",
  vector: [1, 0, 0],
};
const adapter = createSocialDatasetGeneration({
  embeddingServedId: query.servedModelId,
  dimensions: 3,
});
const first = randomUUID(),
  second = randomUUID(),
  secondary = randomUUID();
let client: ReturnType<typeof postgres>;
let db: AppDb;

async function rollback(check: (tx: AppTx) => Promise<void>) {
  const sentinel = new Error("fixture rollback");
  await expect(
    db.transaction(async (tx) => {
      await check(tx);
      throw sentinel;
    }),
  ).rejects.toBe(sentinel);
}

describe.runIf(url)("social retrieval with native pgvector", () => {
  beforeAll(async () => {
    if (
      !url ||
      !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname) ||
      !/^\/test_[a-z0-9_]+$/i.test(new URL(url).pathname)
    )
      throw new Error("Requires a local disposable test database");
    vi.stubEnv("DATASETS_ENABLED", "true");
    vi.stubEnv("DATASET_EMBEDDING_MODEL", query.servedModelId);
    vi.stubEnv("DATASET_MAX_AI_CALLS", "1");
    client = postgres(url, {
      max: 1,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${namespace},public` },
    });
    await client.unsafe(`CREATE SCHEMA "${namespace}"`);
    for (const name of [
      "0000_create_users",
      "0001_sudden_salo",
      "0002_wakeful_mongu",
      "0003_identity_foundation",
      "0004_identity_dataset_bridge",
    ]) {
      const ddl = await readFile(
        new URL(`../../../../../drizzle/${name}.sql`, import.meta.url),
        "utf8",
      );
      await client.unsafe(ddl.replaceAll('"public".', `"${namespace}".`));
    }
    db = drizzle(client, { schema });
    await client.begin(async (t) => {
      await t`INSERT INTO users (id,clerk_user_id) VALUES (${actorId},'clerk')`;
      await t`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES (${workspaceId},'app',${actorId})`;
      await t`INSERT INTO identity_memberships(id,workspace_id,user_id) VALUES (gen_random_uuid(),${workspaceId},${actorId})`;
      await t`INSERT INTO dataset_workspaces(id,name) VALUES (${datasetWorkspaceId},'current'),(${other},'other')`;
      await t`INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES (${datasetWorkspaceId},'clerk','consumer'),(${other},'clerk','consumer')`;
      await t`INSERT INTO identity_dataset_bindings(workspace_id,dataset_workspace_id,approved_by) VALUES (${workspaceId},${datasetWorkspaceId},${actorId})`;
      for (const post of [first, second, randomUUID()]) {
        const scope =
          post === first || post === second ? datasetWorkspaceId : other;
        const revision = randomUUID();
        await t`INSERT INTO dataset_posts(id,workspace_id) VALUES (${post},${scope})`;
        await t`INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by)
      VALUES (${revision},${scope},${post},${JSON.stringify({ platform: "x", body: post === second ? "other words" : "writing", completeness: "complete" })},'{}','approved','reviewer')`;
        await t`UPDATE dataset_posts SET current_revision_id=${revision} WHERE id=${post}`;
        await t`INSERT INTO dataset_embeddings(workspace_id,revision_id,model,content_hash,vector) VALUES
      (${scope},${revision},${query.servedModelId},'hash',${post === second ? "[1,0,0]" : "[0,1,0]"}::vector)`;
        for (const recording of post === first
          ? [randomUUID(), secondary]
          : [randomUUID()]) {
          await t`INSERT INTO dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,declaration,upload_state,permissions)
        VALUES (${recording},${scope},'uploader','feed.mp4','video/mp4',1,'object','permission declaration','ready','{"internalReview":"allowed","downstreamUse":"allowed","externalModel":"allowed"}')`;
          await t`INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics)
        VALUES (${scope},${post},${recording},1,'post','[]','[]')`;
        }
      }
    });
  }, 30000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (client) {
      await client.unsafe(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
      await client.end();
    }
  });
  it("fuses FTS and cosine ranks and rechecks both recordings", async () => {
    await db.transaction(async (tx) => {
      expect(await adapter.canRetrieve(tx, access, selection)).toBe(true);
      expect(
        await adapter.canRetrieve(tx, access, {
          ...selection,
          platform: "linkedin",
        }),
      ).toBe(false);
      expect(await adapter.canRetrieve(tx, access, selection, [first])).toBe(
        false,
      );
      await expect(
        adapter.rank(tx, access, "x", { ...query, exclusions: [second] }),
      ).rejects.toThrow("INSUFFICIENT_EXAMPLES");
      const hits = await adapter.rank(tx, access, "x", query);
      expect(hits.map((h) => h.ref.id)).toEqual([first, second]);
      expect(hits[0].score).toBeCloseTo(1 / 61 + 1 / 62, 7);
      expect(hits[0].evidence).toHaveLength(2);
      expect(
        await adapter.reload(tx, access, "x", [hits[0].ref]),
      ).toMatchObject([{ ref: hits[0].ref }]);
    });
  });
  it.each(["internalReview", "downstreamUse", "externalModel"])(
    "excludes after revoking %s on the second recording in this transaction",
    async (purpose) => {
      await rollback(async (tx) => {
        const [hit] = await adapter.rank(tx, access, "x", query);
        await tx.execute(
          sql`UPDATE dataset_recordings SET permissions=permissions-${purpose}::text WHERE id=${secondary}`,
        );
        expect(await adapter.canRetrieve(tx, access, selection)).toBe(false);
        await expect(
          adapter.rank(tx, access, "x", query),
        ).rejects.toMatchObject({ code: "INSUFFICIENT_EXAMPLES" });
        await expect(
          adapter.reload(tx, access, "x", [hit.ref]),
        ).rejects.toMatchObject({ code: "SOURCE_QUARANTINED" });
      });
    },
  );
  it("rejects stale permission fingerprints even with rights still allowed", async () => {
    await rollback(async (tx) => {
      const [hit] = await adapter.rank(tx, access, "x", query);
      await tx.execute(
        sql`UPDATE dataset_recordings SET permission_version=permission_version+1 WHERE id=${secondary}`,
      );
      await expect(
        adapter.reload(tx, access, "x", [hit.ref]),
      ).rejects.toMatchObject({ code: "SOURCE_QUARANTINED" });
    });
  });
  it("rejects stale binding, membership, disabled workspace and foreign dataset even if the user belongs to both", async () => {
    await rollback(async (tx) => {
      for (const change of [
        { datasetWorkspaceId: other },
        { bindingVersion: 2 },
        { membershipVersion: 2 },
      ]) {
        await expect(
          adapter.canRetrieve(tx, { ...access, ...change }, selection),
        ).rejects.toMatchObject({ code: "SOURCE_QUARANTINED" });
      }
      await tx.execute(
        sql`UPDATE dataset_workspaces SET enabled=false WHERE id=${datasetWorkspaceId}`,
      );
      await expect(adapter.rank(tx, access, "x", query)).rejects.toMatchObject({
        code: "SOURCE_QUARANTINED",
      });
    });
  });
  it.each([1e-30, 1e20])(
    "rejects undefined cosine distance for a query component of %s",
    async (n) => {
      await db.transaction(async (tx) => {
        await expect(
          adapter.rank(tx, access, "x", { ...query, vector: [n, 0, 0] }),
        ).rejects.toThrow("GENERATION_SEMANTIC_UNAVAILABLE");
      });
    },
  );
  it.each(["[1,0]", "[0,0,0]", "[1e-30,0,0]", "[1e20,0,0]"])(
    "rejects unusable stored vectors %s despite keyword hits",
    async (vector) => {
      await rollback(async (tx) => {
        await tx.execute(
          sql`UPDATE dataset_embeddings SET vector=${vector}::vector WHERE workspace_id=${datasetWorkspaceId}`,
        );
        expect(await adapter.canRetrieve(tx, access, selection)).toBe(false);
        await expect(adapter.rank(tx, access, "x", query)).rejects.toThrow(
          "GENERATION_SEMANTIC_UNAVAILABLE",
        );
      });
    },
  );
  it.each([
    [
      "open duplicates",
      sql`INSERT INTO dataset_duplicates(workspace_id,left_id,right_id,reason) VALUES (${datasetWorkspaceId},${first},${second},'review')`,
    ],
    [
      "older recording",
      sql`UPDATE dataset_recordings SET generation=generation+1 WHERE id=${secondary}`,
    ],
    [
      "cancelled recording",
      sql`UPDATE dataset_recordings SET cancelled=true WHERE id=${secondary}`,
    ],
    [
      "exhausted budget",
      sql`INSERT INTO dataset_budget(workspace_id,calls,call_limit) VALUES (${datasetWorkspaceId},1,2)`,
    ],
    ["wrong model", sql`UPDATE dataset_embeddings SET model='other'`],
  ] as const)("blocks readiness for %s", async (_, statement) => {
    await rollback(async (tx) => {
      await tx.execute(statement);
      expect(await adapter.canRetrieve(tx, access, selection)).toBe(false);
    });
  });
});
