import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import type { AnswerSource, Intelligence } from "@repo/datasets";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Database, Row } from "./db";
import { DatasetService } from "./service";
import { localStore } from "./storage";

describe("permission-scoped Relay answers (embedded PostgreSQL)", () => {
  let pg: PGlite;
  let db: Database;
  let s: DatasetService;
  const workspace = randomUUID(),
    foreign = randomUUID();
  const ids: Record<string, string> = {};
  const records: Record<string, string> = {};
  const answer = vi.fn<Intelligence["answer"] & object>();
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
    await pg.exec(
      await readFile(
        new URL(
          "../../../apps/web/drizzle/0018_relay_pricing_validation.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    type Conn = {
      query: (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>;
    };
    await pg.exec(
      await readFile(
        new URL(
          "../../../apps/web/drizzle/0017_relay_spending.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const adapt = (c: Conn): Database => ({
      query: async <T extends Row>(sql: string, params: unknown[] = []) =>
        (await c.query(sql, params)).rows as T[],
      transaction: (fn) => pg.transaction((tx) => fn(adapt(tx))),
    });
    db = adapt(pg);
    await db.query(
      "INSERT INTO dataset_workspaces(id,name) VALUES ($1,'Team'),($2,'Foreign')",
      [workspace, foreign],
    );
    await db.query(
      "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES ($1,'consumer','consumer')",
      [workspace],
    );
    for (const [name, permission, state, completeness, scope] of [
      ["good", "allowed", "approved", "complete", workspace],
      ["private", "denied", "approved", "complete", workspace],
      ["unknown", "unknown", "approved", "complete", workspace],
      ["pending", "allowed", "needs_review", "complete", workspace],
      ["partial", "allowed", "approved", "partial", workspace],
      ["foreign", "allowed", "approved", "complete", foreign],
    ]) {
      const post = randomUUID(),
        revision = randomUUID(),
        recording = randomUUID();
      ids[name] = post;
      records[name] = recording;
      await db.query(
        "INSERT INTO dataset_posts(id,workspace_id) VALUES ($1,$2)",
        [post, scope],
      );
      await db.query(
        "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by) VALUES ($1,$2,$3,$4::jsonb,'{}'::jsonb,$5,'reviewer')",
        [
          revision,
          scope,
          post,
          JSON.stringify({
            platform: "x",
            body: `A writing lesson ${name}`,
            author: name,
            completeness,
          }),
          state,
        ],
      );
      await db.query(
        "UPDATE dataset_posts SET current_revision_id=$1 WHERE id=$2",
        [revision, post],
      );
      await db.query(
        "INSERT INTO dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,declaration,upload_state,permissions) VALUES ($1,$2,'uploader','feed.mp4','video/mp4',1,'fixture-key','permission declaration','ready',$3::jsonb)",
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
      await db.query(
        "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) VALUES ($1,$2,$3,1,$4,'[]'::jsonb,'[]'::jsonb)",
        [scope, post, recording, name],
      );
      await db.query(
        "INSERT INTO dataset_embeddings(workspace_id,revision_id,model,content_hash,vector) VALUES ($1,$2,'fixture/embed','hash','[1,0,0]')",
        [scope, revision],
      );
    }
    s = new DatasetService(
      db,
      localStore("/tmp/relay-unused"),
      {
        extract: async () => {
          throw new Error("unused");
        },
        classify: async () => {
          throw new Error("unused");
        },
        embed: vi.fn(async () => ({
          vector: [1, 0, 0],
          model: "fixture/embed",
        })),
        answer,
      },
      "fixture/embed",
      50,
    );
  }, 30000);
  afterAll(async () => {
    await pg?.close();
  });
  const request = () => ({
    workspaceId: workspace,
    question: "writing lesson",
  });
  const draft = (sources: AnswerSource[]) => ({
    value: {
      status: "answered" as const,
      statements: [
        { text: "A writing lesson.", sourceIds: [sources[0].sourceId] },
      ],
    },
    model: "fixture/answer",
    promptVersion: "relay-v1",
    usage: { inputTokens: 20, outputTokens: 10 },
  });
  it("returns only exact eligible source revisions and meters one keyword answer", async () => {
    answer.mockImplementation(async (_question, sources) => draft(sources));
    const result = await s.answer("consumer", request());
    expect(result.sources.map((x) => x.postId)).toEqual([ids.good]);
    expect(result.statements[0].sourceIds).toEqual([
      result.sources[0].sourceId,
    ]);
    expect(answer.mock.calls[0][1].map((x) => x.postId)).toEqual([ids.good]);
    expect(
      await db.query("SELECT calls FROM dataset_budget WHERE workspace_id=$1", [
        workspace,
      ]),
    ).toEqual([{ calls: 1 }]);
  });
  it("reads the authorized effective allowance without spending or exposing it to outsiders", async () => {
    const before = await s.usage("consumer", workspace);
    expect(before.used).toBe(1);
    expect(before.remaining).toBe(before.limit - 1);
    await expect(s.usage("outsider", workspace)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const originalLimit = s.callLimit;
    try {
      s.callLimit = 0;
      expect(await s.usage("consumer", workspace)).toEqual({
        used: 1,
        limit: 0,
        remaining: 0,
        dollars: before.dollars,
      });
    } finally {
      s.callLimit = originalLimit;
    }
    expect(await s.usage("consumer", workspace)).toEqual(before);
  });
  it("does not spend for blank, unauthorized, empty or wrong-platform questions", async () => {
    answer.mockClear();
    await expect(
      s.answer("consumer", { ...request(), question: " " }),
    ).rejects.toThrow();
    await expect(s.answer("outsider", request())).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      s.answer("consumer", { ...request(), workspaceId: foreign }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      await s.answer("consumer", { ...request(), question: "unmatchedterm" }),
    ).toMatchObject({ status: "insufficient_evidence", sources: [] });
    expect(
      await s.answer("consumer", { ...request(), platform: "linkedin" }),
    ).toMatchObject({ status: "insufficient_evidence" });
    expect(answer).not.toHaveBeenCalled();
  });
  it("rejects model-invented citations and empty answered claims", async () => {
    answer.mockResolvedValue({
      model: "fixture/answer",
      promptVersion: "v1",
      usage: { inputTokens: 0, outputTokens: 0 },
      value: { status: "answered", statements: [] },
    });
    await expect(s.answer("consumer", request())).rejects.toMatchObject({
      code: "INVALID_ANSWER",
    });
    answer.mockImplementation(async (_q, sources) => ({
      ...draft(sources),
      value: {
        status: "answered",
        statements: [{ text: "invented", sourceIds: [ids.foreign] }],
      },
    }));
    await expect(s.answer("consumer", request())).rejects.toMatchObject({
      code: "INVALID_ANSWER",
    });
  });
  it("suppresses an answer when source permission changes during generation", async () => {
    answer.mockImplementation(async (_q, sources) => {
      await db.query(
        "UPDATE dataset_recordings SET permissions=jsonb_set(permissions,'{externalModel}','\"denied\"'),permission_version=permission_version+1 WHERE id=$1",
        [records.good],
      );
      return draft(sources);
    });
    await expect(s.answer("consumer", request())).rejects.toMatchObject({
      code: "ANSWER_STALE",
    });
    await db.query(
      "UPDATE dataset_recordings SET permissions=jsonb_set(permissions,'{externalModel}','\"allowed\"') WHERE id=$1",
      [records.good],
    );
  });
  it("rechecks membership after generation", async () => {
    answer.mockImplementation(async (_q, sources) => {
      await db.query(
        "UPDATE dataset_memberships SET enabled=false WHERE workspace_id=$1",
        [workspace],
      );
      return draft(sources);
    });
    await expect(s.answer("consumer", request())).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await db.query(
      "UPDATE dataset_memberships SET enabled=true WHERE workspace_id=$1",
      [workspace],
    );
  });
  it("uses one embedding plus one answer for hybrid and refuses exhausted allowance before calls", async () => {
    answer.mockImplementation(async (_q, sources) => draft(sources));
    const before = Number(
      (
        await db.query(
          "SELECT calls FROM dataset_budget WHERE workspace_id=$1",
          [workspace],
        )
      )[0].calls,
    );
    await s.answer("consumer", {
      ...request(),
      question: "unmatchedterm",
      mode: "hybrid",
    });
    expect(
      Number(
        (
          await db.query(
            "SELECT calls FROM dataset_budget WHERE workspace_id=$1",
            [workspace],
          )
        )[0].calls,
      ),
    ).toBe(before + 2);
    await db.query(
      "UPDATE dataset_budget SET calls=call_limit WHERE workspace_id=$1",
      [workspace],
    );
    answer.mockClear();
    await expect(s.answer("consumer", request())).rejects.toMatchObject({
      code: "AI_BUDGET_EXHAUSTED",
    });
    expect(answer).not.toHaveBeenCalled();
    await db.query("UPDATE dataset_budget SET calls=0 WHERE workspace_id=$1", [
      workspace,
    ]);
  });
  it("propagates cancellation and never retries a failed provider", async () => {
    answer.mockImplementation(async () => {
      throw new Error("provider failed");
    });
    answer.mockClear();
    await expect(s.answer("consumer", request())).rejects.toThrow(
      "provider failed",
    );
    expect(answer).toHaveBeenCalledTimes(1);
    answer.mockClear();
    await expect(
      s.answer("consumer", request(), AbortSignal.abort()),
    ).rejects.toThrow();
    expect(answer).not.toHaveBeenCalled();
  });
  it("suppresses dataset epoch changes and suspended sources during generation", async () => {
    answer.mockImplementation(async (_q, sources) => {
      await db.query(
        "UPDATE dataset_workspaces SET epoch=epoch+1 WHERE id=$1",
        [workspace],
      );
      return draft(sources);
    });
    await expect(s.answer("consumer", request())).rejects.toMatchObject({
      code: "ANSWER_STALE",
    });
    answer.mockImplementation(async (_q, sources) => {
      await db.query("UPDATE dataset_posts SET suspended=true WHERE id=$1", [
        ids.good,
      ]);
      return draft(sources);
    });
    await expect(s.answer("consumer", request())).rejects.toMatchObject({
      code: "ANSWER_STALE",
    });
    await db.query("UPDATE dataset_posts SET suspended=false WHERE id=$1", [
      ids.good,
    ]);
  });
  it("revalidates before synthesis when an embedding call changes source permissions", async () => {
    const embed = s.ai.embed;
    s.ai.embed = async () => {
      await db.query(
        "UPDATE dataset_recordings SET permissions=jsonb_set(permissions,'{externalModel}','\"denied\"') WHERE id=$1",
        [records.good],
      );
      return { vector: [1, 0, 0], model: "fixture/embed" };
    };
    answer.mockClear();
    expect(
      await s.answer("consumer", { ...request(), mode: "hybrid" }),
    ).toMatchObject({ status: "insufficient_evidence" });
    expect(answer).not.toHaveBeenCalled();
    s.ai.embed = embed;
    await db.query(
      "UPDATE dataset_recordings SET permissions=jsonb_set(permissions,'{externalModel}','\"allowed\"') WHERE id=$1",
      [records.good],
    );
  });
  it("charges only the embedding attempt when it fails or no usable index matches", async () => {
    const embed = s.ai.embed;
    const count = async () =>
      Number(
        (
          await db.query(
            "SELECT calls FROM dataset_budget WHERE workspace_id=$1",
            [workspace],
          )
        )[0].calls,
      );
    const before = await count();
    s.ai.embed = async () => {
      throw new Error("embedding failed");
    };
    answer.mockClear();
    await expect(
      s.answer("consumer", { ...request(), mode: "hybrid" }),
    ).rejects.toThrow("embedding failed");
    expect(await count()).toBe(before + 1);
    s.ai.embed = embed;
    await db.query(
      "UPDATE dataset_embeddings SET model='other/model' WHERE workspace_id=$1",
      [workspace],
    );
    expect(
      await s.answer("consumer", {
        ...request(),
        question: "unmatchedterm",
        mode: "hybrid",
      }),
    ).toMatchObject({ status: "insufficient_evidence" });
    expect(await count()).toBe(before + 2);
    expect(answer).not.toHaveBeenCalled();
    await db.query(
      "UPDATE dataset_embeddings SET model='fixture/embed' WHERE workspace_id=$1",
      [workspace],
    );
  });
  it("rejects a replaced source revision even without an epoch bump", async () => {
    const [original] = await db.query(
      "SELECT current_revision_id FROM dataset_posts WHERE id=$1",
      [ids.good],
    );
    const next = randomUUID();
    answer.mockImplementation(async (_q, sources) => {
      await db.query(
        "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by) SELECT $1,workspace_id,post_id,observed,patterns,state,created_by FROM dataset_revisions WHERE id=$2",
        [next, original.current_revision_id],
      );
      await db.query(
        "UPDATE dataset_posts SET current_revision_id=$1 WHERE id=$2",
        [next, ids.good],
      );
      return draft(sources);
    });
    await expect(s.answer("consumer", request())).rejects.toMatchObject({
      code: "ANSWER_STALE",
    });
    await db.query(
      "UPDATE dataset_posts SET current_revision_id=$1 WHERE id=$2",
      [original.current_revision_id, ids.good],
    );
  });
  it("does not overspend the last allowance across competing requests", async () => {
    await db.query(
      "UPDATE dataset_budget SET calls=call_limit-1 WHERE workspace_id=$1",
      [workspace],
    );
    answer.mockImplementation(async (_q, sources) => draft(sources));
    const results = await Promise.allSettled([
      s.answer("consumer", request()),
      s.answer("consumer", request()),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason.code).toBe(
      "AI_BUDGET_EXHAUSTED",
    );
    expect(
      await db.query(
        "SELECT calls=call_limit AS capped FROM dataset_budget WHERE workspace_id=$1",
        [workspace],
      ),
    ).toEqual([{ capped: true }]);
  });
});
