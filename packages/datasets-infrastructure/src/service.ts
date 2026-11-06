import { createHash, randomUUID } from "node:crypto";
import {
  type AnswerContext,
  type AnswerSource,
  answerDraftSchema,
  answerRequestSchema,
  csv,
  type DatasetAnswer,
  DatasetError,
  diversify,
  type Filters,
  type Intelligence,
  type Observation,
  observationSchema,
  type Patterns,
  patchSchema,
  patternSchema,
  permissionSchema,
  permits,
  type Role,
  relayPlanSchema,
  reviewSchema,
  type Stage,
  searchSchema,
  uploadSchema,
} from "@repo/datasets";
import { type Database, eligibleSql, type Row } from "./db";
import {
  generationEligibleSql,
  loadGenerationExamples,
  rankGenerationExamples,
} from "./generation";
import { ensurePricing } from "./pricing";
import { ROUTING_RESERVE, spendingUsage } from "./spending";
import { type ObjectStore, parseRange } from "./storage";

export const manifest = "dataset-v1";
export const digest = (value: unknown) =>
  createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
export interface Recording extends Row {
  id: string;
  workspace_id: string;
  object_key: string;
  upload_state: string;
  permissions: {
    internalReview: string;
    externalModel: string;
    downstreamUse: string;
  };
  generation: number;
  bytes: number;
  media_type: string;
  deleted_at: string | null;
  cancelled: boolean;
  frames: Array<{ id: string; key: string; timestampMs: number }>;
}
export interface Post extends Row {
  id: string;
  workspace_id: string;
  revision_id: string;
  current_revision_id: string;
  observed: Observation;
  patterns: Patterns | null;
  state: string;
  suspended: boolean;
}
export async function enqueue(
  db: Database,
  workspaceId: string,
  subjectId: string,
  stage: Stage,
  recordingId: string | null,
  generation: number,
  payload: Row = {},
  options: { retryFailed?: boolean } = {},
) {
  const rows = await db.query(
    `INSERT INTO dataset_jobs(workspace_id,subject_id,stage,recording_id,generation,manifest,payload) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT(workspace_id,subject_id,stage,generation,manifest) DO UPDATE SET subject_id=excluded.subject_id RETURNING id,status`,
    [
      workspaceId,
      subjectId,
      stage,
      recordingId,
      generation,
      manifest,
      JSON.stringify(payload),
    ],
  );
  if (options.retryFailed && rows[0].status === "failed") {
    const retried = await db.query(
      "UPDATE dataset_jobs SET status='pending',attempt=0,available_at=now(),lease_token=NULL,lease_expires_at=NULL,result=NULL,error=NULL WHERE id=$1 AND status='failed' RETURNING id,status",
      [rows[0].id],
    );
    if (retried.length) return retried[0];
  }
  return rows[0];
}
export async function bump(db: Database, workspaceId: string) {
  await db.query("UPDATE dataset_workspaces SET epoch=epoch+1 WHERE id=$1", [
    workspaceId,
  ]);
  await db.query(
    "UPDATE dataset_exports SET status='stale' WHERE workspace_id=$1 AND status IN ('ready','pending')",
    [workspaceId],
  );
}
export class DatasetService {
  constructor(
    public db: Database,
    public storage: ObjectStore,
    public ai: Intelligence,
    public embeddingModel: string,
    public callLimit: number,
  ) {}

  intelligence(workspace: string) {
    return this.ai.forWorkspace?.(workspace) ?? this.ai;
  }

  async authorize(
    db: Database,
    user: string,
    workspace: string,
    required: Role,
  ) {
    const [member] = await db.query(
      "SELECT m.role FROM dataset_memberships m JOIN dataset_workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.enabled AND w.enabled",
      [workspace, user],
    );
    if (!member)
      throw new DatasetError(
        "NOT_FOUND",
        404,
        "Workspace or resource not found.",
      );
    if (!permits(member.role as Role, required))
      throw new DatasetError(
        "FORBIDDEN",
        403,
        "Your workspace role cannot perform this action.",
      );
    return member.role as Role;
  }
  async scope<T>(
    user: string,
    workspace: string,
    required: Role,
    fn: (db: Database) => Promise<T>,
  ) {
    return this.db.transaction(async (db) => {
      await db.query(
        "SELECT id FROM dataset_workspaces WHERE id=$1 FOR UPDATE",
        [workspace],
      );
      await this.authorize(db, user, workspace, required);
      return fn(db);
    });
  }
  async readScope<T>(
    user: string,
    workspace: string,
    required: Role,
    fn: (db: Database) => Promise<T>,
  ) {
    return this.db.transaction(async (db) => {
      await db.query(
        "SELECT id FROM dataset_workspaces WHERE id=$1 FOR SHARE",
        [workspace],
      );
      await this.authorize(db, user, workspace, required);
      return fn(db);
    });
  }
  async record(id: string) {
    const [row] = await this.db.query<Recording>(
      "SELECT * FROM dataset_recordings WHERE id=$1 AND deleted_at IS NULL",
      [id],
    );
    if (!row) throw new DatasetError("NOT_FOUND", 404, "Recording not found.");
    return row;
  }
  async post(id: string) {
    const [row] = await this.db.query<Post>(
      "SELECT p.*,r.id AS revision_id,r.observed,r.patterns,r.state FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id AND r.post_id=p.id AND r.workspace_id=p.workspace_id WHERE p.id=$1 AND p.deleted_at IS NULL",
      [id],
    );
    if (!row) throw new DatasetError("NOT_FOUND", 404, "Post not found.");
    return row;
  }
  async once(
    db: Database,
    user: string,
    workspace: string,
    operation: string,
    key: string,
    input: unknown,
    fn: () => Promise<Row>,
  ) {
    if (!key || key.length > 200)
      throw new DatasetError(
        "IDEMPOTENCY_REQUIRED",
        400,
        "Supply an Idempotency-Key of at most 200 characters.",
      );
    const hash = digest(input);
    const [previous] = await db.query(
      "SELECT digest,response FROM dataset_idempotency WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4",
      [workspace, user, operation, key],
    );
    if (previous) {
      if (previous.digest !== hash)
        throw new DatasetError(
          "IDEMPOTENCY_CONFLICT",
          409,
          "Idempotency key was already used with different input.",
        );
      return previous.response as Row;
    }
    const result = await fn();
    await db.query(
      "INSERT INTO dataset_idempotency(workspace_id,actor_id,operation,key,digest,response) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
      [workspace, user, operation, key, hash, JSON.stringify(result)],
    );
    return result;
  }
  async workspaces(user: string) {
    return this.db.query(
      "SELECT w.id,w.name,m.role,ARRAY(SELECT DISTINCT topic FROM dataset_recordings ts CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(ts.metadata->'topics','[]'::jsonb)) topic WHERE ts.workspace_id=w.id AND ts.deleted_at IS NULL AND ts.permissions->>'internalReview'='allowed' AND ts.permissions->>'downstreamUse'='allowed' ORDER BY topic LIMIT 50) AS topics,ARRAY(SELECT DISTINCT r.observed->>'platform' FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id AND r.workspace_id=p.workspace_id WHERE p.workspace_id=w.id AND p.deleted_at IS NULL AND NOT p.suspended AND r.state='approved' ORDER BY 1) AS platforms,EXISTS(SELECT 1 FROM dataset_recordings s WHERE s.workspace_id=w.id AND s.deleted_at IS NULL AND s.metadata->>'kind'='jsonl-corpus') AS has_corpus,(SELECT min(s.created_at) FROM dataset_recordings s WHERE s.workspace_id=w.id AND s.metadata->>'kind'='jsonl-corpus') AS first_corpus_at FROM dataset_workspaces w JOIN dataset_memberships m ON m.workspace_id=w.id WHERE m.user_id=$1 AND m.enabled AND w.enabled ORDER BY w.name,w.id",
      [user],
    );
  }
  async createRecording(user: string, input: unknown, key: string) {
    const data = uploadSchema.parse(input);
    return this.scope(user, data.workspaceId, "curator", (db) =>
      this.once(
        db,
        user,
        data.workspaceId,
        "recording",
        key,
        data,
        async () => {
          const id = randomUUID();
          await db.query(
            "INSERT INTO dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,captured_at,object_key,declaration) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
            [
              id,
              data.workspaceId,
              user,
              data.filename,
              data.mediaType,
              data.bytes,
              data.capturedAt ?? null,
              `${data.workspaceId}/${id}/source`,
              data.declaration,
            ],
          );
          return {
            id,
            uploadUrl: null,
            status: "awaiting_permission",
            statusUrl: `/api/datasets/recordings/${id}`,
          };
        },
      ),
    );
  }
  async uploadUrl(user: string, id: string) {
    const r = await this.record(id);
    return this.scope(user, r.workspace_id, "curator", async (db) => {
      const [fresh] = await db.query<Recording>(
        "SELECT * FROM dataset_recordings WHERE id=$1 AND deleted_at IS NULL",
        [id],
      );
      if (fresh?.permissions.internalReview !== "allowed")
        throw new DatasetError(
          "PERMISSION_REQUIRED",
          422,
          "An administrator must approve internal storage/review first.",
        );
      if (fresh.upload_state !== "initiated")
        throw new DatasetError(
          "UPLOAD_FINALIZED",
          409,
          "Recording is already finalized.",
        );
      const key = `${fresh.workspace_id}/${id}/upload`;
      return {
        id,
        uploadUrl: this.storage.uploadUrl
          ? await this.storage.uploadUrl(
              key,
              fresh.media_type,
              Number(fresh.bytes),
            )
          : `/api/datasets/recordings/${id}/upload`,
        method: "PUT",
        expiresIn: 900,
      };
    });
  }
  async receive(user: string, id: string, body: ReadableStream<Uint8Array>) {
    const r = await this.record(id);
    await this.authorize(this.db, user, r.workspace_id, "curator");
    if (
      r.permissions.internalReview !== "allowed" ||
      r.upload_state !== "initiated"
    )
      throw new DatasetError(
        "UPLOAD_NOT_ALLOWED",
        409,
        "Upload not permitted in this state.",
      );
    if (!this.storage.receive)
      throw new DatasetError(
        "DIRECT_UPLOAD",
        422,
        "Use the provided object-storage upload URL.",
      );
    await this.storage.receive(
      `${r.workspace_id}/${id}/upload`,
      body,
      Number(r.bytes),
    );
    return { id, status: "uploaded" };
  }
  async complete(user: string, id: string) {
    const r = await this.record(id);
    return this.scope(user, r.workspace_id, "curator", async (db) => {
      const [fresh] = await db.query<Recording>(
        "SELECT * FROM dataset_recordings WHERE id=$1 AND deleted_at IS NULL",
        [id],
      );
      if (fresh?.permissions.internalReview !== "allowed")
        throw new DatasetError(
          "PERMISSION_REQUIRED",
          422,
          "Internal review permission is required.",
        );
      if (fresh.upload_state === "initiated") {
        const source = `${r.workspace_id}/${id}/upload`;
        if ((await this.storage.size(source)) !== Number(r.bytes))
          throw new DatasetError(
            "SIZE_MISMATCH",
            422,
            "Stored size differs from the declared upload size.",
          );
        const key = `${r.workspace_id}/${id}/source-${randomUUID()}`;
        await this.storage.copy(source, key);
        if ((await this.storage.size(key)) !== Number(r.bytes)) {
          await this.storage.remove(key);
          throw new DatasetError(
            "SIZE_MISMATCH",
            422,
            "Upload changed during finalization. Upload again.",
          );
        }
        await db.query(
          "UPDATE dataset_recordings SET upload_state='uploaded',object_key=$2 WHERE id=$1",
          [id, key],
        );
      }
      return enqueue(db, r.workspace_id, id, "validate", id, fresh.generation);
    });
  }
  async list(
    user: string,
    workspace: string,
    kind: "recordings" | "posts" | "exports",
    cursor?: string,
  ) {
    return this.scope(
      user,
      workspace,
      kind === "exports" ? "consumer" : "curator",
      async (db) => {
        const table =
          kind === "recordings"
            ? "dataset_recordings"
            : kind === "posts"
              ? "dataset_posts"
              : "dataset_exports";
        let before: { date: string; id: string } | undefined;
        if (cursor) {
          try {
            before = JSON.parse(Buffer.from(cursor, "base64url").toString());
            if (!before?.date || !before.id) throw new Error();
          } catch {
            throw new DatasetError(
              "INVALID_CURSOR",
              400,
              "Invalid page cursor.",
            );
          }
        }
        const rows =
          kind === "posts"
            ? await db.query(
                "SELECT p.id,p.created_at,p.suspended,p.canonical_id,r.id AS revision_id,r.state,r.observed,r.patterns FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id AND r.workspace_id=p.workspace_id WHERE p.workspace_id=$1 AND p.deleted_at IS NULL AND ($2::timestamptz IS NULL OR (p.created_at,p.id)<($2::timestamptz,$3::uuid)) ORDER BY p.created_at DESC,p.id DESC LIMIT 26",
                [workspace, before?.date ?? null, before?.id ?? null],
              )
            : await db.query(
                `SELECT * FROM ${table} WHERE workspace_id=$1 ${kind === "recordings" ? "AND deleted_at IS NULL" : "AND requester_id=$4"} AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid)) ORDER BY created_at DESC,id DESC LIMIT 26`,
                kind === "recordings"
                  ? [workspace, before?.date ?? null, before?.id ?? null]
                  : [workspace, before?.date ?? null, before?.id ?? null, user],
              );
        const more = rows.length > 25;
        const items = rows.slice(0, 25).map((row) => {
          const { object_key: _, frames: __, ...safe } = row;
          return safe;
        });
        const last = items.at(-1);
        return {
          items,
          nextCursor:
            more && last
              ? Buffer.from(
                  JSON.stringify({ date: last.created_at, id: last.id }),
                ).toString("base64url")
              : null,
        };
      },
    );
  }
  async recordingDetail(user: string, id: string) {
    const r = await this.record(id);
    return this.scope(user, r.workspace_id, "curator", async (db) => {
      const { object_key: _, frames: __, ...safe } = r;
      return {
        ...safe,
        jobs: await db.query(
          "SELECT id,stage,status,attempt,result,error,created_at FROM dataset_jobs WHERE recording_id=$1 ORDER BY created_at DESC",
          [id],
        ),
      };
    });
  }
  async postDetail(user: string, id: string) {
    const p = await this.post(id);
    return this.scope(user, p.workspace_id, "curator", async (db) => ({
      ...p,
      evidence: await db.query(
        "SELECT e.id,e.recording_id,e.frames,e.metrics,e.observed_at,r.media_type FROM dataset_evidence e JOIN dataset_recordings r ON r.id=e.recording_id AND r.workspace_id=e.workspace_id WHERE e.workspace_id=$1 AND e.post_id=$2",
        [p.workspace_id, id],
      ),
      duplicates: await db.query(
        "SELECT * FROM dataset_duplicates WHERE workspace_id=$1 AND (left_id=$2 OR right_id=$2) ORDER BY created_at",
        [p.workspace_id, id],
      ),
      decisions: await db.query(
        "SELECT id,actor_id,action,reason,revision_id,created_at FROM dataset_decisions WHERE workspace_id=$1 AND subject_id=$2 ORDER BY created_at",
        [p.workspace_id, id],
      ),
    }));
  }
  async audit(
    db: Database,
    user: string,
    workspace: string,
    subject: string,
    revision: string | null,
    action: string,
    reason: string,
  ) {
    await db.query(
      "INSERT INTO dataset_decisions(workspace_id,subject_id,revision_id,actor_id,action,reason) VALUES($1,$2,$3,$4,$5,$6)",
      [workspace, subject, revision, user, action, reason],
    );
  }
  async patch(user: string, id: string, input: unknown) {
    const data = patchSchema.parse(input);
    const p = await this.post(id);
    return this.scope(user, p.workspace_id, "curator", async (db) => {
      const [current] = await db.query(
        "SELECT current_revision_id FROM dataset_posts WHERE id=$1 AND deleted_at IS NULL",
        [id],
      );
      if (current?.current_revision_id !== data.expectedRevision)
        throw new DatasetError(
          "REVISION_CONFLICT",
          409,
          "Post changed. Reload before saving.",
        );
      const revision = randomUUID();
      await db.query(
        "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,created_by,model_versions) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7::jsonb)",
        [
          revision,
          p.workspace_id,
          id,
          JSON.stringify(data.observed),
          JSON.stringify(data.patterns),
          user,
          JSON.stringify({ editor: "human", taxonomy: "v1" }),
        ],
      );
      await db.query(
        "UPDATE dataset_posts SET current_revision_id=$2 WHERE id=$1",
        [id, revision],
      );
      await this.audit(
        db,
        user,
        p.workspace_id,
        id,
        revision,
        "edit",
        "Human correction; approval reset.",
      );
      await bump(db, p.workspace_id);
      return { id, revisionId: revision, state: "needs_review" };
    });
  }
  async review(user: string, id: string, input: unknown) {
    const data = reviewSchema.parse(input);
    const p = await this.post(id);
    return this.scope(user, p.workspace_id, "reviewer", async (db) => {
      const [fresh] = await db.query<Post>(
        "SELECT p.*,r.observed,r.patterns,r.state FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id WHERE p.id=$1 AND p.deleted_at IS NULL",
        [id],
      );
      if (!fresh || fresh.current_revision_id !== data.expectedRevision)
        throw new DatasetError(
          "REVISION_CONFLICT",
          409,
          "Post changed. Reload before reviewing.",
        );
      if (data.action !== "approve" && !data.reason.trim())
        throw new DatasetError(
          "REASON_REQUIRED",
          422,
          "A review reason is required.",
        );
      if (data.action === "approve" || data.action === "restore") {
        observationSchema.parse(fresh.observed);
        patternSchema.parse(fresh.patterns);
        const [processing] = await db.query(
          "SELECT j.id FROM dataset_jobs j JOIN dataset_evidence e ON e.recording_id=j.recording_id WHERE e.post_id=$1 AND j.status IN ('pending','processing') LIMIT 1",
          [id],
        );
        if (processing)
          throw new DatasetError(
            "RUN_ACTIVE",
            409,
            "Wait for source processing to finish before approval or restoration.",
          );
        if (
          (fresh.observed.completeness !== "complete" ||
            !fresh.observed.body) &&
          !data.reason.trim()
        )
          throw new DatasetError(
            "PARTIAL_REASON",
            422,
            "Partial archival approval requires a reason.",
          );
        const [open] = await db.query(
          "SELECT id FROM dataset_duplicates WHERE workspace_id=$1 AND (left_id=$2 OR right_id=$2) AND state='open' LIMIT 1",
          [p.workspace_id, id],
        );
        if (open)
          throw new DatasetError(
            "DUPLICATE_REVIEW",
            409,
            "Resolve duplicate candidates before approval.",
          );
        const [blocked] = await db.query(
          "SELECT e.id FROM dataset_evidence e JOIN dataset_recordings r ON r.id=e.recording_id WHERE e.workspace_id=$1 AND e.post_id=$2 AND (r.deleted_at IS NOT NULL OR r.permissions->>'internalReview' IS DISTINCT FROM 'allowed') LIMIT 1",
          [p.workspace_id, id],
        );
        if (blocked)
          throw new DatasetError(
            "INVALID_SOURCE",
            422,
            "Source permission or evidence is no longer valid.",
          );
        if (data.action === "restore") {
          const [active] = await db.query(
            "SELECT j.id FROM dataset_jobs j JOIN dataset_evidence e ON e.recording_id=j.recording_id WHERE e.post_id=$1 AND j.status IN ('pending','processing') LIMIT 1",
            [id],
          );
          if (active)
            throw new DatasetError(
              "RUN_ACTIVE",
              409,
              "Cannot restore while source processing is active.",
            );
          const [prior] = await db.query(
            "SELECT id FROM dataset_decisions WHERE subject_id=$1 AND revision_id=$2 AND action IN ('approve','restore') LIMIT 1",
            [id, data.expectedRevision],
          );
          if (!prior)
            throw new DatasetError(
              "NO_PRIOR_APPROVAL",
              422,
              "Restore requires an unchanged previously approved revision.",
            );
        }
        await db.query("UPDATE dataset_posts SET suspended=false WHERE id=$1", [
          id,
        ]);
      }
      const state =
        data.action === "reject"
          ? "rejected"
          : data.action === "reopen"
            ? "needs_review"
            : "approved";
      await db.query("UPDATE dataset_revisions SET state=$2 WHERE id=$1", [
        data.expectedRevision,
        state,
      ]);
      await this.audit(
        db,
        user,
        p.workspace_id,
        id,
        data.expectedRevision,
        data.action,
        data.reason,
      );
      await bump(db, p.workspace_id);
      if (state === "approved")
        await enqueue(
          db,
          p.workspace_id,
          data.expectedRevision,
          "embed",
          null,
          1,
          { postId: id, revisionId: data.expectedRevision },
          { retryFailed: true },
        );
      return { id, state };
    });
  }
  async permissions(
    user: string,
    id: string,
    input: { expectedVersion: number; permissions: unknown; reason: string },
  ) {
    const rights = permissionSchema.parse(input.permissions);
    const r = await this.record(id);
    return this.scope(user, r.workspace_id, "administrator", async (db) => {
      const rows = await db.query(
        "UPDATE dataset_recordings SET permissions=$3::jsonb,permission_version=permission_version+1 WHERE id=$1 AND permission_version=$2 AND deleted_at IS NULL RETURNING permission_version",
        [id, input.expectedVersion, JSON.stringify(rights)],
      );
      if (!rows.length)
        throw new DatasetError(
          "PERMISSION_CONFLICT",
          409,
          "Permissions changed. Reload first.",
        );
      if (
        rights.internalReview !== "allowed" ||
        rights.downstreamUse !== "allowed"
      )
        await db.query(
          "UPDATE dataset_posts SET suspended=true WHERE id IN (SELECT post_id FROM dataset_evidence WHERE recording_id=$1)",
          [id],
        );
      await this.audit(
        db,
        user,
        r.workspace_id,
        id,
        null,
        "permissions",
        input.reason,
      );
      await bump(db, r.workspace_id);
      return rows[0];
    });
  }
  async control(
    user: string,
    id: string,
    expectedGeneration: number,
    stage?: "validate" | "sample" | "extract" | "classify",
  ) {
    const r = await this.record(id);
    return this.scope(user, r.workspace_id, "curator", async (db) => {
      const [fresh] = await db.query<Recording>(
        "SELECT * FROM dataset_recordings WHERE id=$1 AND deleted_at IS NULL",
        [id],
      );
      if (!fresh || fresh.generation !== expectedGeneration)
        throw new DatasetError("RUN_CONFLICT", 409, "Recording run changed.");
      if (fresh.media_type === "application/x-ndjson")
        throw new DatasetError(
          "CORPUS_SOURCE",
          409,
          "Imported corpus sources do not run video-processing stages.",
        );
      const generation = expectedGeneration + 1;
      await db.query(
        "UPDATE dataset_recordings SET generation=$2,cancelled=$3 WHERE id=$1",
        [id, generation, !stage],
      );
      await db.query(
        "UPDATE dataset_jobs SET status='cancelled',lease_token=NULL WHERE recording_id=$1 AND status IN ('pending','processing')",
        [id],
      );
      await db.query(
        "UPDATE dataset_posts SET suspended=true WHERE id IN (SELECT post_id FROM dataset_evidence WHERE recording_id=$1)",
        [id],
      );
      await bump(db, r.workspace_id);
      await this.audit(
        db,
        user,
        r.workspace_id,
        id,
        null,
        stage ? "reprocess" : "cancel",
        stage ?? "cancel",
      );
      if (!stage) return { id, status: "cancelled", generation };
      if (stage === "classify") {
        const refs = await db.query(
          "SELECT p.id,p.current_revision_id FROM dataset_posts p JOIN dataset_evidence e ON e.post_id=p.id WHERE e.recording_id=$1 AND p.deleted_at IS NULL GROUP BY p.id",
          [id],
        );
        for (const ref of refs)
          await enqueue(
            db,
            r.workspace_id,
            ref.current_revision_id as string,
            "classify",
            id,
            generation,
            { postId: ref.id, revisionId: ref.current_revision_id },
          );
        return { id, status: "pending", generation };
      }
      return {
        ...(await enqueue(db, r.workspace_id, id, stage, id, generation)),
        generation,
      };
    });
  }
  async usage(user: string, workspace: string) {
    return this.readScope(user, workspace, "consumer", async (db) => {
      const [budget] = await db.query(
        "SELECT calls,call_limit FROM dataset_budget WHERE workspace_id=$1",
        [workspace],
      );
      const used = Number(budget?.calls ?? 0);
      const limit = Math.min(
        Number(budget?.call_limit ?? this.callLimit),
        this.callLimit,
      );
      return {
        used,
        limit,
        remaining: Math.max(0, limit - used),
        dollars: await spendingUsage(db, workspace),
      };
    });
  }
  async reserveCall(db: Database, workspace: string) {
    if (this.callLimit <= 0)
      throw new DatasetError(
        "AI_BUDGET_REQUIRED",
        503,
        "Configure an approved workspace AI call allowance before external requests.",
      );
    await db.query(
      "INSERT INTO dataset_budget(workspace_id,call_limit) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [workspace, this.callLimit],
    );
    const rows = await db.query(
      "UPDATE dataset_budget SET calls=calls+1 WHERE workspace_id=$1 AND calls<LEAST(call_limit,$2) RETURNING calls",
      [workspace, this.callLimit],
    );
    if (!rows.length)
      throw new DatasetError(
        "AI_BUDGET_EXHAUSTED",
        429,
        "Workspace AI call allowance exhausted.",
      );
  }
  async planChat(
    user: string,
    workspaceId: string,
    history: string,
    signal: AbortSignal,
  ) {
    if (history.length > 18000)
      throw new DatasetError(
        "INVALID_CHAT_CONTEXT",
        400,
        "Conversation context is too long.",
      );
    if (this.ai.forWorkspace) {
      await this.authorize(this.db, user, workspaceId, "consumer");
      await ensurePricing(this.db);
    }
    await this.scope(user, workspaceId, "consumer", async (db) => {
      if (!this.ai.planChat)
        throw new DatasetError(
          "AI_NOT_CONFIGURED",
          503,
          "Configure Guido's answer model.",
        );
      signal.throwIfAborted();
      if (
        this.ai.forWorkspace &&
        (await spendingUsage(db, workspaceId)).remainingMicrousd <
          ROUTING_RESERVE
      )
        throw new DatasetError(
          "AI_SPEND_EXHAUSTED",
          429,
          "Guido stopped before sending a paid request: not enough dollar budget remains to safely cover it.",
        );
      await this.reserveCall(db, workspaceId);
    });
    const plan = relayPlanSchema.parse(
      await this.intelligence(workspaceId).planChat?.(history, signal),
    );
    signal.throwIfAborted();
    await this.authorize(this.db, user, workspaceId, "consumer");
    if (plan.intent === "library" ? !plan.query.trim() : !plan.response.trim())
      throw new DatasetError(
        "INVALID_PLAN",
        502,
        "Guido could not prepare a response. Please try again.",
      );
    return plan;
  }
  async answer(
    user: string,
    input: unknown,
    signal?: AbortSignal,
    options: {
      query?: string;
      preferKeywords?: boolean;
      context?: AnswerContext;
      references?: Array<Pick<AnswerSource, "postId" | "revisionId">>;
    } = {},
  ): Promise<DatasetAnswer> {
    const data = answerRequestSchema.parse(input);
    const query = options.query?.slice(0, 500) || data.question;
    const references = options.references?.slice(0, 5);
    if ((options.context?.conversation?.length ?? 0) > 6000)
      throw new DatasetError(
        "INVALID_CHAT_CONTEXT",
        400,
        "Conversation context is too long.",
      );
    const abort = AbortSignal.any([
      signal ?? new AbortController().signal,
      AbortSignal.timeout(45000),
    ]);
    abort.throwIfAborted();
    const empty = (): DatasetAnswer => ({
      status: "insufficient_evidence",
      statements: [],
      sources: [],
      model: null,
      promptVersion: null,
      usage: null,
    });
    const prepared = await this.scope(
      user,
      data.workspaceId,
      "consumer",
      async (db) => {
        const rows = await db.query(
          `WITH eligible AS (${generationEligibleSql}) SELECT e.*,to_tsvector('simple',coalesce(e.observed->>'author','')||' '||coalesce(e.observed->>'handle','')||' '||coalesce(e.observed->>'body','')||' '||e.patterns::text) @@ plainto_tsquery('simple',$3) AS keyword_match FROM eligible e
         WHERE e.workspace_id=$1 AND e.observed->>'platform'=$2
         AND ($5::uuid[] IS NULL OR e.id=ANY($5::uuid[]))
         AND ($4::boolean OR to_tsvector('simple',coalesce(e.observed->>'author','')||' '||coalesce(e.observed->>'handle','')||' '||coalesce(e.observed->>'body','')||' '||e.patterns::text) @@ plainto_tsquery('simple',$3))
         ORDER BY keyword_match DESC,ts_rank(to_tsvector('simple',coalesce(e.observed->>'author','')||' '||coalesce(e.observed->>'handle','')||' '||coalesce(e.observed->>'body','')||' '||e.patterns::text),plainto_tsquery('simple',$3)) DESC,e.id LIMIT 5`,
          [
            data.workspaceId,
            data.platform,
            query,
            data.mode === "hybrid" || !!references,
            references?.map((source) => source.postId) ?? null,
          ],
        );
        if (
          references?.some(
            (source) =>
              !rows.some(
                (row) =>
                  row.id === source.postId &&
                  row.revision_id === source.revisionId,
              ),
          )
        )
          throw new DatasetError(
            "ANSWER_STALE",
            409,
            "The previous sources changed. Ask for fresh sources.",
          );
        if (!rows.length) return null;
        if (!this.ai.answer)
          throw new DatasetError(
            "AI_NOT_CONFIGURED",
            503,
            "Configure a dataset answer model to ask Guido.",
          );
        abort.throwIfAborted();
        await this.reserveCall(db, data.workspaceId);
        const [workspace] = await db.query(
          "SELECT epoch FROM dataset_workspaces WHERE id=$1",
          [data.workspaceId],
        );
        return { rows, epoch: Number(workspace.epoch) };
      },
    );
    if (!prepared) return empty();
    const semantic =
      data.mode === "hybrid" &&
      !references &&
      (!options.preferKeywords ||
        !prepared.rows.some((row) => row.keyword_match));
    let rows =
      options.preferKeywords && !semantic && !references
        ? prepared.rows.filter((row) => row.keyword_match)
        : prepared.rows;
    if (semantic) {
      const embedding = await this.intelligence(data.workspaceId).embed(
        query,
        abort,
      );
      if (embedding.model !== this.embeddingModel)
        throw new DatasetError(
          "INVALID_VECTOR",
          422,
          "Query embedding model does not match the index.",
        );
      rows = await this.scope(user, data.workspaceId, "consumer", async (db) =>
        (
          await rankGenerationExamples(db, {
            workspaceId: data.workspaceId,
            platform: data.platform,
            query,
            vector: embedding.vector,
            embeddingModel: this.embeddingModel,
          })
        )
          .slice(0, 5)
          .map(({ row }) => row),
      );
    }
    if (!rows.length) return empty();
    const stale = () =>
      new DatasetError(
        "ANSWER_STALE",
        409,
        "The dataset changed while Guido was answering. Ask again to use the current sources.",
        true,
      );
    const snapshot = await this.scope(
      user,
      data.workspaceId,
      "consumer",
      async (db) => {
        const [workspace] = await db.query(
          "SELECT epoch FROM dataset_workspaces WHERE id=$1",
          [data.workspaceId],
        );
        if (Number(workspace.epoch) !== prepared.epoch) throw stale();
        const current = await loadGenerationExamples(db, {
          workspaceId: data.workspaceId,
          platform: data.platform,
          postIds: rows.map((row) => String(row.id)),
        });
        if (
          current.length !== rows.length ||
          rows.some(
            (row) =>
              !current.some(
                (c) => c.id === row.id && c.revision_id === row.revision_id,
              ),
          )
        )
          throw stale();
        abort.throwIfAborted();
        if (semantic) await this.reserveCall(db, data.workspaceId);
        return current;
      },
    );
    const sources: AnswerSource[] = rows.map((row, index) => {
      const observed = row.observed as Observation;
      return {
        sourceId: `S${index + 1}`,
        postId: String(row.id),
        revisionId: String(row.revision_id),
        platform: data.platform,
        author: observed.author ?? null,
        body: (observed.body ?? "").slice(0, 4000),
        truncated: (observed.body?.length ?? 0) > 4000,
      };
    });
    abort.throwIfAborted();
    const result = await this.intelligence(data.workspaceId).answer?.(
      data.question,
      sources,
      abort,
      options.context,
    );
    abort.throwIfAborted();
    const parsed = answerDraftSchema.safeParse(result?.value);
    if (
      !result ||
      !parsed.success ||
      (parsed.data.status === "answered") !==
        parsed.data.statements.length > 0 ||
      parsed.data.statements.some((statement) =>
        statement.sourceIds.some(
          (sourceId) => !sources.some((source) => source.sourceId === sourceId),
        ),
      )
    )
      throw new DatasetError(
        "INVALID_ANSWER",
        502,
        "Guido returned an answer without valid source citations.",
      );
    return this.scope(user, data.workspaceId, "consumer", async (db) => {
      const [workspace] = await db.query(
        "SELECT epoch FROM dataset_workspaces WHERE id=$1",
        [data.workspaceId],
      );
      const current = await loadGenerationExamples(db, {
        workspaceId: data.workspaceId,
        platform: data.platform,
        postIds: sources.map((source) => source.postId),
      });
      if (
        Number(workspace.epoch) !== prepared.epoch ||
        current.length !== snapshot.length ||
        snapshot.some(
          (row) =>
            !current.some(
              (c) =>
                c.id === row.id &&
                c.revision_id === row.revision_id &&
                JSON.stringify(c.source_permissions) ===
                  JSON.stringify(row.source_permissions),
            ),
        )
      )
        throw stale();
      return {
        ...parsed.data,
        sources: sources.filter((source) =>
          parsed.data.statements.some((statement) =>
            statement.sourceIds.includes(source.sourceId),
          ),
        ),
        model: result.model,
        promptVersion: result.promptVersion,
        usage: result.usage,
      };
    });
  }
  async readAnswer(
    user: string,
    workspaceId: string,
    answer: DatasetAnswer,
  ): Promise<DatasetAnswer> {
    return this.readScope(user, workspaceId, "consumer", async (db) => {
      const rows = await db.query(
        `WITH eligible AS (${generationEligibleSql}) SELECT * FROM eligible WHERE workspace_id=$1 AND id=ANY($2::uuid[])`,
        [workspaceId, answer.sources.map((s) => s.postId)],
      );
      if (
        answer.sources.some(
          (source) =>
            !rows.some(
              (row) =>
                row.id === source.postId &&
                row.revision_id === source.revisionId,
            ),
        )
      )
        throw new DatasetError(
          "ANSWER_STALE",
          409,
          "The sources for this answer are no longer available.",
        );
      return {
        ...answer,
        sources: answer.sources.map((source) => {
          const row = rows.find((row) => row.id === source.postId);
          if (!row)
            throw new DatasetError("ANSWER_STALE", 409, "Source unavailable.");
          const observed = row.observed as Observation;
          return {
            ...source,
            author: observed.author ?? null,
            body: (observed.body ?? "").slice(0, 4000),
            truncated: (observed.body?.length ?? 0) > 4000,
          };
        }),
      };
    });
  }
  async candidates(db: Database, workspace: string, filters: Filters) {
    return db.query(
      `WITH eligible AS (${eligibleSql}) SELECT * FROM eligible WHERE workspace_id=$1 AND ($2::text IS NULL OR observed->>'platform'=$2) AND ($3::text IS NULL OR patterns->>'topic'=$3) AND ($4::text IS NULL OR patterns->>'audience'=$4) AND ($5::text IS NULL OR patterns->>'hook'=$5) AND ($6::text IS NULL OR patterns->>'format'=$6) ORDER BY id LIMIT 10000`,
      [
        workspace,
        filters.platform ?? null,
        filters.topic ?? null,
        filters.audience ?? null,
        filters.hook ?? null,
        filters.format ?? null,
      ],
    );
  }
  async search(user: string, input: unknown) {
    const data = searchSchema.parse(input);
    await this.authorize(this.db, user, data.workspaceId, "consumer");
    let vector: number[] | undefined;
    if (data.mode !== "keyword") {
      await this.scope(user, data.workspaceId, "consumer", (db) =>
        this.reserveCall(db, data.workspaceId),
      );
      vector = (await this.intelligence(data.workspaceId).embed(data.query))
        .vector;
    }
    return this.scope(user, data.workspaceId, "consumer", async (db) => {
      const filterParams = [
        data.workspaceId,
        data.filters.platform ?? null,
        data.filters.topic ?? null,
        data.filters.audience ?? null,
        data.filters.hook ?? null,
        data.filters.format ?? null,
      ];
      const base = `WITH eligible AS (${eligibleSql}) SELECT e.*,ts_rank(to_tsvector('simple',coalesce(e.observed->>'author','')||' '||coalesce(e.observed->>'handle','')||' '||coalesce(e.observed->>'body','')||' '||e.patterns::text),plainto_tsquery('simple',$7)) AS keyword_rank FROM eligible e WHERE e.workspace_id=$1 AND ($2::text IS NULL OR e.observed->>'platform'=$2) AND ($3::text IS NULL OR e.patterns->>'topic'=$3) AND ($4::text IS NULL OR e.patterns->>'audience'=$4) AND ($5::text IS NULL OR e.patterns->>'hook'=$5) AND ($6::text IS NULL OR e.patterns->>'format'=$6)`;
      const keyword =
        data.mode === "semantic"
          ? []
          : await db.query(
              `${base} AND ($7='' OR to_tsvector('simple',coalesce(e.observed->>'author','')||' '||coalesce(e.observed->>'handle','')||' '||coalesce(e.observed->>'body','')||' '||e.patterns::text) @@ plainto_tsquery('simple',$7)) ORDER BY keyword_rank DESC,e.id LIMIT 100`,
              [...filterParams, data.query],
            );
      const semantic = vector
        ? await db.query(
            `${base} AND EXISTS (SELECT 1 FROM dataset_embeddings b WHERE b.revision_id=e.revision_id AND b.workspace_id=e.workspace_id AND b.model=$8 AND vector_dims(b.vector)=$10) ORDER BY (SELECT b.vector <=> $9::vector FROM dataset_embeddings b WHERE b.revision_id=e.revision_id AND b.workspace_id=e.workspace_id AND b.model=$8) ASC,e.id LIMIT 100`,
            [
              ...filterParams,
              data.query,
              this.embeddingModel,
              JSON.stringify(vector),
              vector.length,
            ],
          )
        : [];
      const scores = new Map<string, { row: Row; score: number }>();
      for (const rows of [keyword, semantic])
        rows.forEach((row, rank) => {
          const previous = scores.get(row.id as string);
          scores.set(row.id as string, {
            row,
            score: (previous?.score ?? 0) + 1 / (60 + rank + 1),
          });
        });
      const ranked = [...scores.values()]
        .sort(
          (a, b) =>
            b.score - a.score ||
            String(a.row.id).localeCompare(String(b.row.id)),
        )
        .map(({ row, score }) => ({
          ...row,
          id: row.id as string,
          revision_id: row.revision_id as string,
          observed: row.observed as Observation,
          author: (row.observed as Observation).author,
          score,
          keywordRank: Number(row.keyword_rank ?? 0),
        }));
      return {
        items: diversify(ranked, data.limit),
        diversity: { maxPerAuthor: 2, maxPerCanonical: 1 },
        indexingModel: this.embeddingModel,
      };
    });
  }
  async createExport(
    user: string,
    input: { workspaceId: string; format: "csv" | "jsonl"; filters: Filters },
    key: string,
  ) {
    return this.scope(user, input.workspaceId, "consumer", (db) =>
      this.once(db, user, input.workspaceId, "export", key, input, async () => {
        const rows = await this.candidates(
          db,
          input.workspaceId,
          input.filters,
        );
        if (rows.length === 10000)
          throw new DatasetError(
            "EXPORT_TOO_LARGE",
            422,
            "Narrow filters to fewer than 10,000 records.",
          );
        const [w] = await db.query(
          "SELECT epoch FROM dataset_workspaces WHERE id=$1",
          [input.workspaceId],
        );
        const [out] = await db.query(
          "INSERT INTO dataset_exports(workspace_id,requester_id,format,filters,epoch,items,expires_at) VALUES($1,$2,$3,$4::jsonb,$5,$6::jsonb,now()+interval '24 hours') RETURNING id,status",
          [
            input.workspaceId,
            user,
            input.format,
            JSON.stringify(input.filters),
            w.epoch,
            JSON.stringify(
              rows.map((r) => ({ id: r.id, revisionId: r.revision_id })),
            ),
          ],
        );
        await enqueue(
          db,
          input.workspaceId,
          out.id as string,
          "export",
          null,
          1,
        );
        return out;
      }),
    );
  }
  async exportRecords(
    db: Database,
    workspace: string,
    refs: Array<{ id: string; revisionId: string }>,
  ) {
    const rows = await db.query(
      `WITH eligible AS (${eligibleSql}) SELECT * FROM eligible WHERE workspace_id=$1 AND id=ANY($2::uuid[])`,
      [workspace, refs.map((r) => r.id)],
    );
    if (
      rows.length !== refs.length ||
      rows.some(
        (r) =>
          !refs.some(
            (ref) => ref.id === r.id && ref.revisionId === r.revision_id,
          ),
      )
    )
      throw new DatasetError(
        "EXPORT_STALE",
        409,
        "Dataset changed. Create a new export.",
      );
    const generatedAt = new Date().toISOString();
    return Promise.all(
      rows.map(async (r) => ({
        schemaVersion: 1,
        generatedAt,
        workspaceId: workspace,
        postId: r.id,
        revisionId: r.revision_id,
        ...(r.observed as Observation),
        engagementObservations: await db.query(
          "SELECT metrics,observed_at FROM dataset_evidence WHERE workspace_id=$1 AND post_id=$2",
          [workspace, r.id],
        ),
        creativePatterns: r.patterns,
        modelVersions: r.model_versions,
        provenance: await db.query(
          "SELECT recording_id,frames FROM dataset_evidence WHERE workspace_id=$1 AND post_id=$2",
          [workspace, r.id],
        ),
      })),
    );
  }
  async stream(
    user: string,
    kind: "evidence" | "export",
    id: string,
    rangeHeader: string | null,
    frameId?: string,
  ) {
    const [resource] = await this.db.query(
      kind === "evidence"
        ? "SELECT * FROM dataset_recordings WHERE id=$1 AND deleted_at IS NULL"
        : "SELECT * FROM dataset_exports WHERE id=$1",
      [id],
    );
    if (!resource)
      throw new DatasetError("NOT_FOUND", 404, "Resource not found.");
    const workspace = resource.workspace_id as string;
    const role = await this.authorize(
      this.db,
      user,
      workspace,
      kind === "evidence" ? "curator" : "consumer",
    );
    if (
      kind === "evidence" &&
      (resource.permissions as Recording["permissions"]).internalReview !==
        "allowed"
    )
      throw new DatasetError("EVIDENCE_REVOKED", 404, "Evidence unavailable.");
    if (
      kind === "export" &&
      resource.requester_id !== user &&
      role !== "administrator"
    )
      throw new DatasetError("NOT_FOUND", 404, "Resource not found.");
    const [w] = await this.db.query(
      "SELECT epoch FROM dataset_workspaces WHERE id=$1",
      [workspace],
    );
    if (kind === "export") {
      if (
        resource.status !== "ready" ||
        Number(resource.epoch) !== Number(w.epoch) ||
        new Date(resource.expires_at as string).getTime() <= Date.now()
      )
        throw new DatasetError(
          "EXPORT_STALE",
          409,
          "Export is not ready, expired or stale. Regenerate it.",
        );
      await this.exportRecords(
        this.db,
        workspace,
        resource.items as Array<{ id: string; revisionId: string }>,
      );
    }
    let key = resource.object_key as string;
    if (frameId) {
      const f = (resource.frames as Recording["frames"]).find(
        (f) => f.id === frameId,
      );
      if (!f) throw new DatasetError("NOT_FOUND", 404, "Frame not found.");
      key = f.key;
    }
    const size = await this.storage.size(key),
      range = parseRange(rangeHeader, size);
    const reader = (await this.storage.stream(key, range)).getReader();
    const db = this.db;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const [live] = await db.query(
            "SELECT w.epoch,m.enabled FROM dataset_workspaces w JOIN dataset_memberships m ON m.workspace_id=w.id WHERE w.id=$1 AND m.user_id=$2 AND w.enabled",
            [workspace, user],
          );
          if (!live?.enabled || Number(live.epoch) !== Number(w.epoch))
            throw new Error("Access changed during streaming");
          const part = await reader.read();
          if (part.done) controller.close();
          else controller.enqueue(part.value);
        } catch (error) {
          await reader.cancel();
          controller.error(error);
        }
      },
      async cancel() {
        await reader.cancel();
      },
    });
    const type =
      kind === "export"
        ? resource.format === "csv"
          ? "text/csv; charset=utf-8"
          : "application/x-ndjson"
        : frameId
          ? "image/jpeg"
          : (resource.media_type as string);
    return { body, size, range, type };
  }
  async remove(user: string, kind: "recordings" | "posts", id: string) {
    const table =
      kind === "recordings" ? "dataset_recordings" : "dataset_posts";
    const [r] = await this.db.query(
      `SELECT workspace_id FROM ${table} WHERE id=$1`,
      [id],
    );
    if (!r) throw new DatasetError("NOT_FOUND", 404, "Resource not found.");
    return this.scope(
      user,
      r.workspace_id as string,
      "administrator",
      async (db) => {
        await db.query(
          `UPDATE ${table} SET deleted_at=coalesce(deleted_at,now()) WHERE id=$1`,
          [id],
        );
        if (kind === "recordings") {
          await db.query(
            "UPDATE dataset_recordings SET generation=generation+1,cancelled=true WHERE id=$1",
            [id],
          );
          await db.query(
            "UPDATE dataset_jobs SET status='cancelled',lease_token=NULL WHERE recording_id=$1 AND status IN ('pending','processing')",
            [id],
          );
          await db.query(
            "UPDATE dataset_posts SET suspended=true WHERE id IN (SELECT post_id FROM dataset_evidence WHERE recording_id=$1)",
            [id],
          );
        }
        await bump(db, r.workspace_id as string);
        return enqueue(db, r.workspace_id as string, id, "delete", null, 1, {
          kind,
        });
      },
    );
  }
}
export { csv };
