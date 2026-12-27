import { randomUUID } from "node:crypto";
import {
  DatasetError,
  type Frame,
  inspiration,
  type Observation,
} from "@repo/datasets";
import type { Database, Row } from "./db";
import { eligibleSql } from "./db";
import type { Media } from "./media";
import {
  bump,
  csv,
  type DatasetService,
  digest,
  enqueue,
  type Recording,
} from "./service";

export interface Job extends Row {
  id: string;
  workspace_id: string;
  recording_id: string | null;
  subject_id: string;
  stage: string;
  generation: number;
  lease_token: string;
  attempt: number;
  payload: Row;
}
export class DatasetWorker {
  constructor(
    public service: DatasetService,
    public media: Media,
    public options: { cleanupOnly?: boolean } = {},
  ) {}
  async claim(): Promise<Job | undefined> {
    return this.service.db.transaction(async (db) => {
      await db.query(
        "SELECT id FROM dataset_workspaces ORDER BY id FOR UPDATE",
      );
      await db.query(
        "UPDATE dataset_jobs SET status=CASE WHEN attempt>=5 THEN 'failed' ELSE 'pending' END,lease_token=NULL WHERE status='processing' AND lease_expires_at<now()",
      );
      const [count] = await db.query(
        "SELECT count(*) AS count FROM dataset_jobs WHERE status='processing'",
      );
      if (Number(count.count) >= 2) return undefined;
      const [job] = await db.query<Job>(
        "WITH picked AS (SELECT id FROM dataset_jobs WHERE status='pending' AND available_at<=now() AND (NOT $2::boolean OR stage='delete') ORDER BY available_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE dataset_jobs SET status='processing',attempt=attempt+1,lease_token=$1,lease_expires_at=now()+interval '120 seconds' WHERE id IN (SELECT id FROM picked) RETURNING *",
        [randomUUID(), Boolean(this.options.cleanupOnly)],
      );
      return job;
    });
  }
  async guard(db: Database, job: Job, external = false) {
    const [live] = await db.query(
      "SELECT id FROM dataset_jobs WHERE id=$1 AND lease_token=$2 AND status='processing' AND lease_expires_at>now()",
      [job.id, job.lease_token],
    );
    if (!live) throw new DatasetError("LEASE_LOST", 409, "Job lease expired.");
    const [workspace] = await db.query(
      "SELECT enabled FROM dataset_workspaces WHERE id=$1",
      [job.workspace_id],
    );
    if (!workspace?.enabled && job.stage !== "delete")
      throw new DatasetError(
        "WORKSPACE_DISABLED",
        409,
        "Workspace processing is disabled.",
      );
    if (job.recording_id) {
      const [r] = await db.query<Recording>(
        "SELECT * FROM dataset_recordings WHERE id=$1 AND workspace_id=$2",
        [job.recording_id, job.workspace_id],
      );
      if (!r || r.deleted_at || r.cancelled || r.generation !== job.generation)
        throw new DatasetError(
          "RUN_CANCELLED",
          409,
          "Recording run was cancelled.",
        );
      if (
        r.permissions.internalReview !== "allowed" ||
        (external && r.permissions.externalModel !== "allowed")
      )
        throw new DatasetError(
          "PERMISSION_REQUIRED",
          422,
          "Recording processing permission is missing or revoked.",
        );
      return r;
    }
    return undefined;
  }
  async publish(job: Job, fn: (db: Database) => Promise<void>) {
    await this.service.db.transaction(async (db) => {
      await db.query(
        "SELECT id FROM dataset_workspaces WHERE id=$1 FOR UPDATE",
        [job.workspace_id],
      );
      await this.guard(db, job, ["extract", "classify"].includes(job.stage));
      await fn(db);
      await db.query(
        "UPDATE dataset_jobs SET status='succeeded',lease_token=NULL,lease_expires_at=NULL,error=NULL WHERE id=$1 AND lease_token=$2",
        [job.id, job.lease_token],
      );
    });
  }
  async spend(job: Job) {
    await this.service.db.transaction(async (db) => {
      await db.query(
        "SELECT id FROM dataset_workspaces WHERE id=$1 FOR UPDATE",
        [job.workspace_id],
      );
      await this.guard(db, job, true);
      if (job.stage === "embed") {
        const [blocked] = await db.query(
          "SELECT e.id FROM dataset_evidence e JOIN dataset_recordings r ON r.id=e.recording_id WHERE e.post_id=$1 AND (r.deleted_at IS NOT NULL OR r.permissions->>'externalModel' IS DISTINCT FROM 'allowed') LIMIT 1",
          [job.payload.postId],
        );
        if (blocked)
          throw new DatasetError(
            "PERMISSION_REQUIRED",
            422,
            "Embedding source permission changed.",
          );
      }
      await this.service.reserveCall(db, job.workspace_id);
    });
  }
  async tick() {
    const job = await this.claim();
    if (!job) return false;
    const abort = new AbortController();
    const heartbeat = setInterval(() => {
      void this.service.db
        .query(
          "UPDATE dataset_jobs SET lease_expires_at=now()+interval '120 seconds' WHERE id=$1 AND lease_token=$2 AND status='processing' RETURNING id",
          [job.id, job.lease_token],
        )
        .then((rows) => {
          if (!rows.length) abort.abort();
        })
        .catch(() => abort.abort());
    }, 30000);
    try {
      await this.execute(job, abort.signal);
    } catch (error) {
      const known = error instanceof DatasetError;
      const retryable = known
        ? error.retryable
        : !(error instanceof SyntaxError);
      const retry = retryable && job.attempt < 5;
      const delay =
        [30, 120, 480, 1920][Math.min(job.attempt - 1, 3)] *
        (1 + Math.random() * 0.2);
      await this.service.db.query(
        "UPDATE dataset_jobs SET status=$3,error=$4::jsonb,available_at=now()+$5*interval '1 second',lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND lease_token=$2 AND status='processing'",
        [
          job.id,
          job.lease_token,
          retry ? "pending" : "failed",
          JSON.stringify({
            code: known ? error.code : "PROCESSING_FAILED",
            message: known
              ? error.message
              : "Stage failed. Check worker configuration and retry.",
            retryable: retry,
          }),
          delay,
        ],
      );
    } finally {
      clearInterval(heartbeat);
      abort.abort();
    }
    return true;
  }
  async execute(job: Job, signal: AbortSignal) {
    const s = this.service;
    const recording = await this.guard(
      s.db,
      job,
      ["extract", "classify"].includes(job.stage),
    );
    if (job.stage === "validate" && recording) {
      const result = await this.media.validate(recording.object_key, signal);
      await this.publish(job, async (db) => {
        await db.query(
          "UPDATE dataset_recordings SET upload_state='ready',metadata=$2::jsonb,sha256=$3 WHERE id=$1",
          [recording.id, JSON.stringify(result), result.sha256],
        );
        await enqueue(
          db,
          job.workspace_id,
          recording.id,
          "sample",
          recording.id,
          job.generation,
        );
      });
      return;
    }
    if (job.stage === "sample" && recording) {
      const result = await this.media.sample(
        recording.object_key,
        `${job.workspace_id}/${recording.id}/run-${job.generation}/${job.id}-${job.lease_token}`,
        signal,
      );
      await this.publish(job, async (db) => {
        await db.query(
          "UPDATE dataset_recordings SET frames=$2::jsonb,metadata=metadata||$3::jsonb WHERE id=$1",
          [
            recording.id,
            JSON.stringify(result.frames),
            JSON.stringify({ samplingCapped: result.capped }),
          ],
        );
        await enqueue(
          db,
          job.workspace_id,
          recording.id,
          "extract",
          recording.id,
          job.generation,
          { offset: 0 },
        );
      });
      return;
    }
    if (job.stage === "extract" && recording) {
      const offset = Number(job.payload.offset ?? 0);
      const frames = recording.frames.slice(offset, offset + 8);
      if (!frames.length) {
        await this.publish(job, async () => {});
        return;
      }
      await this.spend(job);
      const result = await s.intelligence(job.workspace_id).extract(
        await Promise.all(
          frames.map(async (f) => ({
            ...f,
            bytes: await s.storage.bytes(f.key),
          })),
        ),
        signal,
      );
      await this.publish(job, async (db) => {
        for (let index = 0; index < result.value.length; index++)
          await this.saveExtraction(
            db,
            job,
            recording,
            result.value[index],
            frames,
            `${offset}-${index}`,
            result.model,
          );
        if (offset + 8 < recording.frames.length) {
          const nextOffset = offset + 6;
          const subject = randomUUID();
          await enqueue(
            db,
            job.workspace_id,
            subject,
            "extract",
            recording.id,
            job.generation,
            { offset: nextOffset },
          );
        }
        await db.query("UPDATE dataset_jobs SET result=$2::jsonb WHERE id=$1", [
          job.id,
          JSON.stringify({
            frames: frames.length,
            posts: result.value.length,
            offset,
          }),
        ]);
      });
      return;
    }
    if (job.stage === "classify") {
      const [r] = await s.db.query(
        "SELECT r.* FROM dataset_revisions r JOIN dataset_posts p ON p.current_revision_id=r.id WHERE r.id=$1 AND r.workspace_id=$2 AND p.deleted_at IS NULL",
        [job.payload.revisionId, job.workspace_id],
      );
      if (!r) {
        await this.publish(job, async () => {});
        return;
      }
      await this.spend(job);
      const result = await s
        .intelligence(job.workspace_id)
        .classify(r.observed as Observation, signal);
      await this.publish(job, async (db) => {
        const [live] = await db.query(
          "SELECT current_revision_id FROM dataset_posts WHERE id=$1 AND deleted_at IS NULL",
          [r.post_id],
        );
        if (live?.current_revision_id !== r.id) return;
        const newId = randomUUID();
        await db.query(
          "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,model_versions,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,'worker')",
          [
            newId,
            job.workspace_id,
            r.post_id,
            JSON.stringify(r.observed),
            JSON.stringify(result.value),
            JSON.stringify({
              ...(r.model_versions as Row),
              classification: result.model,
              prompt: result.promptVersion,
              taxonomy: "v1",
            }),
          ],
        );
        await db.query(
          "UPDATE dataset_posts SET current_revision_id=$2 WHERE id=$1",
          [r.post_id, newId],
        );
        await bump(db, job.workspace_id);
      });
      return;
    }
    if (job.stage === "embed") {
      const [p] = await s.db.query(
        `WITH eligible AS (${eligibleSql}) SELECT * FROM eligible WHERE workspace_id=$1 AND revision_id=$2`,
        [job.workspace_id, job.payload.revisionId],
      );
      if (!p) {
        await this.publish(job, async () => {});
        return;
      }
      const [blocked] = await s.db.query(
        "SELECT e.id FROM dataset_evidence e JOIN dataset_recordings r ON r.id=e.recording_id WHERE e.post_id=$1 AND r.permissions->>'externalModel' IS DISTINCT FROM 'allowed' LIMIT 1",
        [p.id],
      );
      if (blocked)
        throw new DatasetError(
          "PERMISSION_REQUIRED",
          422,
          "Embedding external processing permission is missing.",
        );
      await this.spend(job);
      const text = inspiration(p.observed as Observation, p.patterns as never),
        result = await s.intelligence(job.workspace_id).embed(text, signal);
      await this.publish(job, async (db) => {
        const [live] = await db.query(
          `WITH eligible AS (${eligibleSql}) SELECT id FROM eligible WHERE workspace_id=$1 AND revision_id=$2`,
          [job.workspace_id, p.revision_id],
        );
        const [denied] = await db.query(
          "SELECT e.id FROM dataset_evidence e JOIN dataset_recordings r ON r.id=e.recording_id WHERE e.post_id=$1 AND r.permissions->>'externalModel' IS DISTINCT FROM 'allowed' LIMIT 1",
          [p.id],
        );
        if (!live || denied) return;
        await db.query(
          "INSERT INTO dataset_embeddings(workspace_id,revision_id,model,content_hash,vector) VALUES($1,$2,$3,$4,$5::vector) ON CONFLICT(revision_id,model) DO UPDATE SET vector=excluded.vector,content_hash=excluded.content_hash",
          [
            job.workspace_id,
            p.revision_id,
            result.model,
            digest(text),
            JSON.stringify(result.vector),
          ],
        );
      });
      return;
    }
    if (job.stage === "export") {
      const [out] = await s.db.query(
        "SELECT * FROM dataset_exports WHERE id=$1 AND workspace_id=$2",
        [job.subject_id, job.workspace_id],
      );
      const [w] = await s.db.query(
        "SELECT epoch FROM dataset_workspaces WHERE id=$1",
        [job.workspace_id],
      );
      if (out?.status !== "pending" || Number(out.epoch) !== Number(w.epoch)) {
        await this.publish(job, async () => {});
        return;
      }
      const records = await s.exportRecords(
        s.db,
        job.workspace_id,
        out.items as Array<{ id: string; revisionId: string }>,
      );
      const bytes = Buffer.from(
        out.format === "csv"
          ? csv(records)
          : `${records.map((r) => JSON.stringify(r)).join("\n")}\n`,
      );
      const key = `${job.workspace_id}/exports/${out.id}/${job.lease_token}.${out.format}`;
      await s.storage.put(key, bytes);
      await this.publish(job, async (db) => {
        await s.authorize(
          db,
          out.requester_id as string,
          job.workspace_id,
          "consumer",
        );
        await db.query(
          "UPDATE dataset_exports SET status='ready',object_key=$2 WHERE id=$1 AND status='pending' AND epoch=(SELECT epoch FROM dataset_workspaces WHERE id=$3)",
          [out.id, key, job.workspace_id],
        );
      });
      return;
    }
    if (job.stage === "delete") {
      await this.cleanup(job);
      await this.publish(job, async () => {});
      return;
    }
    throw new DatasetError(
      "UNSUPPORTED_STAGE",
      422,
      "Unsupported pipeline stage.",
    );
  }
  async saveExtraction(
    db: Database,
    job: Job,
    recording: Recording,
    observed: Observation,
    frames: Frame[],
    occurrenceKey: string,
    model: string,
  ) {
    const sameRegion = (
      a: Observation["evidence"][number],
      b: Observation["evidence"][number],
    ) => {
      if (a.frameId !== b.frameId || !a.box || !b.box) return false;
      const x = a.box,
        y = b.box;
      const intersection =
        Math.max(
          0,
          Math.min(x.x + x.width, y.x + y.width) - Math.max(x.x, y.x),
        ) *
        Math.max(
          0,
          Math.min(x.y + x.height, y.y + y.height) - Math.max(x.y, y.y),
        );
      return (
        intersection /
          (x.width * x.height + y.width * y.height - intersection) >=
        0.8
      );
    };
    if (observed.body) {
      const prior = await db.query(
        "SELECT p.id,e.frames FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id JOIN dataset_evidence e ON e.post_id=p.id AND e.workspace_id=p.workspace_id WHERE p.workspace_id=$1 AND e.recording_id=$2 AND e.generation=$3 AND p.deleted_at IS NULL AND p.canonical_id IS NULL AND r.observed->>'platform'=$4 AND r.observed->>'body'=$5 AND r.observed->>'author' IS NOT DISTINCT FROM $6 AND r.observed->>'handle' IS NOT DISTINCT FROM $7 AND r.observed->>'platformId' IS NOT DISTINCT FROM $8 AND r.observed->>'postType'=$9",
        [
          job.workspace_id,
          recording.id,
          job.generation,
          observed.platform,
          observed.body,
          observed.author,
          observed.handle,
          observed.platformId,
          observed.postType,
        ],
      );
      const continuation = prior.find((p) =>
        (p.frames as Observation["evidence"]).some((f) =>
          observed.evidence.some((e) => sameRegion(f, e)),
        ),
      );
      if (continuation) {
        const supplied = new Map(frames.map((f) => [f.id, f]));
        const evidence = observed.evidence.map((e) => ({
          ...e,
          ...supplied.get(e.frameId),
        }));
        if (evidence.some((e) => !e.key))
          throw new DatasetError(
            "INVALID_EVIDENCE",
            422,
            "Unsupported source frame.",
          );
        await db.query(
          "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics,observed_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)",
          [
            job.workspace_id,
            continuation.id,
            recording.id,
            job.generation,
            occurrenceKey,
            JSON.stringify(evidence),
            JSON.stringify(observed.metrics),
            recording.captured_at ?? null,
          ],
        );
        return;
      }
    }
    const id = randomUUID(),
      revision = randomUUID();
    const supplied = new Map(frames.map((f) => [f.id, f]));
    const supported = observed.evidence.map((e) => ({
      ...e,
      ...supplied.get(e.frameId),
    }));
    if (supported.some((e) => !e.key))
      throw new DatasetError(
        "INVALID_EVIDENCE",
        422,
        "Unsupported frame reference.",
      );
    if ((recording.metadata as Row).samplingCapped)
      observed = {
        ...observed,
        completeness: "partial",
        incompleteReasons: [
          ...observed.incompleteReasons,
          "Sampling limit reached",
        ],
      };
    await db.query("INSERT INTO dataset_posts(id,workspace_id) VALUES($1,$2)", [
      id,
      job.workspace_id,
    ]);
    await db.query(
      "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,model_versions,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,'worker')",
      [
        revision,
        job.workspace_id,
        id,
        JSON.stringify(observed),
        JSON.stringify({ vision: model, extractionPrompt: "v1" }),
      ],
    );
    await db.query(
      "UPDATE dataset_posts SET current_revision_id=$2 WHERE id=$1",
      [id, revision],
    );
    await db.query(
      "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics,observed_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)",
      [
        job.workspace_id,
        id,
        recording.id,
        job.generation,
        occurrenceKey,
        JSON.stringify(supported),
        JSON.stringify(observed.metrics),
        recording.captured_at ?? null,
      ],
    );
    const candidates = await db.query(
      "SELECT p.id,r.observed FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id WHERE p.workspace_id=$1 AND p.id<>$2 AND p.deleted_at IS NULL AND p.canonical_id IS NULL AND r.observed->>'platform'=$3 AND (($4::text IS NOT NULL AND r.observed->>'platformId'=$4) OR ($5::text IS NOT NULL AND lower(trim(r.observed->>'body'))=lower(trim($5)))) LIMIT 50",
      [
        job.workspace_id,
        id,
        observed.platform,
        observed.platformId,
        observed.body,
      ],
    );
    for (const c of candidates) {
      const [left, right] = [id, c.id as string].sort();
      await db.query(
        "INSERT INTO dataset_duplicates(workspace_id,left_id,right_id,reason) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [
          job.workspace_id,
          left,
          right,
          observed.platformId
            ? "Matching visible platform ID"
            : "Matching text; identity requires review",
        ],
      );
    }
    await enqueue(
      db,
      job.workspace_id,
      revision,
      "classify",
      recording.id,
      job.generation,
      { postId: id, revisionId: revision },
    );
    await bump(db, job.workspace_id);
  }
  private async eraseCanonicalPostsAndAliases(
    db: Database,
    workspaceId: string,
    subjectId: string,
    recording: boolean,
    socialInstalled: boolean,
  ) {
    const affected = await db.query(
      `WITH RECURSIVE affected(id) AS (
        SELECT id FROM dataset_posts WHERE workspace_id=$1 AND ${recording ? "id IN (SELECT post_id FROM dataset_evidence WHERE recording_id=$2 AND workspace_id=$1)" : "id=$2"}
        UNION
        SELECT p.id FROM dataset_posts p JOIN affected a ON p.canonical_id=a.id WHERE p.workspace_id=$1
      ) SELECT id FROM affected`,
      [workspaceId, subjectId],
    );
    // Capture only opaque locators before deleting the evidence join. Historical
    // bindings survive unbinding. Current membership cannot identify every copy.
    if (affected.length && socialInstalled) {
      await db.query(
        `WITH RECURSIVE roots AS (
          SELECT workspace_id,actor_id,operation_id,context_id FROM creative_social_operation_bindings
          WHERE dataset_workspace_id=$1 AND mode='rag' AND purpose IN ('prepare','recovery_prepare')
        ), family(workspace_id,context_id) AS (
          SELECT workspace_id,context_id FROM roots
          UNION
          SELECT c.workspace_id,c.context_id FROM creative_social_contexts c
          JOIN family p ON c.workspace_id=p.workspace_id AND c.parent_id=p.context_id WHERE c.mode='rag'
        ), posts AS (SELECT jsonb_array_elements_text($2::jsonb) AS id),
        matched AS (
          SELECT f.workspace_id,'dataset_context' AS resource_type,f.context_id AS resource_id
          FROM family f JOIN creative_social_contexts c USING(workspace_id,context_id)
          WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(c.evidence->'examples',c.evidence->'candidates','[]')) e
            WHERE e#>>'{ref,id}' IN (SELECT id FROM posts))
          UNION
          SELECT r.workspace_id,'dataset_candidates',r.context_id
          FROM roots r JOIN creative_social_text_operations o USING(workspace_id,actor_id,operation_id)
          WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(o.result->'candidates') e
            WHERE e#>>'{ref,id}' IN (SELECT id FROM posts))
        )
        INSERT INTO creative_social_cleanup(workspace_id,resource_type,resource_id,purge_at)
        SELECT workspace_id,resource_type,resource_id,now() FROM matched ON CONFLICT DO NOTHING`,
        [workspaceId, JSON.stringify(affected.map((post) => post.id))],
      );
    }
    if (recording)
      await db.query(
        "DELETE FROM dataset_evidence WHERE recording_id=$1 AND workspace_id=$2",
        [subjectId, workspaceId],
      );
    for (const post of affected) {
      const postId = String(post.id);
      await db.query(
        "DELETE FROM dataset_embeddings WHERE revision_id IN (SELECT id FROM dataset_revisions WHERE post_id=$1)",
        [postId],
      );
      await db.query("DELETE FROM dataset_evidence WHERE post_id=$1", [postId]);
      await db.query("DELETE FROM dataset_revisions WHERE post_id=$1", [
        postId,
      ]);
      await db.query(
        "DELETE FROM dataset_duplicates WHERE left_id=$1 OR right_id=$1",
        [postId],
      );
      await db.query(
        "UPDATE dataset_posts SET current_revision_id=NULL,deleted_at=coalesce(deleted_at,now()) WHERE id=$1",
        [postId],
      );
      await db.query(
        "UPDATE dataset_decisions SET reason='' WHERE subject_id=$1",
        [postId],
      );
    }
  }

  async cleanup(job: Job) {
    const s = this.service;
    const recording = job.payload.kind === "recordings";
    const [row] = await s.db.query(
      `SELECT id FROM ${recording ? "dataset_recordings" : "dataset_posts"}
      WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM dataset_jobs WHERE id=$3 AND workspace_id=$2 AND subject_id=$1
        AND lease_token=$4 AND stage='delete' AND payload->>'kind'=$5 AND status='processing' AND lease_expires_at>now())`,
      [
        job.subject_id,
        job.workspace_id,
        job.id,
        job.lease_token,
        job.payload.kind,
      ],
    );
    if (!row) return;
    const exports = await s.db.query(
      "SELECT object_key FROM dataset_exports WHERE workspace_id=$1 AND object_key IS NOT NULL",
      [job.workspace_id],
    );
    for (const e of exports) await s.storage.remove(e.object_key as string);
    if (recording) {
      for (const object of await s.storage.list(
        `${job.workspace_id}/${row.id}`,
      ))
        await s.storage.remove(object.key);
    }
    await s.db.transaction(async (db) => {
      // Dataset-only installations predate the Creative tables. When present
      // take Identity locks first, in the same order as Creative authorization.
      const [schema] = await db.query(
        "SELECT to_regclass('creative_social_operation_bindings') IS NOT NULL AS installed",
      );
      if (schema.installed)
        await db.query(
          `SELECT id FROM identity_workspaces WHERE id IN (
          SELECT workspace_id FROM creative_social_operation_bindings WHERE dataset_workspace_id=$1
        ) ORDER BY id FOR KEY SHARE`,
          [job.workspace_id],
        );
      await db.query(
        "SELECT id FROM dataset_workspaces WHERE id=$1 FOR UPDATE",
        [job.workspace_id],
      );
      await this.guard(db, job);
      await this.eraseCanonicalPostsAndAliases(
        db,
        job.workspace_id,
        String(row.id),
        recording,
        Boolean(schema.installed),
      );
      await db.query(
        "UPDATE dataset_exports SET object_key=NULL,items='[]'::jsonb,status='stale' WHERE workspace_id=$1",
        [job.workspace_id],
      );
      await db.query("DELETE FROM dataset_idempotency WHERE workspace_id=$1", [
        job.workspace_id,
      ]);
      if (recording) {
        await db.query(
          "UPDATE dataset_recordings SET filename='[deleted]',declaration='',metadata='{}'::jsonb,frames='[]'::jsonb,sha256=NULL WHERE id=$1",
          [row.id],
        );
        await db.query(
          "UPDATE dataset_jobs SET result=NULL,payload='{}'::jsonb,error=NULL WHERE recording_id=$1",
          [row.id],
        );
      }
      await bump(db, job.workspace_id);
    });
  }

  async maintenance() {
    const s = this.service;
    for (const w of await s.db.query("SELECT id FROM dataset_workspaces")) {
      const keep = new Set<string>();
      const sources = await s.db.query(
        "SELECT id,object_key,frames,upload_state,created_at FROM dataset_recordings WHERE workspace_id=$1 AND deleted_at IS NULL",
        [w.id],
      );
      for (const r of sources) {
        keep.add(r.object_key as string);
        for (const f of r.frames as Frame[]) keep.add(f.key);
        if (
          r.upload_state === "initiated" &&
          Date.now() - new Date(r.created_at as string).getTime() < 86400000
        )
          keep.add(`${w.id}/${r.id}/upload`);
      }
      for (const e of await s.db.query(
        "SELECT frames FROM dataset_evidence WHERE workspace_id=$1",
        [w.id],
      ))
        for (const f of e.frames as Frame[]) keep.add(f.key);
      for (const e of await s.db.query(
        "SELECT object_key FROM dataset_exports WHERE workspace_id=$1 AND status='ready' AND expires_at>now()",
        [w.id],
      ))
        if (e.object_key) keep.add(e.object_key as string);
      for (const object of await s.storage.list(w.id as string))
        if (
          !keep.has(object.key) &&
          Date.now() - object.modifiedAt.getTime() > 86400000
        )
          await s.storage.remove(object.key);
      await s.db.query(
        "UPDATE dataset_exports SET status='expired',object_key=NULL WHERE workspace_id=$1 AND expires_at<=now()",
        [w.id],
      );
      await s.db.query(
        "DELETE FROM dataset_idempotency WHERE workspace_id=$1 AND created_at<now()-interval '24 hours'",
        [w.id],
      );
    }
  }
}
