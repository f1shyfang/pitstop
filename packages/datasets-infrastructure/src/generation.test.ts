import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Row } from "./db";
import {
  type GenerationReadTx,
  loadGenerationExamples,
  rankGenerationExamples,
  rankSocialGenerationExamples,
  socialFitCandidates,
  socialRetrievalAvailable,
} from "./generation";

describe("generation dataset export SQL (PGlite supplement, not native AppTx evidence)", () => {
  let pg: PGlite;
  const workspace = randomUUID(),
    other = randomUUID();
  let tx: GenerationReadTx;
  const ids: Record<string, string> = {};
  const recordings: Record<string, string> = {};
  beforeAll(async () => {
    pg = new PGlite({ extensions: { vector } });
    await pg.waitReady;
    await pg.exec(
      await readFile(
        new URL(
          "../../../apps/web/drizzle/0002_wakeful_mongu.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    tx = {
      query: async <T extends Row>(sql: string, params: unknown[] = []) =>
        (await pg.query<T>(sql, params)).rows,
    };
    await pg.query(
      "INSERT INTO dataset_workspaces(id,name) VALUES ($1,'A'),($2,'B')",
      [workspace, other],
    );
    for (const [name, permission, platform, scope, state, completeness] of [
      ["good", "allowed", "x", workspace, "approved", "complete"],
      ["private", "denied", "x", workspace, "approved", "complete"],
      ["unknown", "unknown", "x", workspace, "approved", "complete"],
      ["foreign", "allowed", "x", other, "approved", "complete"],
      ["linkedin", "allowed", "linkedin", workspace, "approved", "complete"],
      ["rejected", "allowed", "x", workspace, "rejected", "complete"],
      ["partial", "allowed", "x", workspace, "approved", "partial"],
    ]) {
      const post =
          name === "good"
            ? "aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa"
            : randomUUID(),
        revision = randomUUID(),
        recording = randomUUID();
      ids[name] = post;
      recordings[name] = recording;
      await pg.query(
        "INSERT INTO dataset_posts(id,workspace_id) VALUES ($1,$2)",
        [post, scope],
      );
      await pg.query(
        "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by) VALUES ($1,$2,$3,$4::jsonb,'{}'::jsonb,$5,'reviewer')",
        [
          revision,
          scope,
          post,
          JSON.stringify({ platform, body: "A writing lesson", completeness }),
          state,
        ],
      );
      await pg.query(
        "UPDATE dataset_posts SET current_revision_id=$1 WHERE id=$2",
        [revision, post],
      );
      await pg.query(
        "INSERT INTO dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,declaration,upload_state,permissions) VALUES ($1,$2,'uploader','feed.mp4','video/mp4',1,'private-key','permission declaration','ready',$3::jsonb)",
        [
          recording,
          scope,
          JSON.stringify({
            internalReview: "allowed",
            downstreamUse: "allowed",
            externalModel: permission,
          }),
        ],
      );
      await pg.query(
        "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) VALUES ($1,$2,$3,1,$4,'[]'::jsonb,'[]'::jsonb)",
        [scope, post, recording, name],
      );
      await pg.query(
        "INSERT INTO dataset_embeddings(workspace_id,revision_id,model,content_hash,vector) VALUES ($1,$2,'fixture/model-v1','hash','[1,0,0]')",
        [scope, revision],
      );
    }
  }, 30000);
  afterAll(async () => {
    await pg?.close();
  });
  it("excludes private, unknown-purpose, foreign, wrong-platform and unapproved records", async () => {
    const rows = await loadGenerationExamples(tx, {
      workspaceId: workspace,
      platform: "x",
      postIds: Object.values(ids),
    });
    expect(rows.map((r) => r.id)).toEqual([ids.good]);
    expect(rows[0].source_permissions).toEqual([
      { recordingId: recordings.good, permissionVersion: 1 },
    ]);
  });
  it("uses exact model/dimensions and never falls back to other semantic embeddings", async () => {
    const good = await rankGenerationExamples(tx, {
      workspaceId: workspace,
      platform: "x",
      query: "unmatched",
      vector: [1, 0, 0],
      embeddingModel: "fixture/model-v1",
    });
    expect(good.map((r) => r.row.id)).toEqual([ids.good]);
    expect(
      await rankGenerationExamples(tx, {
        workspaceId: workspace,
        platform: "x",
        query: "unmatched",
        vector: [1, 0],
        embeddingModel: "fixture/model-v1",
      }),
    ).toEqual([]);
    expect(
      await rankGenerationExamples(tx, {
        workspaceId: workspace,
        platform: "x",
        query: "unmatched",
        vector: [1, 0, 0],
        embeddingModel: "fixture/model-v2",
      }),
    ).toEqual([]);
  });
  it("requires a compatible nonzero semantic rank even with keyword matches", async () => {
    const input = {
      workspaceId: workspace,
      platform: "x" as const,
      query: "writing",
      embeddingModel: "fixture/model-v1",
      vector: [1, 0, 0],
      dimensions: 3,
    };
    const rows = await rankSocialGenerationExamples(tx, input);
    expect(rows.map(({ row }) => row.id)).toEqual([ids.good]);
    expect(rows[0].score).toBeCloseTo(2 / 61);
    expect(
      await socialRetrievalAvailable(tx, {
        workspaceId: workspace,
        platform: "x",
        embeddingModel: input.embeddingModel,
        dimensions: 3,
        callLimit: 1,
      }),
    ).toBe(false);
    await expect(
      rankSocialGenerationExamples(tx, { ...input, embeddingModel: "missing" }),
    ).rejects.toThrow("GENERATION_SEMANTIC_UNAVAILABLE");
    await expect(
      rankSocialGenerationExamples(tx, { ...input, dimensions: 2 }),
    ).rejects.toThrow("INVALID_GENERATION_VECTOR");
    await expect(
      rankSocialGenerationExamples(tx, {
        ...input,
        dimensions: 2,
        vector: [1, 0],
      }),
    ).rejects.toThrow("GENERATION_SEMANTIC_UNAVAILABLE");
    await pg.query(
      "UPDATE dataset_embeddings SET vector='[0,0,0]' WHERE workspace_id=$1",
      [workspace],
    );
    try {
      await expect(rankSocialGenerationExamples(tx, input)).rejects.toThrow(
        "GENERATION_SEMANTIC_UNAVAILABLE",
      );
    } finally {
      await pg.query(
        "UPDATE dataset_embeddings SET vector='[1,0,0]' WHERE workspace_id=$1",
        [workspace],
      );
    }
  });
  it("matches uppercase UUID exclusions before readiness, sizing and both ranks while preserving opaque keys", async () => {
    await pg.exec("BEGIN");
    try {
      await pg.query(
        "UPDATE dataset_revisions SET observed=$2::jsonb WHERE post_id=$1",
        [
          ids.linkedin,
          JSON.stringify({
            platform: "x",
            body: "Another writing tip",
            completeness: "complete",
          }),
        ],
      );
      const scope = {
        workspaceId: workspace,
        platform: "x" as const,
        embeddingModel: "fixture/model-v1",
        dimensions: 3,
      };
      const exclusions = [ids.good.toUpperCase(), "Opaque-Key"];
      expect(
        await socialRetrievalAvailable(tx, { ...scope, callLimit: 1 }),
      ).toBe(true);
      const parameters: unknown[] = [];
      const observed: GenerationReadTx = {
        query: async <T extends Row>(sql: string, params: unknown[] = []) => {
          parameters.push(params[2]);
          return tx.query<T>(sql, params);
        },
      };
      const ready = await socialRetrievalAvailable(observed, {
        ...scope,
        exclusions,
        callLimit: 1,
      });
      const input = { ...scope, query: "writing", exclusions };
      const fit = await socialFitCandidates(observed, input);
      const ranked = await rankSocialGenerationExamples(observed, {
        ...input,
        vector: [1, 0, 0],
      });
      expect(ready).toBe(false);
      expect(fit.map((r) => r.id)).toEqual([ids.linkedin]);
      expect(ranked.map((r) => r.row.id)).toEqual([ids.linkedin]);
      expect(ranked[0].score).toBeCloseTo(2 / 61);
      expect(parameters).toEqual(
        Array(4).fill(JSON.stringify([ids.good, "Opaque-Key"])),
      );
      expect(exclusions[0]).toBe(ids.good.toUpperCase());
    } finally {
      await pg.exec("ROLLBACK");
    }
  });
  it("fuses duplicate social bodies once without mixing source permissions or changing non-social ranks", async () => {
    await pg.exec("BEGIN");
    try {
      // Only the original matches the keyword. Only the copy is indexed.
      await pg.query(
        "UPDATE dataset_revisions SET observed=$2::jsonb WHERE post_id=$1",
        [
          ids.linkedin,
          JSON.stringify({
            platform: "x",
            body: "Ａ ＷＲＩＴＩＮＧ\tＬＥＳＳＯＮ",
            completeness: "complete",
          }),
        ],
      );
      await pg.query(
        "DELETE FROM dataset_embeddings WHERE revision_id=(SELECT current_revision_id FROM dataset_posts WHERE id=$1)",
        [ids.good],
      );
      const scope = {
        workspaceId: workspace,
        platform: "x" as const,
        embeddingModel: "fixture/model-v1",
      };
      const input = { ...scope, query: "writing", vector: [1, 0, 0] };
      expect(
        await socialRetrievalAvailable(tx, {
          ...scope,
          dimensions: 3,
          callLimit: 1,
        }),
      ).toBe(false);
      const ranked = await rankSocialGenerationExamples(tx, {
        ...input,
        dimensions: 3,
      });
      expect(ranked).toHaveLength(1);
      expect(ranked[0].score).toBeCloseTo(2 / 61);
      expect(ranked[0].row.id).toBe(ids.linkedin);
      expect(ranked[0].row.source_permissions).toMatchObject([
        { recordingId: recordings.linkedin },
      ]);
      expect(await rankGenerationExamples(tx, input)).toHaveLength(2);
      await expect(
        rankSocialGenerationExamples(tx, {
          ...input,
          dimensions: 3,
          exclusions: [ids.linkedin],
        }),
      ).rejects.toThrow("GENERATION_SEMANTIC_UNAVAILABLE");
    } finally {
      await pg.exec("ROLLBACK");
    }
  });
  it("probes only rankable authorized bodies before embedding, with the same model, query and exclusions", async () => {
    const scope = {
      workspaceId: workspace,
      platform: "x" as const,
      embeddingModel: "fixture/model-v1",
      dimensions: 3,
      exclusions: [] as string[],
      query: "unmatched",
    };
    const semantic = await socialFitCandidates(tx, scope);
    expect(semantic).toEqual([
      {
        id: ids.good,
        revision_id: expect.any(String),
        observed: { platform: "x", body: "A writing lesson" },
        patterns: {},
        source_permissions: [
          expect.objectContaining({
            recordingId: recordings.good,
            permissionVersion: 1,
          }),
        ],
      },
    ]);
    for (const change of [
      { dimensions: 2 },
      { embeddingModel: "other" },
      { exclusions: [ids.good], query: "writing" },
    ])
      expect(await socialFitCandidates(tx, { ...scope, ...change })).toEqual(
        [],
      );
    expect(
      await socialFitCandidates(tx, {
        ...scope,
        dimensions: 2,
        query: "writing",
      }),
    ).toEqual(semantic);
    await expect(
      socialFitCandidates(tx, { ...scope, query: "a".repeat(2001) }),
    ).rejects.toThrow("INVALID_GENERATION_QUERY");
    await pg.exec("BEGIN");
    try {
      await pg.query(
        "UPDATE dataset_embeddings SET vector='[0,0,0]' WHERE workspace_id=$1",
        [workspace],
      );
      expect(await socialFitCandidates(tx, scope)).toEqual([]);
      await pg.query(
        "UPDATE dataset_recordings SET cancelled=true WHERE id=$1",
        [recordings.good],
      );
      expect(
        await socialFitCandidates(tx, { ...scope, query: "writing" }),
      ).toEqual([]);
    } finally {
      await pg.exec("ROLLBACK");
    }
  });
  it("pages distinct sizing payloads without discarding alternative representatives", async () => {
    await pg.exec("BEGIN");
    try {
      await pg.query(
        `WITH fixtures AS (
          SELECT n, gen_random_uuid() AS post, gen_random_uuid() AS revision,
            CASE WHEN n<101 THEN 'Tip' WHEN n=101 THEN 'Ｔｉｐ'
              ELSE 'Tip ' || repeat('z',n-101) END AS body FROM generate_series(1,205) n
        ), posts AS (
          INSERT INTO dataset_posts(id,workspace_id,current_revision_id)
          SELECT post,$1,revision FROM fixtures RETURNING id
        ), revisions AS (
          INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by)
          SELECT f.revision,$1,f.post,jsonb_build_object('platform','linkedin','body',f.body,'author','Writer','completeness','complete'),
            jsonb_build_object('topic',CASE WHEN n=2 THEN 'alternate' ELSE 'tip' END),'approved','reviewer'
            FROM fixtures f JOIN posts p ON p.id=f.post RETURNING post_id
        ) INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics)
          SELECT $1,post_id,$2,1,post_id::text,'[]','[]' FROM revisions`,
        [workspace, recordings.good],
      );
      const scope = {
        workspaceId: workspace,
        platform: "linkedin" as const,
        embeddingModel: "fixture/model-v1",
        dimensions: 3,
        exclusions: [ids.linkedin],
        query: "tip",
      };
      const rows = await socialFitCandidates(tx, scope);
      expect(rows).toHaveLength(100);
      expect(
        rows
          .filter((r) => r.observed.body === "Tip")
          .map((r) => r.patterns.topic)
          .sort(),
      ).toEqual(["alternate", "tip"]);
      expect(rows.some((r) => r.observed.body === "Ｔｉｐ")).toBe(true);
      expect(rows[0].observed.author).toBe("Writer");
      const last = rows[rows.length - 1];
      const next = await socialFitCandidates(tx, scope, {
        bodyBytes: Buffer.byteLength(last.observed.body),
        id: last.id,
      });
      expect(next).toHaveLength(7);
      expect(next[0].observed.body.length).toBeGreaterThan(
        last.observed.body.length,
      );
      expect(new Set([...rows, ...next].map((row) => row.id)).size).toBe(107);
    } finally {
      await pg.exec("ROLLBACK");
    }
  });
  it("requires every source recording to permit model processing", async () => {
    await pg.query(
      "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) VALUES ($1,$2,$3,1,'extra-private-source','[]'::jsonb,'[]'::jsonb)",
      [workspace, ids.good, recordings.private],
    );
    expect(
      await loadGenerationExamples(tx, {
        workspaceId: workspace,
        platform: "x",
        postIds: [ids.good],
      }),
    ).toEqual([]);
    await pg.query(
      "DELETE FROM dataset_evidence WHERE occurrence_key='extra-private-source'",
    );
  });
  it("excludes disabled workspaces even before the integrating owner fence", async () => {
    await pg.query("UPDATE dataset_workspaces SET enabled=false WHERE id=$1", [
      workspace,
    ]);
    expect(
      await loadGenerationExamples(tx, {
        workspaceId: workspace,
        platform: "x",
        postIds: [ids.good],
      }),
    ).toEqual([]);
    await pg.query("UPDATE dataset_workspaces SET enabled=true WHERE id=$1", [
      workspace,
    ]);
  });
  it("observes revocation inside the supplied transaction, without opening another connection", async () => {
    await expect(
      pg.transaction(async (transaction) => {
        await transaction.query(
          "UPDATE dataset_recordings SET permissions=jsonb_set(permissions,'{externalModel}','\"denied\"'::jsonb) WHERE id=$1",
          [recordings.good],
        );
        const supplied: GenerationReadTx = {
          query: async <T extends Row>(sql: string, params: unknown[] = []) =>
            (await transaction.query<T>(sql, params)).rows,
        };
        expect(
          await loadGenerationExamples(supplied, {
            workspaceId: workspace,
            platform: "x",
            postIds: [ids.good],
          }),
        ).toEqual([]);
        throw new Error("rollback-test");
      }),
    ).rejects.toThrow("rollback-test");
    expect(
      await loadGenerationExamples(tx, {
        workspaceId: workspace,
        platform: "x",
        postIds: [ids.good],
      }),
    ).toHaveLength(1);
  });
});
