import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  type DatasetAnswer,
  type Intelligence,
  inspiration,
  observationSchema,
  patternSchema,
} from "@repo/datasets";
import { parseCorpus } from "@repo/datasets/corpus";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { corpusStats, importCorpus, indexCorpus } from "./corpus";
import type { Database, Row } from "./db";
import { DatasetService, digest } from "./service";
import { localStore } from "./storage";

const observation = (n: number) => ({
  platform: "x",
  postType: "text",
  platformId: null,
  author: `Author ${n}`,
  handle: null,
  body: `A concrete writing lesson number ${n}`,
  publicationLabel: null,
  hashtags: [],
  links: [],
  metrics: [],
  mediaType: "none",
  completeness: "complete",
  incompleteReasons: [],
  threadComplete: null,
  relationship: null,
  evidence: [{ frameId: "f0", field: "body", confidence: null, box: null }],
});
const patterns = {
  hook: null,
  topic: "writing",
  niche: null,
  audience: null,
  tone: null,
  narrative: null,
  emotion: null,
  cta: null,
  format: null,
  persuasion: null,
  explanation: "A useful writing lesson.",
};
const sourceRows = Array.from({ length: 233 }, (_, n) => ({
  postId: randomUUID(),
  sourceRecording: "X_posts_only.mp4",
  reviewState: "needs_review",
  observed: observation(n),
  patterns,
  modelVersions: { vision: "original/vision" },
  evidence: [
    { frames: [{ key: "original/private/frame", timestampMs: n * 1000 }] },
  ],
}));
const text = sourceRows.map((row) => JSON.stringify(row)).join("\n");

describe("persistent corpus admission and batched indexing", () => {
  let pg: PGlite,
    db: Database,
    service: DatasetService,
    root: string,
    sourceId: string;
  let indexReadSizes: number[] | null = null;
  const workspace = randomUUID(),
    other = randomUUID(),
    actor = "user_admin";
  const embedMany = vi.fn<NonNullable<Intelligence["embedMany"]>>(
    async (texts) => ({
      vectors: texts.map(() => [1, 0, 0]),
      model: "fixture/embed",
    }),
  );
  const input = () => ({
    workspaceId: workspace,
    key: "x-posts-complete-v1",
    sourceRef: "git:source-commit:corpus.jsonl",
    text,
    declaration:
      "User explicitly admitted all 233 complete posts as an unverified research corpus.",
    admit: true as const,
  });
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
    type Conn = {
      query: (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>;
    };
    const adapt = (conn: Conn): Database => ({
      query: async <T extends Row>(sql: string, params: unknown[] = []) => {
        const rows = (await conn.query(sql, params)).rows as T[];
        if (indexReadSizes)
          indexReadSizes.push(
            rows.filter((row) => row.observed && row.patterns).length,
          );
        return rows;
      },
      transaction: (fn) => pg.transaction((tx) => fn(adapt(tx))),
    });
    db = adapt(pg);
    root = await mkdtemp(join(tmpdir(), "corpus-test-"));
    await db.query(
      "INSERT INTO dataset_workspaces(id,name) VALUES($1,'Corpus'),($2,'Other')",
      [workspace, other],
    );
    await db.query(
      "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'administrator'),($1,'user_consumer','consumer')",
      [workspace, actor],
    );
    const unavailable = async (): Promise<never> => {
      throw new Error(
        "No extraction, classification or single embedding allowed",
      );
    };
    service = new DatasetService(
      db,
      localStore(root),
      {
        extract: unavailable,
        classify: unavailable,
        embed: unavailable,
        embedMany,
      },
      "fixture/embed",
      25,
    );
  }, 30000);
  afterAll(async () => {
    await pg?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });
  it("validates source rows and requires explicit admission by a current administrator", async () => {
    expect(parseCorpus(text)).toHaveLength(233);
    expect(() =>
      parseCorpus(`${text}\n${JSON.stringify(sourceRows[0])}`),
    ).toThrow(/line 234/);
    await expect(
      importCorpus(service, "user_consumer", input()),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      importCorpus(service, actor, { ...input(), workspaceId: other }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      importCorpus(service, actor, { ...input(), admit: false } as never),
    ).rejects.toThrow();
    expect(await db.query("SELECT id FROM dataset_recordings")).toEqual([]);
  });
  it("durably imports all 233 without inventing local video/frame evidence or running models", async () => {
    const result = await importCorpus(service, actor, input());
    sourceId = result.sourceId;
    expect(result).toMatchObject({ imported: 233, reused: 0 });
    const stats = await corpusStats(service, actor, workspace, sourceId);
    expect(stats).toMatchObject({ imported: 233, eligible: 233, indexed: 0 });
    expect(embedMany).not.toHaveBeenCalled();
    const [source] = await db.query(
      "SELECT media_type,object_key,metadata FROM dataset_recordings WHERE id=$1",
      [sourceId],
    );
    expect(source.media_type).toBe("application/x-ndjson");
    expect(
      Buffer.from(
        await service.storage.bytes(String(source.object_key)),
      ).toString(),
    ).toBe(text);
    const [revision] = await db.query(
      "SELECT model_versions FROM dataset_revisions LIMIT 1",
    );
    expect(revision.model_versions).toMatchObject({
      sourceReviewState: "needs_review",
      sourceRef: input().sourceRef,
    });
    expect(
      await db.query(
        "SELECT count(*)::int AS n FROM dataset_decisions WHERE action='approve'",
      ),
    ).toEqual([{ n: 233 }]);
    expect(
      await db.query(
        "SELECT count(*)::int AS n FROM dataset_evidence WHERE frames<>'[]'::jsonb",
      ),
    ).toEqual([{ n: 0 }]);
    expect(await db.query("SELECT id FROM dataset_jobs")).toEqual([]);
  });
  it("rejects stale provenance and altered immutable source bytes on reuse", async () => {
    await expect(
      importCorpus(service, actor, {
        ...input(),
        sourceRef: "git:another-commit:corpus.jsonl",
      }),
    ).rejects.toMatchObject({ code: "CORPUS_CHANGED" });
    const [source] = await db.query(
      "SELECT object_key FROM dataset_recordings WHERE id=$1",
      [sourceId],
    );
    const file = join(root, String(source.object_key));
    await writeFile(file, "tampered");
    try {
      await expect(importCorpus(service, actor, input())).rejects.toMatchObject(
        { code: "CORPUS_CHANGED" },
      );
    } finally {
      await writeFile(file, text);
    }
  });
  it("indexes in four bounded calls and makes retries reuse posts and vectors", async () => {
    indexReadSizes = [];
    const result = await indexCorpus(service, actor, workspace, sourceId);
    const maxContentRows = Math.max(...indexReadSizes);
    indexReadSizes = null;
    expect(result).toMatchObject({ indexed: 233, batches: 4, remaining: 0 });
    expect(maxContentRows).toBeLessThanOrEqual(64);
    expect(embedMany.mock.calls.map(([texts]) => texts.length)).toEqual([
      64, 64, 64, 41,
    ]);
    expect(
      await corpusStats(service, "user_consumer", workspace, sourceId),
    ).toMatchObject({ imported: 233, eligible: 233, indexed: 233 });
    const second = await importCorpus(service, actor, input());
    expect(second).toMatchObject({ imported: 0, reused: 233 });
    expect(
      await indexCorpus(service, actor, workspace, sourceId),
    ).toMatchObject({ indexed: 0, batches: 0, remaining: 0 });
    expect(embedMany).toHaveBeenCalledTimes(4);
    expect(
      await db.query("SELECT calls FROM dataset_budget WHERE workspace_id=$1", [
        workspace,
      ]),
    ).toEqual([{ calls: 4 }]);
    expect(
      (
        await service.search("user_consumer", {
          workspaceId: workspace,
          query: "232",
          mode: "keyword",
        })
      ).items,
    ).toHaveLength(1);
    await expect(
      corpusStats(service, actor, other, sourceId),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("returns corpus counts without transferring post content or the embedding catalog", async () => {
    let bytes = 0;
    const meter = (connection: Database): Database => ({
      query: async <T extends Row>(sql: string, params?: unknown[]) => {
        const rows = await connection.query<T>(sql, params);
        bytes += Buffer.byteLength(JSON.stringify(rows));
        return rows;
      },
      transaction: (fn) => connection.transaction((tx) => fn(meter(tx))),
    });
    const measured = new DatasetService(
      meter(db),
      service.storage,
      service.ai,
      service.embeddingModel,
      service.callLimit,
    );
    const stats = await corpusStats(measured, actor, workspace, sourceId);
    expect(stats).toMatchObject({ imported: 233, eligible: 233, indexed: 233 });
    if (process.env.CORPUS_EGRESS_EVIDENCE)
      await writeFile(
        process.env.CORPUS_EGRESS_EVIDENCE,
        JSON.stringify({ posts: 233, resultBytes: bytes, stats }, null, 2),
      );
    expect(bytes).toBeLessThan(16000);
  });
  it("does not count a stale content hash as indexed", async () => {
    const [embedding] = await db.query(
      "SELECT revision_id,content_hash FROM dataset_embeddings WHERE workspace_id=$1 LIMIT 1",
      [workspace],
    );
    await db.query(
      "UPDATE dataset_embeddings SET content_hash='stale' WHERE revision_id=$1",
      [embedding.revision_id],
    );
    try {
      expect(
        await corpusStats(service, actor, workspace, sourceId),
      ).toMatchObject({ eligible: 233, indexed: 232 });
    } finally {
      await db.query(
        "UPDATE dataset_embeddings SET content_hash=$2 WHERE revision_id=$1",
        [embedding.revision_id, embedding.content_hash],
      );
    }
  });
  it("rejects changed snapshots and never resurrects a removed or edited post", async () => {
    await expect(
      importCorpus(service, actor, { ...input(), text: `${text}\n` }),
    ).rejects.toMatchObject({ code: "CORPUS_CHANGED" });
    const [post] = await db.query("SELECT id FROM dataset_posts LIMIT 1");
    await db.query("UPDATE dataset_posts SET suspended=true WHERE id=$1", [
      post.id,
    ]);
    await expect(importCorpus(service, actor, input())).rejects.toMatchObject({
      code: "CORPUS_CHANGED",
    });
    await db.query("UPDATE dataset_posts SET suspended=false WHERE id=$1", [
      post.id,
    ]);
  });
  it("prevents concurrent indexers from repeating the same paid batch", async () => {
    const [vector] = await db.query(
      "SELECT revision_id FROM dataset_embeddings LIMIT 1",
    );
    await db.query("DELETE FROM dataset_embeddings WHERE revision_id=$1", [
      vector.revision_id,
    ]);
    let started: () => void = () => {};
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    embedMany.mockImplementationOnce(async (texts) => {
      started();
      await gate;
      return { vectors: texts.map(() => [1, 0, 0]), model: "fixture/embed" };
    });
    const first = indexCorpus(service, actor, workspace, sourceId);
    await waiting;
    try {
      await expect(
        indexCorpus(service, actor, workspace, sourceId),
      ).rejects.toMatchObject({ code: "CORPUS_INDEXING" });
    } finally {
      release();
    }
    expect(await first).toMatchObject({ indexed: 1, batches: 1 });
    expect(embedMany).toHaveBeenCalledTimes(5);
  });
  it("resumes after a failed paid batch without embedding completed revisions again", async () => {
    const otherImport = await importCorpus(service, actor, {
      ...input(),
      key: "resume-corpus",
    });
    embedMany
      .mockImplementationOnce(async (texts) => ({
        vectors: texts.map(() => [1, 0, 0]),
        model: "fixture/embed",
      }))
      .mockRejectedValueOnce(new Error("provider unavailable"));
    await expect(
      indexCorpus(service, actor, workspace, otherImport.sourceId),
    ).rejects.toThrow("provider unavailable");
    expect(
      await corpusStats(service, actor, workspace, otherImport.sourceId),
    ).toMatchObject({ imported: 233, indexed: 64 });
    const before = embedMany.mock.calls.length;
    expect(
      await indexCorpus(service, actor, workspace, otherImport.sourceId),
    ).toMatchObject({ indexed: 169, batches: 3, remaining: 0 });
    expect(
      embedMany.mock.calls.slice(before).map(([texts]) => texts.length),
    ).toEqual([64, 64, 41]);
  });
  it("rehydrates saved citations only for current eligible revisions and members", async () => {
    const [post] = await db.query(
      "SELECT p.id,p.current_revision_id FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id WHERE p.workspace_id=$1 AND r.state='approved' LIMIT 1",
      [workspace],
    );
    const answer: DatasetAnswer = {
      status: "answered",
      statements: [{ text: "A grounded writing lesson", sourceIds: ["S1"] }],
      sources: [
        {
          sourceId: "S1",
          postId: String(post.id),
          revisionId: String(post.current_revision_id),
          platform: "x",
          author: null,
          body: "",
          truncated: false,
        },
      ],
      model: "fixture",
      promptVersion: "v1",
      usage: null,
    };
    const hydrated = await service.readAnswer(actor, workspace, answer);
    expect(hydrated.sources[0].body).toContain("writing lesson");
    await expect(
      service.readAnswer("outsider", workspace, answer),
    ).rejects.toBeDefined();
    await expect(
      service.readAnswer(actor, workspace, {
        ...answer,
        sources: [{ ...answer.sources[0], revisionId: randomUUID() }],
      }),
    ).rejects.toMatchObject({ code: "ANSWER_STALE" });
    await db.query("UPDATE dataset_posts SET suspended=true WHERE id=$1", [
      post.id,
    ]);
    await expect(
      service.readAnswer(actor, workspace, answer),
    ).rejects.toMatchObject({ code: "ANSWER_STALE" });
    await db.query("UPDATE dataset_posts SET suspended=false WHERE id=$1", [
      post.id,
    ]);
    await db.query(
      "UPDATE dataset_memberships SET enabled=false WHERE workspace_id=$1 AND user_id=$2",
      [workspace, actor],
    );
    await expect(
      service.readAnswer(actor, workspace, answer),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await db.query(
      "UPDATE dataset_memberships SET enabled=true WHERE workspace_id=$1 AND user_id=$2",
      [workspace, actor],
    );
    await db.query("UPDATE dataset_workspaces SET enabled=false WHERE id=$1", [
      workspace,
    ]);
    await expect(
      service.readAnswer(actor, workspace, answer),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await db.query("UPDATE dataset_workspaces SET enabled=true WHERE id=$1", [
      workspace,
    ]);
    const [recording] = await db.query(
      "SELECT permission_version FROM dataset_recordings WHERE id=$1",
      [sourceId],
    );
    const revoked = await service.permissions(actor, sourceId, {
      expectedVersion: Number(recording.permission_version),
      permissions: {
        internalReview: "allowed",
        downstreamUse: "allowed",
        externalModel: "denied",
      },
      reason: "Verify cited answer access is current.",
    });
    await expect(
      service.readAnswer(actor, workspace, answer),
    ).rejects.toMatchObject({ code: "ANSWER_STALE" });
    await service.permissions(actor, sourceId, {
      expectedVersion: Number(revoked.permission_version),
      permissions: {
        internalReview: "allowed",
        downstreamUse: "allowed",
        externalModel: "allowed",
      },
      reason: "Restore cited answer access for the fixture.",
    });
  });
  it("bounds routing, skips embeddings for exact matches and reuses only current cited revisions", async () => {
    const old = { ...service.ai };
    const answer = vi.fn<NonNullable<Intelligence["answer"]>>(
      async (_question, sources) => ({
        value: {
          status: "answered",
          statements: [
            {
              text: "A useful writing pattern",
              sourceIds: [sources[0].sourceId],
            },
          ],
        },
        model: "fixture/answer",
        promptVersion: "v2",
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    );
    const embed = vi.fn(async () => ({
      vector: [1, 0, 0],
      model: "fixture/embed",
    }));
    const planChat = vi.fn(async () => ({
      intent: "general" as const,
      response: "Hello",
      query: "",
      purpose: "answer" as const,
      reusePrevious: false,
    }));
    Object.assign(service.ai, { answer, embed, planChat });
    const calls = async () =>
      Number(
        (
          await db.query(
            "SELECT calls FROM dataset_budget WHERE workspace_id=$1",
            [workspace],
          )
        )[0].calls,
      );
    const before = await calls();
    try {
      await expect(
        service.planChat(
          "outsider",
          workspace,
          "{}",
          new AbortController().signal,
        ),
      ).rejects.toBeDefined();
      expect(planChat).not.toHaveBeenCalled();
      expect(
        await service.planChat(
          actor,
          workspace,
          "{}",
          new AbortController().signal,
        ),
      ).toMatchObject({ intent: "general" });
      expect(await calls()).toBe(before + 1);
      const first = await service.answer(
        actor,
        {
          workspaceId: workspace,
          question: "What does Author 0 say?",
          mode: "hybrid",
        },
        undefined,
        { query: "Author 0", preferKeywords: true },
      );
      expect(first.sources[0].author).toBe("Author 0");
      expect(embed).not.toHaveBeenCalled();
      expect(await calls()).toBe(before + 2);
      const references = first.sources.map(({ postId, revisionId }) => ({
        postId,
        revisionId,
      }));
      await service.answer(
        actor,
        {
          workspaceId: workspace,
          question: "Turn that into a post",
          mode: "keyword",
        },
        undefined,
        {
          references,
          context: {
            purpose: "draft",
            conversation: "Previous writing example",
          },
        },
      );
      expect(answer.mock.calls.at(-1)?.[3]).toMatchObject({ purpose: "draft" });
      expect(await calls()).toBe(before + 3);
      await expect(
        service.answer(
          actor,
          {
            workspaceId: workspace,
            question: "Make it shorter",
            mode: "keyword",
          },
          undefined,
          { references: [{ ...references[0], revisionId: randomUUID() }] },
        ),
      ).rejects.toMatchObject({ code: "ANSWER_STALE" });
      expect(await calls()).toBe(before + 3);
      await service.answer(
        actor,
        { workspaceId: workspace, question: "A new topic", mode: "hybrid" },
        undefined,
        { query: "unmatched-orchard-cloud", preferKeywords: true },
      );
      expect(embed).toHaveBeenCalledTimes(1);
      expect(await calls()).toBe(before + 5);
    } finally {
      Object.assign(service.ai, old);
    }
  });
  it("recognizes schema-ordered client embeddings without invalidating the legacy index", async () => {
    const [row] = await db.query(
      "SELECT r.id,r.observed,r.patterns FROM dataset_revisions r JOIN dataset_evidence e ON e.post_id=r.post_id WHERE e.recording_id=$1 AND r.state='approved' LIMIT 1",
      [sourceId],
    );
    const canonical = digest(
      inspiration(
        observationSchema.parse(row.observed),
        patternSchema.parse(row.patterns),
      ),
    );
    await db.query(
      "UPDATE dataset_embeddings SET content_hash=$2 WHERE revision_id=$1",
      [row.id, canonical],
    );
    expect(
      await corpusStats(service, actor, workspace, sourceId),
    ).toMatchObject({ indexed: 233 });
    await db.query(
      "UPDATE dataset_embeddings SET content_hash='unrelated' WHERE revision_id=$1",
      [row.id],
    );
    expect(
      await corpusStats(service, actor, workspace, sourceId),
    ).toMatchObject({ indexed: 232 });
    await db.query(
      "UPDATE dataset_embeddings SET content_hash=$2 WHERE revision_id=$1",
      [row.id, canonical],
    );
  });
  it("admits and indexes LinkedIn posts and comments with platform-scoped search and citations", async () => {
    const linkedin = [false, true].map((comment, n) => ({
      ...sourceRows[n],
      postId: randomUUID(),
      observed: {
        ...observation(n),
        platform: "linkedin",
        author: comment ? "Reader" : "Lyra",
        body: comment
          ? "Comment about Lyra workload and burnout"
          : "Lyra hiring and employee wellbeing",
        relationship: comment
          ? {
              kind: "reply",
              visibleTarget: "https://www.linkedin.com/posts/lyra-123",
            }
          : null,
      },
    }));
    const admitted = await importCorpus(service, actor, {
      ...input(),
      key: "linkedin-corpus",
      text: linkedin.map((r) => JSON.stringify(r)).join("\n"),
    });
    expect(
      await indexCorpus(service, actor, workspace, admitted.sourceId),
    ).toMatchObject({ indexed: 2, remaining: 0 });
    const found = await service.search(actor, {
      workspaceId: workspace,
      query: "burnout",
      mode: "keyword",
      filters: { platform: "linkedin" },
    });
    expect(found.items).toHaveLength(1);
    expect(found.items[0].observed).toMatchObject({
      platform: "linkedin",
      author: "Reader",
    });
    expect(
      (
        await service.search(actor, {
          workspaceId: workspace,
          query: "burnout",
          mode: "keyword",
          filters: { platform: "x" },
        })
      ).items,
    ).toHaveLength(0);
    const answer: DatasetAnswer = {
      status: "answered",
      statements: [{ text: "Workload concern", sourceIds: ["S1"] }],
      sources: [
        {
          sourceId: "S1",
          postId: String(found.items[0].id),
          revisionId: String(found.items[0].revision_id),
          platform: "linkedin",
          author: null,
          body: "",
          truncated: false,
        },
      ],
      model: "fixture",
      promptVersion: "v1",
      usage: null,
    };
    expect(
      (await service.readAnswer(actor, workspace, answer)).sources[0].body,
    ).toContain("burnout");
  });
  it("reindexes into a separate Mistral vector space in one reserved call per batch", async () => {
    const model = "mistral-embed";
    const sizes: number[] = [];
    const mistral = new DatasetService(
      db,
      service.storage,
      {
        ...service.ai,
        embedMany: async (texts) => {
          sizes.push(texts.length);
          return { model, vectors: texts.map(() => [0, 1]) };
        },
      },
      model,
      service.callLimit,
    );
    const before = await corpusStats(mistral, actor, workspace, sourceId);
    expect(before.indexed).toBe(0);
    expect(
      await indexCorpus(mistral, actor, workspace, sourceId),
    ).toMatchObject({ indexed: 233, batches: 8 });
    expect(sizes).toEqual([32, 32, 32, 32, 32, 32, 32, 9]);
    expect(
      await indexCorpus(mistral, actor, workspace, sourceId),
    ).toMatchObject({ indexed: 0, batches: 0 });
    expect(
      await corpusStats(mistral, actor, workspace, sourceId),
    ).toMatchObject({ indexed: 233, callsUsed: before.callsUsed + 8 });
    expect(
      (await corpusStats(service, actor, workspace, sourceId)).indexed,
    ).toBe(233);
  });
  it("revocation excludes all imported posts and blocks indexing without provider spend", async () => {
    const before = embedMany.mock.calls.length;
    const [recording] = await db.query(
      "SELECT permission_version FROM dataset_recordings WHERE id=$1",
      [sourceId],
    );
    await service.permissions(actor, sourceId, {
      expectedVersion: Number(recording.permission_version),
      permissions: {
        internalReview: "allowed",
        downstreamUse: "allowed",
        externalModel: "denied",
      },
      reason: "Revoke external model use.",
    });
    expect(
      await corpusStats(service, actor, workspace, sourceId),
    ).toMatchObject({ imported: 233, eligible: 0, indexed: 0 });
    await expect(
      indexCorpus(service, actor, workspace, sourceId),
    ).rejects.toMatchObject({ code: "CORPUS_UNAVAILABLE" });
    expect(embedMany).toHaveBeenCalledTimes(before);
  });
  it("preserves embedding hash compatibility for escaped and Unicode pattern values", async () => {
    const imported = await importCorpus(service, actor, {
      ...input(),
      key: "escaped-patterns",
      text: JSON.stringify({
        ...sourceRows[0],
        patterns: {
          ...patterns,
          explanation: 'quote " slash \\ newline \n tab \t emoji 🐟 café 漢字',
          hook: "\b\f\r\u0001",
        },
      }),
    });
    expect(
      await indexCorpus(service, actor, workspace, imported.sourceId),
    ).toMatchObject({ indexed: 1 });
    expect(
      await corpusStats(service, actor, workspace, imported.sourceId),
    ).toMatchObject({ eligible: 1, indexed: 1 });
    expect(
      await indexCorpus(service, actor, workspace, imported.sourceId),
    ).toMatchObject({ indexed: 0 });
  });
  it("backfills approved recording revisions without reapproval or replacing old vectors", async () => {
    await db.query(
      "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'administrator'),($1,'user_consumer','consumer')",
      [other, actor],
    );
    const { sourceId: recording } = await importCorpus(service, actor, {
      ...input(),
      workspaceId: other,
      text: JSON.stringify(sourceRows[0]),
    });
    await db.query(
      "UPDATE dataset_recordings SET media_type='video/mp4', metadata='{}'::jsonb WHERE id=$1",
      [recording],
    );
    await indexCorpus(service, actor, other, recording);
    const model = "mistral-embed";
    const embed = vi.fn(async () => ({ model, vectors: [[0, 1]] }));
    const next = new DatasetService(
      db,
      service.storage,
      { ...service.ai, embedMany: embed },
      model,
      25,
    );
    const stats = () => corpusStats(next, actor, other, recording);
    expect(await stats()).toMatchObject({
      eligible: 1,
      indexed: 0,
      sourceRef: recording,
    });
    await expect(
      indexCorpus(next, "user_consumer", other, recording),
    ).rejects.toThrow();
    expect(embed).not.toHaveBeenCalled();
    await indexCorpus(next, actor, other, recording);
    await indexCorpus(next, actor, other, recording);
    expect(embed).toHaveBeenCalledTimes(1);
    expect((await stats()).indexed).toBe(1);
    expect((await corpusStats(service, actor, other, recording)).indexed).toBe(
      1,
    );
  });
});
