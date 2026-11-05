import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { DatasetError, type Observation, type Patterns } from "@repo/datasets";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, Row } from "./db";
import { eligibleSql } from "./db";
import { resolveDuplicate, updateMembership } from "./operations";
import { DatasetService, enqueue } from "./service";
import { localStore, parseRange } from "./storage";
import { DatasetWorker } from "./worker";

const observed: Observation = {
  platform: "linkedin",
  postType: "text",
  platformId: "visible-123",
  author: "A Creator",
  handle: null,
  body: "A strong hook\nA useful lesson",
  publicationLabel: "2h",
  hashtags: [],
  links: [],
  metrics: [
    { kind: "likes", raw: "1.2K", value: 1200, precision: "approximate" },
  ],
  mediaType: "none",
  completeness: "complete",
  incompleteReasons: [],
  threadComplete: null,
  relationship: null,
  evidence: [
    {
      frameId: "f0",
      field: "body",
      confidence: 0.98,
      box: { x: 0, y: 0, width: 1, height: 1 },
    },
  ],
};
const patterns: Patterns = {
  hook: "lesson",
  topic: "leadership",
  niche: null,
  audience: "founders",
  tone: "direct",
  narrative: "lesson",
  emotion: null,
  cta: null,
  format: "text",
  persuasion: null,
  explanation: "A concise lesson introduced by a strong opening.",
};
describe("persisted dataset pipeline", () => {
  let pg: PGlite,
    db: Database,
    s: DatasetService,
    w: DatasetWorker,
    root: string;
  const workspace = randomUUID(),
    other = randomUUID(),
    user = "user_admin";
  let recordingId: string, postId: string, revisionId: string;
  const mergedAliases: string[] = [];
  beforeAll(async () => {
    pg = new PGlite({ extensions: { vector } });
    await pg.waitReady;
    await pg.exec(
      await readFile(
        new URL(
          "../../../apps/web/drizzle/0000_create_users.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await pg.exec(
      "INSERT INTO users(email) VALUES('existing-user@example.test')",
    );
    await pg.exec(
      await readFile(
        new URL(
          "../../../apps/web/drizzle/0001_sudden_salo.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await pg.exec(
      await readFile(
        new URL(
          "../../../apps/web/drizzle/0002_wakeful_mongu.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await pg.exec(
      await readFile(
        new URL(
          "../../../apps/web/drizzle/0024_post_library_analysis.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    type Queryable = {
      query: (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>;
    };
    const adapt = (conn: Queryable): Database => ({
      query: async <T extends Row>(sql: string, params: unknown[] = []) =>
        (await conn.query(sql, params)).rows as T[],
      transaction: (fn) => pg.transaction((tx) => fn(adapt(tx))),
    });
    db = adapt(pg);
    root = await mkdtemp(join(tmpdir(), "dataset-test-"));
    await db.query(
      "INSERT INTO dataset_workspaces(id,name) VALUES($1,'Team'),($2,'Other')",
      [workspace, other],
    );
    await db.query(
      "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'administrator'),($1,'user_consumer','consumer')",
      [workspace, user],
    );
    s = new DatasetService(
      db,
      localStore(root),
      {
        extract: async () => ({
          value: [structuredClone(observed)],
          model: "test/vision",
          promptVersion: "v1",
        }),
        classify: async () => ({
          value: patterns,
          model: "test/text",
          promptVersion: "v1",
        }),
        embed: async () => ({ vector: [1, 0, 0], model: "test/embedding" }),
      },
      "test/embedding",
      100,
    );
    w = new DatasetWorker(s, {
      validate: async () => ({
        sha256: "a".repeat(64),
        durationMs: 3000,
        width: 1280,
        height: 720,
      }),
      sample: async (_key, prefix) => {
        const key = `${prefix}/frame.jpg`;
        await s.storage.put(key, Buffer.from("frame"));
        return { frames: [{ id: "f0", key, timestampMs: 0 }], capped: false };
      },
    });
  }, 30000);
  afterAll(async () => {
    await pg?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });
  it("requires explicit source permission and finalizes an upload idempotently", async () => {
    expect(await db.query("SELECT email FROM users")).toEqual([
      { email: "existing-user@example.test" },
    ]);
    const input = {
      workspaceId: workspace,
      filename: "feed.mp4",
      bytes: 1,
      mediaType: "video/mp4",
      declaration: "Permission for internal evaluation.",
    };
    const r = await s.createRecording(user, input, "upload-key");
    recordingId = r.id as string;
    expect((await s.createRecording(user, input, "upload-key")).id).toBe(
      recordingId,
    );
    await expect(
      s.createRecording(user, { ...input, bytes: 2 }, "upload-key"),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(s.uploadUrl(user, recordingId)).rejects.toMatchObject({
      code: "PERMISSION_REQUIRED",
    });
    await s.permissions(user, recordingId, {
      expectedVersion: 1,
      permissions: {
        internalReview: "allowed",
        externalModel: "allowed",
        downstreamUse: "allowed",
      },
      reason: "Approved evaluation and reuse.",
    });
    await s.receive(
      user,
      recordingId,
      new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array([1]));
          c.close();
        },
      }),
    );
    const first = await s.complete(user, recordingId),
      again = await s.complete(user, recordingId);
    expect(first.id).toBe(again.id);
  });

  it("resumes through independent media, extraction and classification stages", async () => {
    for (let i = 0; i < 4; i++) expect(await w.tick()).toBe(true);
    const failed = await db.query(
      "SELECT stage,error FROM dataset_jobs WHERE status='failed'",
    );
    expect(failed).toEqual([]);
    const [p] = await db.query(
      "SELECT p.id,p.current_revision_id,r.observed,r.patterns FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id",
    );
    expect(p).toBeDefined();
    postId = p.id as string;
    revisionId = p.current_revision_id as string;
    expect(p.patterns).toEqual(patterns);
    expect((p.observed as Observation).metrics[0].raw).toBe("1.2K");
    expect(await db.query(`SELECT * FROM (${eligibleSql}) q`)).toEqual([]);
    expect(await w.tick()).toBe(false);
  });
  it("consolidates exact identity/body continuations in the same source-frame region", async () => {
    const recording = await s.record(recordingId);
    await db.transaction((tx) =>
      w.saveExtraction(
        tx,
        { workspace_id: workspace, generation: 1 } as never,
        recording,
        structuredClone(observed),
        recording.frames,
        "overlapping-batch",
        "fixture/vision",
      ),
    );
    expect(
      await db.query("SELECT id FROM dataset_posts WHERE workspace_id=$1", [
        workspace,
      ]),
    ).toHaveLength(1);
    expect(
      await db.query("SELECT id FROM dataset_evidence WHERE post_id=$1", [
        postId,
      ]),
    ).toHaveLength(2);
  });
  it("isolates roles/workspaces and prevents removing the last administrator", async () => {
    await expect(s.list(user, other, "posts")).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      s.patch("user_consumer", postId, {
        expectedRevision: revisionId,
        observed,
        patterns,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      updateMembership(s, user, workspace, user, {
        role: "consumer",
        enabled: true,
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "LAST_ADMIN" });
    await expect(
      db.query(
        "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) VALUES($1,$2,$3,1,'bad','[]','[]')",
        [other, postId, recordingId],
      ),
    ).rejects.toThrow();
  });
  it("approves the current revision and makes it keyword/semantic searchable", async () => {
    await s.review(user, postId, {
      expectedRevision: revisionId,
      action: "approve",
      reason: "Compared body and metrics to evidence.",
    });
    expect(await w.tick()).toBe(true);
    const keyword = await s.search("user_consumer", {
      workspaceId: workspace,
      query: "lesson",
      mode: "keyword",
    });
    expect(keyword.items).toHaveLength(1);
    const hybrid = await s.search("user_consumer", {
      workspaceId: workspace,
      query: "leadership",
      mode: "hybrid",
    });
    expect(hybrid.items).toHaveLength(1);
    expect(
      await s.search(user, {
        workspaceId: workspace,
        query: "lesson",
        filters: { platform: "x" },
      }),
    ).toMatchObject({ items: [] });
  });
  it("retries failed embeddings on restoration without duplicating active or successful work", async () => {
    const patched = await s.patch(user, postId, {
      expectedRevision: revisionId,
      observed,
      patterns,
    });
    revisionId = patched.revisionId;
    const review = {
      expectedRevision: revisionId,
      action: "approve",
      reason: "Checked evidence.",
    };
    await s.review(user, postId, review);
    const embed = s.ai.embed;
    s.ai.embed = async () => {
      throw new DatasetError("AI_NOT_CONFIGURED", 503, "Missing credentials.");
    };
    try {
      expect(await w.tick()).toBe(true);
    } finally {
      s.ai.embed = embed;
    }
    const [failed] = await db.query(
      "SELECT id,status,attempt,error FROM dataset_jobs WHERE subject_id=$1 AND stage='embed'",
      [revisionId],
    );
    expect(failed).toMatchObject({
      status: "failed",
      attempt: 1,
      error: { code: "AI_NOT_CONFIGURED" },
    });
    await s.review(user, postId, { ...review, action: "restore" });
    const [pending] = await db.query(
      "SELECT id,status,attempt,error,lease_token,lease_expires_at FROM dataset_jobs WHERE id=$1",
      [failed.id],
    );
    expect(pending).toEqual({
      id: failed.id,
      status: "pending",
      attempt: 0,
      error: null,
      lease_token: null,
      lease_expires_at: null,
    });
    const activeJob = await w.claim();
    expect(activeJob?.id).toBe(failed.id);
    await s.review(user, postId, review);
    expect(
      await db.query(
        "SELECT status,attempt,lease_token FROM dataset_jobs WHERE id=$1",
        [failed.id],
      ),
    ).toEqual([
      { status: "processing", attempt: 1, lease_token: activeJob?.lease_token },
    ]);
    await w.execute(activeJob as never, new AbortController().signal);
    await s.review(user, postId, review);
    expect(
      await db.query(
        "SELECT id,status,attempt FROM dataset_jobs WHERE subject_id=$1 AND stage='embed'",
        [revisionId],
      ),
    ).toEqual([{ id: failed.id, status: "succeeded", attempt: 1 }]);
    expect(
      (
        await s.search(user, {
          workspaceId: workspace,
          query: "leadership",
          mode: "semantic",
        })
      ).items,
    ).toHaveLength(1);
  });
  it("exports approved records with provenance and revokes stale downloads after edits", async () => {
    const out = await s.createExport(
      user,
      { workspaceId: workspace, format: "jsonl", filters: {} },
      "export-key",
    );
    expect(await w.tick()).toBe(true);
    const downloaded = await s.stream(user, "export", out.id as string, null);
    const content = await new Response(downloaded.body).text();
    const json = JSON.parse(content.trim());
    expect(json.body).toBe(observed.body);
    expect(json.provenance[0].recording_id).toBe(recordingId);
    const patched = await s.patch(user, postId, {
      expectedRevision: revisionId,
      observed: { ...observed, body: "Corrected lesson" },
      patterns,
    });
    revisionId = patched.revisionId;
    expect(
      (await s.search(user, { workspaceId: workspace, query: "lesson" })).items,
    ).toEqual([]);
    await expect(
      s.stream(user, "export", out.id as string, null),
    ).rejects.toMatchObject({ code: "EXPORT_STALE" });
    await expect(
      s.patch(user, postId, {
        expectedRevision: randomUUID(),
        observed,
        patterns,
      }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  });
  it("keeps partial archival approvals out of all dataset retrieval", async () => {
    const patched = await s.patch(user, postId, {
      expectedRevision: revisionId,
      observed: {
        ...observed,
        completeness: "partial",
        incompleteReasons: ["Collapsed text"],
      },
      patterns,
    });
    revisionId = patched.revisionId;
    await expect(
      s.review(user, postId, {
        expectedRevision: revisionId,
        action: "approve",
      }),
    ).rejects.toMatchObject({ code: "PARTIAL_REASON" });
    await s.review(user, postId, {
      expectedRevision: revisionId,
      action: "approve",
      reason: "Archive only: collapsed body.",
    });
    await w.tick();
    expect(
      (await s.search(user, { workspaceId: workspace, query: "" })).items,
    ).toEqual([]);
  });
  it("fences expired workers and does not commit their artifacts or successor jobs", async () => {
    const j = await enqueue(
      db,
      workspace,
      randomUUID(),
      "validate",
      recordingId,
      1,
    );
    const job = await w.claim();
    expect(job?.id).toBe(j.id);
    await db.query(
      "UPDATE dataset_jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
      [job?.id],
    );
    await expect(
      w.publish(job as never, async (tx) => {
        await tx.query(
          "UPDATE dataset_workspaces SET name='stale' WHERE id=$1",
          [workspace],
        );
      }),
    ).rejects.toMatchObject({ code: "LEASE_LOST" });
    const [name] = await db.query(
      "SELECT name FROM dataset_workspaces WHERE id=$1",
      [workspace],
    );
    expect(name.name).toBe("Team");
    await db.query("UPDATE dataset_jobs SET status='cancelled' WHERE id=$1", [
      job?.id,
    ]);
  });
  it("blocks source access and erases content across merged alias chains", async () => {
    for (let i = 0; i < 2; i++) {
      const alias = randomUUID(),
        revision = randomUUID();
      mergedAliases.push(alias);
      await db.query(
        "INSERT INTO dataset_posts(id,workspace_id) VALUES($1,$2)",
        [alias, workspace],
      );
      await db.query(
        "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)",
        [
          revision,
          workspace,
          alias,
          JSON.stringify(observed),
          JSON.stringify(patterns),
          user,
        ],
      );
      await db.query(
        "UPDATE dataset_posts SET current_revision_id=$2 WHERE id=$1",
        [alias, revision],
      );
      await db.query(
        "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) SELECT workspace_id,$1,recording_id,generation,$2,frames,metrics FROM dataset_evidence WHERE post_id=$3 LIMIT 1",
        [alias, `alias-${i}`, postId],
      );
    }
    for (const [alias, target] of [
      [mergedAliases[0], mergedAliases[1]],
      [mergedAliases[1], postId],
    ]) {
      const candidate = randomUUID();
      await db.query(
        "INSERT INTO dataset_duplicates(id,workspace_id,left_id,right_id,reason) VALUES($1,$2,$3,$4,'Same post')",
        [candidate, workspace, alias, target],
      );
      const left = await s.post(alias),
        right = await s.post(target);
      await resolveDuplicate(s, user, candidate, {
        decision: "merge",
        canonicalPostId: target,
        expectedLeftRevision: left.current_revision_id,
        expectedRightRevision: right.current_revision_id,
        reason: "Compared source evidence.",
      });
    }
    expect(
      await db.query(
        "SELECT id FROM dataset_evidence WHERE post_id=ANY($1::uuid[])",
        [mergedAliases],
      ),
    ).toEqual([]);
    expect(
      await db.query(
        "SELECT id FROM dataset_revisions WHERE post_id=ANY($1::uuid[])",
        [mergedAliases],
      ),
    ).toHaveLength(2);
    await s.remove(user, "recordings", recordingId);
    await expect(
      s.stream(user, "evidence", recordingId, null),
    ).rejects.toMatchObject({ status: 404 });
    const cleanup = new DatasetWorker(s, w.media, { cleanupOnly: true });
    expect(await cleanup.tick()).toBe(true);
    for (const alias of mergedAliases) {
      await expect(s.postDetail(user, alias)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    }
    expect(
      await db.query(
        "SELECT id FROM dataset_revisions WHERE post_id=ANY($1::uuid[])",
        [mergedAliases],
      ),
    ).toEqual([]);
    expect(
      await db.query(
        "SELECT id FROM dataset_posts WHERE id=ANY($1::uuid[]) AND deleted_at IS NULL",
        [mergedAliases],
      ),
    ).toEqual([]);
    expect(
      await db.query("SELECT * FROM dataset_revisions WHERE post_id=$1", [
        postId,
      ]),
    ).toEqual([]);
    expect(await db.query("SELECT * FROM dataset_embeddings")).toEqual([]);
    const [r] = await db.query(
      "SELECT filename,frames FROM dataset_recordings WHERE id=$1",
      [recordingId],
    );
    expect(r).toMatchObject({ filename: "[deleted]", frames: [] });
  });
  it("lets legacy jobs run when the analysis classifier is not configured", async () => {
    const legacyJob = await enqueue(
      db,
      workspace,
      randomUUID(),
      "delete",
      null,
      1,
      { kind: "posts" },
    );
    const noAnalysisAi = new DatasetService(
      db,
      s.storage,
      {} as never,
      "test/embedding",
      100,
    );
    const fallbackWorker = new DatasetWorker(noAnalysisAi, w.media);
    for (let attempt = 0; attempt < 20; attempt++) {
      const [job] = await db.query(
        "SELECT status FROM dataset_jobs WHERE id=$1",
        [legacyJob.id],
      );
      if (job.status === "succeeded") break;
      expect(await fallbackWorker.tick()).toBe(true);
    }
    const [job] = await db.query(
      "SELECT status FROM dataset_jobs WHERE id=$1",
      [legacyJob.id],
    );
    expect(job.status).toBe("succeeded");
  });
});
describe("authorized Range parsing", () => {
  it("supports suffix/closed/open ranges and rejects multi/invalid ranges", () => {
    expect(parseRange("bytes=-5", 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange("bytes=2-", 10)).toEqual({ start: 2, end: 9 });
    expect(() => parseRange("bytes=10-20", 10)).toThrow();
    expect(() => parseRange("bytes=0-1,4-5", 10)).toThrow();
    expect(() => parseRange("bytes=-0", 10)).toThrow();
  });
});
