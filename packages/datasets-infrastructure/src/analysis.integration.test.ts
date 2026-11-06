import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import type { Intelligence } from "@repo/datasets";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  analysisEmbeddingText,
  correctPostAnalysis,
  getPostAnalysis,
  librarySearch,
  processAnalysisIndexJob,
  processAnalysisJob,
  queueAnalysis,
} from "./analysis";
import type { Database, Row } from "./db";
import { DatasetService, digest } from "./service";
import type { ObjectStore } from "./storage";

const user = "analysis-curator";
const analysisPayload = (_body: string, quote = "") => ({
  schemaVersion: 1,
  taxonomyVersion: "post-library-v1",
  funnel: {
    stage: "awareness",
    explanation: "Introductory context.",
    evidence: quote ? [{ start: 0, end: Array.from(quote).length, quote }] : [],
  },
  contentTypes: [],
  sections: [],
  requires: [],
});

describe("post library analysis integration (PGlite)", () => {
  let pg: PGlite;
  let db: Database;
  let service: DatasetService;
  let modelCalls = 0;
  let analyzer: (body: string) => Promise<unknown>;
  const store = {} as ObjectStore;

  beforeAll(async () => {
    pg = new PGlite({ extensions: { vector } });
    await pg.waitReady;
    for (const path of [
      "../../../apps/web/drizzle/0002_wakeful_mongu.sql",
      "../../../apps/web/drizzle/0024_post_library_analysis.sql",
    ])
      await pg.exec(await readFile(new URL(path, import.meta.url), "utf8"));
    const adapt = (client: PGlite): Database => ({
      query: async <T extends Row>(sql: string, params: unknown[] = []) => {
        try {
          return (await client.query<T>(sql, params)).rows;
        } catch (error) {
          throw new Error(`${sql}\n${String(error)}`);
        }
      },
      transaction: async <T>(fn: (tx: Database) => Promise<T>) =>
        client.transaction((tx) => fn(adapt(tx as unknown as PGlite))),
    });
    db = adapt(pg);
    const ai = {
      embed: async (text: string) => ({
        vector: text.toLocaleLowerCase().includes("quasar") ? [1, 0] : [0, 1],
        model: "fixture/model",
      }),
      analyzeAnalysis: async (observed: { body?: string | null }) => {
        modelCalls++;
        return (await analyzer(observed.body ?? "")) as never;
      },
    } as unknown as Intelligence;
    service = new DatasetService(db, store, ai, "fixture/model", 100);
    analyzer = async (body) => ({
      value: analysisPayload(body),
      model: "fixture/model",
      promptVersion: "test",
    });
  }, 30000);

  afterAll(async () => {
    await pg?.close();
  });

  async function source(
    body: string,
    opts: {
      workspaceId?: string;
      external?: string;
      secondExternal?: string;
      analysis?: unknown;
      vector?: number[];
    } = {},
  ) {
    const workspaceId = opts.workspaceId ?? randomUUID(),
      postId = randomUUID(),
      revisionId = randomUUID();
    await db.query(
      "INSERT INTO dataset_workspaces(id,name) VALUES($1,'analysis test') ON CONFLICT DO NOTHING",
      [workspaceId],
    );
    await db.query(
      "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'curator') ON CONFLICT DO NOTHING",
      [workspaceId, user],
    );
    await db.query(
      "INSERT INTO dataset_posts(id,workspace_id,current_revision_id) VALUES($1,$2,$3)",
      [postId, workspaceId, revisionId],
    );
    await db.query(
      "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,'approved',$6)",
      [
        revisionId,
        workspaceId,
        postId,
        JSON.stringify({ body, completeness: "complete", platform: "x" }),
        JSON.stringify({
          topic: "testing",
          audience: "developers",
          hook: null,
          format: "line",
        }),
        user,
      ],
    );
    const record = async (permission: string, suffix: string) => {
      const recordingId = randomUUID();
      await db.query(
        "INSERT INTO dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,declaration,upload_state,permissions) VALUES($1,$2,$3,'test.mp4','video/mp4',1,$4,'Declared permission for fixture','ready',$5::jsonb)",
        [
          recordingId,
          workspaceId,
          user,
          `fixture/${recordingId}`,
          JSON.stringify({
            internalReview: "allowed",
            downstreamUse: "allowed",
            externalModel: permission,
          }),
        ],
      );
      await db.query(
        "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) VALUES($1,$2,$3,1,$4,'[]'::jsonb,'[]'::jsonb)",
        [workspaceId, postId, recordingId, suffix],
      );
    };
    await record(opts.external ?? "allowed", "source-a");
    if (opts.secondExternal) await record(opts.secondExternal, "source-b");
    if (opts.analysis)
      await db.query(
        "INSERT INTO dataset_post_analyses(workspace_id,post_id,revision_id,version,payload,origin,actor_id) VALUES($1,$2,$3,1,$4::jsonb,'human',$5)",
        [workspaceId, postId, revisionId, JSON.stringify(opts.analysis), user],
      );
    if (opts.vector)
      await db.query(
        "INSERT INTO dataset_embeddings(workspace_id,revision_id,model,content_hash,vector) VALUES($1,$2,'fixture/model','hash',$3)",
        [workspaceId, revisionId, JSON.stringify(opts.vector)],
      );
    await db.query(
      "INSERT INTO dataset_analysis_allowance(workspace_id,used,limit_calls) VALUES($1,5,10) ON CONFLICT DO NOTHING",
      [workspaceId],
    );
    return { workspaceId, postId, revisionId };
  }

  async function pending(job: {
    workspaceId: string;
    postId: string;
    revisionId: string;
  }) {
    const [row] = await db.query(
      "INSERT INTO dataset_analysis_jobs(workspace_id,post_id,revision_id,requester_id) VALUES($1,$2,$3,$4) RETURNING id",
      [job.workspaceId, job.postId, job.revisionId, user],
    );
    return String(row.id);
  }

  it("hides rejected source analysis and verifies the latest revision under the workspace lock", async () => {
    const s = await source("eligible body", {
      analysis: analysisPayload("eligible body"),
    });
    expect(
      (await getPostAnalysis(service, user, s.postId)).analysis,
    ).not.toBeNull();
    await db.query(
      "UPDATE dataset_revisions SET state='rejected' WHERE id=$1",
      [s.revisionId],
    );
    expect(
      (await getPostAnalysis(service, user, s.postId)).analysis,
    ).toBeNull();
    const next = randomUUID();
    await db.query(
      "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by) VALUES($1,$2,$3,$4::jsonb,'{}'::jsonb,'approved',$5)",
      [
        next,
        s.workspaceId,
        s.postId,
        JSON.stringify({ body: "new body", completeness: "complete" }),
        user,
      ],
    );
    const racingDb: Database = {
      query: async <T extends Row>(sql: string, params: unknown[] = []) => {
        const rows = await db.query<T>(sql, params);
        if (sql.includes("SELECT workspace_id FROM dataset_posts WHERE id=$1"))
          await db.query(
            "UPDATE dataset_posts SET current_revision_id=$1 WHERE id=$2",
            [next, s.postId],
          );
        return rows;
      },
      transaction: db.transaction.bind(db),
    };
    const racingService = new DatasetService(
      racingDb,
      store,
      service.ai,
      "fixture/model",
      100,
    );
    expect(
      (await getPostAnalysis(racingService, user, s.postId)).analysis,
    ).toBeNull();
  });

  it("writes a human correction against the locked current revision", async () => {
    const s = await source("Exact phrase here");
    const corrected = {
      ...analysisPayload("Exact phrase here", "Exact phrase"),
      sections: [
        {
          id: "hook",
          role: "hook",
          start: 0,
          end: 12,
          quote: "Exact phrase",
          purpose: "Open with the point.",
          format: "line",
        },
      ],
    };
    const result = await correctPostAnalysis(service, user, s.postId, {
      expectedVersion: 0,
      expectedRevision: s.revisionId,
      payload: corrected,
    });
    expect(result.analysis).toMatchObject({
      revisionId: s.revisionId,
      version: 1,
      origin: "human",
      actorId: user,
    });
  });

  it("rejects a post when any evidence source denies external model use", async () => {
    const s = await source("two sources", { secondExternal: "denied" });
    const queued = await queueAnalysis(service, user, {
      workspaceId: s.workspaceId,
      postIds: [s.postId],
    });
    expect(queued.queued).toBe(0);
    expect(await processAnalysisJob(service)).toBe(false);
  });

  it("does not publish a response after its lease expires during provider work", async () => {
    const s = await source("lease guarded body");
    const jobId = await pending(s);
    analyzer = async (body) => {
      await db.query(
        "UPDATE dataset_analysis_jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
        [jobId],
      );
      return {
        value: analysisPayload(body),
        model: "fixture/model",
        promptVersion: "test",
      };
    };
    const before = modelCalls;
    await processAnalysisJob(service);
    expect(modelCalls).toBe(before + 1);
    expect(
      (
        await db.query("SELECT status FROM dataset_analysis_jobs WHERE id=$1", [
          jobId,
        ])
      )[0].status,
    ).toBe("uncertain");
    expect(
      (
        await db.query(
          "SELECT id FROM dataset_post_analyses WHERE workspace_id=$1",
          [s.workspaceId],
        )
      ).length,
    ).toBe(0);
    analyzer = async (body) => ({
      value: analysisPayload(body),
      model: "fixture/model",
      promptVersion: "test",
    });
    await processAnalysisJob(service);
    expect(modelCalls).toBe(before + 1);
  });

  it("does not publish after the requesting curator loses membership", async () => {
    const s = await source("revoked requester body");
    const jobId = await pending(s);
    analyzer = async (body) => {
      await db.query(
        "UPDATE dataset_memberships SET enabled=false WHERE workspace_id=$1 AND user_id=$2",
        [s.workspaceId, user],
      );
      return {
        value: analysisPayload(body),
        model: "fixture/model",
        promptVersion: "test",
      };
    };
    await processAnalysisJob(service);
    expect(
      (
        await db.query("SELECT status FROM dataset_analysis_jobs WHERE id=$1", [
          jobId,
        ])
      )[0].status,
    ).toBe("uncertain");
    expect(
      (
        await db.query(
          "SELECT id FROM dataset_post_analyses WHERE workspace_id=$1",
          [s.workspaceId],
        )
      ).length,
    ).toBe(0);
    analyzer = async (body) => ({
      value: analysisPayload(body),
      model: "fixture/model",
      promptVersion: "test",
    });
  });

  it("uses wall-clock expiry when publication is delayed inside its transaction", async () => {
    const s = await source("wall-clock guarded source");
    const jobId = await pending(s);
    let delayed = false;
    const wrap = (tx: Database): Database => ({
      transaction: (fn) => tx.transaction((inner) => fn(wrap(inner))),
      query: async <T extends Row>(
        statement: string,
        params?: unknown[],
      ): Promise<T[]> => {
        if (
          !delayed &&
          statement.startsWith(
            "SELECT id FROM dataset_analysis_jobs WHERE id=$1 AND lease_token=",
          )
        ) {
          delayed = true;
          await tx.query(
            "UPDATE dataset_analysis_jobs SET lease_expires_at=clock_timestamp()+interval '10 milliseconds' WHERE id=$1",
            [jobId],
          );
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        return tx.query<T>(statement, params);
      },
    });
    const guarded = new DatasetService(
      wrap(db),
      store,
      service.ai,
      service.embeddingModel,
      service.callLimit,
    );
    await processAnalysisJob(guarded);
    expect(delayed).toBe(true);
    expect(
      await db.query("SELECT id FROM dataset_post_analyses WHERE post_id=$1", [
        s.postId,
      ]),
    ).toEqual([]);
    expect(
      (
        await db.query("SELECT status FROM dataset_analysis_jobs WHERE id=$1", [
          jobId,
        ])
      )[0].status,
    ).toBe("uncertain");
  });

  it("uses full text plus vector reciprocal-rank fusion and supports unclassified filters", async () => {
    const lexical = await source("a detailed developer note", {
      analysis: {
        ...analysisPayload("a detailed developer note"),
        funnel: {
          stage: "awareness",
          explanation: "The rare signal appears here.",
          evidence: [],
        },
      },
      vector: [0.8, 0.2],
    });
    const semantic = await source("a different post", {
      workspaceId: lexical.workspaceId,
      analysis: analysisPayload("a different post"),
      vector: [1, 0],
    });
    const fts = await librarySearch(service, user, {
      workspaceId: lexical.workspaceId,
      query: "signal",
      mode: "hybrid",
      pageSize: 10,
    });
    expect(fts.items[0].id).toBe(lexical.postId);
    expect(fts.items.map((x) => x.id)).toContain(semantic.postId);
    const unclassified = await source("never classified");
    const results = await librarySearch(service, user, {
      workspaceId: unclassified.workspaceId,
      contentTypes: "unclassified",
    });
    expect(results.items.map((x) => x.id)).toEqual([unclassified.postId]);
  });

  it("filters every retained creative annotation in lexical and semantic search", async () => {
    const entry = await source("a classified creative post", {
      analysis: analysisPayload("a classified creative post"),
      vector: [1, 0],
    });
    const patterns = {
      tone: "direct",
      narrative: "lesson",
      emotion: "curiosity",
      cta: "try",
      persuasion: "contrast",
    };
    await service.db.query(
      "UPDATE dataset_revisions SET patterns=patterns || $2::jsonb WHERE id=$1",
      [entry.revisionId, JSON.stringify(patterns)],
    );
    for (const mode of ["keyword", "semantic"] as const) {
      const matches = await librarySearch(service, user, {
        workspaceId: entry.workspaceId,
        ...patterns,
        mode,
        query: mode === "semantic" ? "creative" : "",
      });
      expect(matches.items.map((item) => item.id)).toEqual([entry.postId]);
      const empty = await librarySearch(service, user, {
        workspaceId: entry.workspaceId,
        ...patterns,
        tone: "other",
        mode,
        query: mode === "semantic" ? "creative" : "",
      });
      expect(empty.total).toBe(0);
    }
  });

  it("dispatches semantic search through the authorized workspace provider", async () => {
    const item = await source("scoped quasar post", { vector: [1, 0] });
    const scopedCalls: string[] = [];
    const scoped = {
      ...service.ai,
      embed: async () => {
        throw Error("unscoped request");
      },
      forWorkspace: (workspace: string) => {
        scopedCalls.push(workspace);
        return service.ai;
      },
    };
    const selected = new DatasetService(
      db,
      store,
      scoped,
      "fixture/model",
      100,
    );
    await librarySearch(selected, user, {
      workspaceId: item.workspaceId,
      query: "quasar",
      mode: "semantic",
    });
    expect(scopedCalls).toEqual([item.workspaceId]);
  });

  it("treats an empty semantic query as a browse and does not call the provider", async () => {
    const s = await source("browsable without query");
    const noCallAi = {
      ...service.ai,
      embed: async () => {
        throw new Error("unexpected embedding call");
      },
    } as unknown as Intelligence;
    const noCallService = new DatasetService(
      db,
      store,
      noCallAi,
      "fixture/model",
      100,
    );
    const result = await librarySearch(noCallService, user, {
      workspaceId: s.workspaceId,
      query: "",
      mode: "semantic",
    });
    expect(result.items.map((item) => item.id)).toEqual([s.postId]);
  });

  it("searches current analysis vectors and invalidates an older vector after correction", async () => {
    const previous = {
      ...analysisPayload("plain source"),
      funnel: {
        stage: "awareness",
        explanation: "quasar context from old analysis",
        evidence: [],
      },
    };
    const a = await source("plain source", {
      analysis: previous,
      vector: [0, 1],
    });
    const [old] = await db.query(
      "SELECT id FROM dataset_post_analyses WHERE post_id=$1",
      [a.postId],
    );
    const [post] = await db.query(
      "SELECT observed,patterns FROM dataset_revisions WHERE id=$1",
      [a.revisionId],
    );
    await db.query(
      "INSERT INTO dataset_analysis_embeddings(workspace_id,analysis_id,model,content_hash,vector) VALUES($1,$2,'fixture/model',$3,'[1,0]')",
      [
        a.workspaceId,
        old.id,
        digest(
          analysisEmbeddingText(
            (post.observed as { body: string }).body,
            post.patterns,
            previous,
          ),
        ),
      ],
    );
    const b = await source("ordinary second post", {
      workspaceId: a.workspaceId,
      vector: [0.9, 0.1],
    });
    const corrected = {
      ...analysisPayload("plain source"),
      funnel: {
        stage: "awareness",
        explanation: "quasar insight confirmed by the new correction",
        evidence: [],
      },
    };
    const previousLimit = process.env.DATASET_ANALYSIS_CALL_LIMIT;
    process.env.DATASET_ANALYSIS_CALL_LIMIT = "20";
    try {
      await correctPostAnalysis(service, user, a.postId, {
        expectedVersion: 1,
        expectedRevision: a.revisionId,
        payload: corrected,
      });
      const before = await librarySearch(service, user, {
        workspaceId: a.workspaceId,
        query: "quasar",
        mode: "semantic",
        pageSize: 10,
      });
      expect(before.items[0].id).toBe(b.postId);
      for (let attempt = 0; attempt < 20; attempt++) {
        const [job] = await db.query(
          "SELECT status FROM dataset_analysis_index_jobs WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 1",
          [a.workspaceId],
        );
        if (job?.status === "succeeded") break;
        await processAnalysisIndexJob(service);
      }
      const after = await librarySearch(service, user, {
        workspaceId: a.workspaceId,
        query: "quasar",
        mode: "semantic",
        pageSize: 10,
      });
      expect(after.items[0].id).toBe(a.postId);
      expect(after.semanticCoverage.analysisIndexed).toBeGreaterThan(0);
    } finally {
      if (previousLimit === undefined)
        delete process.env.DATASET_ANALYSIS_CALL_LIMIT;
      else process.env.DATASET_ANALYSIS_CALL_LIMIT = previousLimit;
    }
  });

  it("does not dispatch when the dedicated atomic allowance is exhausted", async () => {
    const s = await source("allowance body");
    const jobId = await pending(s);
    await db.query(
      "UPDATE dataset_analysis_allowance SET used=limit_calls WHERE workspace_id=$1",
      [s.workspaceId],
    );
    const before = modelCalls;
    await processAnalysisJob(service);
    expect(modelCalls).toBe(before);
    expect(
      (
        await db.query(
          "SELECT status,error->>'code' AS code FROM dataset_analysis_jobs WHERE id=$1",
          [jobId],
        )
      )[0],
    ).toMatchObject({ status: "failed", code: "ANALYSIS_ALLOWANCE_EXHAUSTED" });
  });

  it("erases analysis, vectors and queued work when their source revision is erased", async () => {
    const s = await source("delete this source", {
      analysis: analysisPayload("delete this source"),
    });
    await pending(s);
    const [analysis] = await db.query(
      "SELECT id FROM dataset_post_analyses WHERE post_id=$1",
      [s.postId],
    );
    await db.query(
      "INSERT INTO dataset_analysis_index_jobs(workspace_id,analysis_id,model,content_hash,requester_id) VALUES($1,$2,'fixture/model','hash',$3)",
      [s.workspaceId, analysis.id, user],
    );
    await db.query(
      "INSERT INTO dataset_analysis_embeddings(workspace_id,analysis_id,model,content_hash,vector) VALUES($1,$2,'fixture/model','hash','[1,0]')",
      [s.workspaceId, analysis.id],
    );
    await db.transaction(async (tx) => {
      await tx.query(
        "UPDATE dataset_posts SET current_revision_id=NULL,deleted_at=now() WHERE id=$1",
        [s.postId],
      );
      await tx.query("DELETE FROM dataset_revisions WHERE post_id=$1", [
        s.postId,
      ]);
    });
    for (const table of [
      "dataset_post_analyses",
      "dataset_analysis_jobs",
      "dataset_analysis_embeddings",
      "dataset_analysis_index_jobs",
    ])
      expect(
        await db.query(`SELECT 1 FROM ${table} WHERE workspace_id=$1`, [
          s.workspaceId,
        ]),
      ).toEqual([]);
  });

  it("resumes only known unsubmitted index failures when the allowance is raised", async () => {
    const prior = process.env.DATASET_ANALYSIS_CALL_LIMIT;
    const s = await source("retry index without classifying again", {
      analysis: analysisPayload("retry index without classifying again"),
    });
    const beforeModels = modelCalls;
    try {
      process.env.DATASET_ANALYSIS_CALL_LIMIT = "0";
      await queueAnalysis(service, user, {
        workspaceId: s.workspaceId,
        postIds: [s.postId],
      });
      for (let i = 0; i < 20; i++) {
        const [job] = await db.query(
          "SELECT status FROM dataset_analysis_index_jobs WHERE workspace_id=$1",
          [s.workspaceId],
        );
        if (job?.status === "failed") break;
        await processAnalysisIndexJob(service);
      }
      const [failed] = await db.query(
        "SELECT id,status FROM dataset_analysis_index_jobs WHERE workspace_id=$1",
        [s.workspaceId],
      );
      expect(failed.status).toBe("failed");
      process.env.DATASET_ANALYSIS_CALL_LIMIT = "10";
      await queueAnalysis(service, user, {
        workspaceId: s.workspaceId,
        postIds: [s.postId],
      });
      for (let i = 0; i < 20; i++) {
        const [job] = await db.query(
          "SELECT status FROM dataset_analysis_index_jobs WHERE id=$1",
          [failed.id],
        );
        if (job.status === "succeeded") break;
        await processAnalysisIndexJob(service);
      }
      expect(
        await db.query(
          "SELECT id,status FROM dataset_analysis_index_jobs WHERE workspace_id=$1",
          [s.workspaceId],
        ),
      ).toEqual([{ id: failed.id, status: "succeeded" }]);
      expect(modelCalls).toBe(beforeModels);
      expect(
        (
          await db.query(
            "SELECT count(*) AS count FROM dataset_post_analyses WHERE post_id=$1",
            [s.postId],
          )
        )[0].count,
      ).toBe(1);
    } finally {
      if (prior === undefined) delete process.env.DATASET_ANALYSIS_CALL_LIMIT;
      else process.env.DATASET_ANALYSIS_CALL_LIMIT = prior;
    }
  });
});
