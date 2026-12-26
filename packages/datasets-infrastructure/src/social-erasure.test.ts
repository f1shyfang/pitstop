import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import type { Database, Row } from "./db";
import type { DatasetService } from "./service";
import { DatasetWorker, type Job } from "./worker";

it("queues only matching historical contexts and unreviewed candidates before erasing a recording and aliases", async () => {
  const pg = new PGlite();
  try {
    type Connection = {
      query(sql: string, args?: unknown[]): Promise<{ rows: Row[] }>;
    };
    const wrap = (c: Connection): Database => ({
      query: async <T extends Row>(sql: string, args?: unknown[]) =>
        (await c.query(sql, args)).rows as T[],
      transaction: (run) => pg.transaction((tx) => run(wrap(tx))),
    });
    const db = wrap(pg);
    const dataset = randomUUID(),
      foreign = randomUUID(),
      workspace = randomUUID(),
      recording = randomUUID(),
      post = randomUUID(),
      alias = randomUUID();
    const job: Job = {
      id: randomUUID(),
      lease_token: randomUUID(),
      workspace_id: dataset,
      recording_id: null,
      stage: "delete",
      generation: 1,
      attempt: 1,
      subject_id: recording,
      payload: { kind: "recordings" },
    };
    await pg.exec(`
      create table identity_workspaces(id uuid primary key);
      create table dataset_workspaces(id uuid primary key,enabled boolean,epoch integer);
      create table dataset_recordings(id uuid primary key,workspace_id uuid,deleted_at timestamptz,filename text,declaration text,metadata jsonb,frames jsonb,sha256 text);
      create table dataset_jobs(id uuid,workspace_id uuid,stage text,subject_id uuid,payload jsonb,recording_id uuid,status text,lease_token uuid,lease_expires_at timestamptz,result jsonb,error jsonb);
      create table dataset_posts(id uuid primary key,workspace_id uuid,canonical_id uuid,current_revision_id uuid,deleted_at timestamptz);
      create table dataset_evidence(recording_id uuid,post_id uuid,workspace_id uuid);
      create table dataset_revisions(id uuid,post_id uuid);
      create table dataset_embeddings(revision_id uuid);
      create table dataset_duplicates(left_id uuid,right_id uuid);
      create table dataset_decisions(reason text,subject_id uuid);
      create table dataset_exports(workspace_id uuid,object_key text,items jsonb,status text);
      create table dataset_idempotency(workspace_id uuid);
      create table creative_social_operation_bindings(workspace_id uuid,actor_id uuid,operation_id text,context_id text,dataset_workspace_id uuid,mode text,purpose text);
      create table creative_social_contexts(workspace_id uuid,context_id text,parent_id text,mode text,evidence jsonb);
      create table creative_social_text_operations(workspace_id uuid, actor_id uuid,operation_id text,result jsonb);
      create table creative_social_cleanup(workspace_id uuid,resource_type text,resource_id text,purge_at timestamptz, primary key(workspace_id,resource_type,resource_id));
    `);
    await db.query("insert into dataset_workspaces values($1,false,1)", [
      dataset,
    ]);
    await db.query(
      "insert into dataset_recordings(id,workspace_id,deleted_at) values($1,$2,now())",
      [recording, dataset],
    );
    await db.query(
      "insert into dataset_jobs(id,workspace_id,subject_id,stage,payload,status,lease_token,lease_expires_at) values ($1,$2,$3,'delete',$4::jsonb,'processing',$5,now()+interval '1 hour')",
      [
        job.id,
        dataset,
        recording,
        JSON.stringify(job.payload),
        job.lease_token,
      ],
    );
    await db.query(
      "insert into dataset_posts(id,workspace_id,canonical_id) values($1,$2,null),($3,$2,$1)",
      [post, dataset, alias],
    );
    await db.query("insert into dataset_evidence values($1,$2,$3)", [
      recording,
      post,
      dataset,
    ]);
    for (const [tenant, source] of [
      [workspace, dataset],
      [foreign, randomUUID()],
    ]) {
      const actor = randomUUID();
      await db.query(
        "insert into creative_social_operation_bindings values($1,$2,'prep','prep',$3,'rag','prepare')",
        [tenant, actor, source],
      );
      await db.query(
        "insert into creative_social_text_operations values($1,$2,'prep',$3::jsonb)",
        [
          tenant,
          actor,
          JSON.stringify({
            candidates: [{ ref: { id: post }, body: "private example" }],
          }),
        ],
      );
      await db.query(
        "insert into creative_social_contexts values($1,'prep',null,'rag','{}'),($1,'preview','prep','rag',$2::jsonb),($1,'confirmed','preview','rag',$2::jsonb),($1,'unrelated','preview','rag','{}')",
        [
          tenant,
          JSON.stringify({
            examples: [{ ref: { id: alias }, body: "private example" }],
          }),
        ],
      );
    }
    const worker = new DatasetWorker(
      { db, storage: { list: async () => [] } } as unknown as DatasetService,
      {} as ConstructorParameters<typeof DatasetWorker>[1],
    );
    await worker.cleanup(job);
    await worker.cleanup(job);
    expect(
      await db.query(
        "select workspace_id,resource_type,resource_id from creative_social_cleanup order by resource_id",
      ),
    ).toEqual([
      {
        workspace_id: workspace,
        resource_type: "dataset_context",
        resource_id: "confirmed",
      },
      {
        workspace_id: workspace,
        resource_type: "dataset_candidates",
        resource_id: "prep",
      },
      {
        workspace_id: workspace,
        resource_type: "dataset_context",
        resource_id: "preview",
      },
    ]);
    expect(
      await db.query("select id from dataset_posts where deleted_at is null"),
    ).toEqual([]);
  } finally {
    await pg.close();
  }
}, 30000);
