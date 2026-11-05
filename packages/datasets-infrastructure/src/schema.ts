import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

const time = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const identity = () => uuid("id").defaultRandom().primaryKey();
export const workspaces = pgTable("dataset_workspaces", {
  id: identity(),
  name: text("name").notNull(),
  enabled: boolean("enabled").default(true).notNull(),
  epoch: integer("epoch").default(0).notNull(),
  createdAt: time(),
});
export const memberships = pgTable(
  "dataset_memberships",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    userId: text("user_id").notNull(),
    role: text("role").notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    version: integer("version").default(1).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    check(
      "dataset_role",
      sql`${t.role} in ('consumer','curator','reviewer','administrator')`,
    ),
  ],
);
export const recordings = pgTable(
  "dataset_recordings",
  {
    id: identity(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    uploaderId: text("uploader_id").notNull(),
    filename: text("filename").notNull(),
    mediaType: text("media_type").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    objectKey: text("object_key").notNull(),
    sha256: text("sha256"),
    uploadState: text("upload_state").default("initiated").notNull(),
    metadata: jsonb("metadata").notNull().default({}),
    frames: jsonb("frames").notNull().default([]),
    declaration: text("declaration").notNull(),
    permissions: jsonb("permissions").notNull().default({
      internalReview: "unknown",
      externalModel: "unknown",
      downstreamUse: "unknown",
    }),
    permissionVersion: integer("permission_version").default(1).notNull(),
    generation: integer("generation").default(1).notNull(),
    cancelled: boolean("cancelled").default(false).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: time(),
  },
  (t) => [
    unique().on(t.workspaceId, t.id),
    index().on(t.workspaceId, t.createdAt, t.id),
    check("dataset_positive_bytes", sql`${t.bytes} > 0`),
  ],
);
export const jobs = pgTable(
  "dataset_jobs",
  {
    id: identity(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    recordingId: uuid("recording_id"),
    subjectId: uuid("subject_id").notNull(),
    stage: text("stage").notNull(),
    generation: integer("generation").default(1).notNull(),
    manifest: text("manifest").notNull(),
    payload: jsonb("payload").notNull().default({}),
    status: text("status").default("pending").notNull(),
    attempt: integer("attempt").default(0).notNull(),
    availableAt: timestamp("available_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    result: jsonb("result"),
    error: jsonb("error"),
    createdAt: time(),
  },
  (t) => [
    unique().on(t.workspaceId, t.subjectId, t.stage, t.generation, t.manifest),
    index().on(t.status, t.availableAt),
    foreignKey({
      columns: [t.workspaceId, t.recordingId],
      foreignColumns: [recordings.workspaceId, recordings.id],
    }),
    check(
      "dataset_job_status",
      sql`${t.status} in ('pending','processing','succeeded','failed','cancelled')`,
    ),
  ],
);
export const posts = pgTable(
  "dataset_posts",
  {
    id: identity(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    currentRevisionId: uuid("current_revision_id"),
    canonicalId: uuid("canonical_id"),
    suspended: boolean("suspended").default(false).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: time(),
  },
  (t) => [
    unique().on(t.workspaceId, t.id),
    index().on(t.workspaceId, t.createdAt, t.id),
    foreignKey({
      columns: [t.workspaceId, t.canonicalId],
      foreignColumns: [t.workspaceId, t.id],
    }),
  ],
);
export const revisions = pgTable(
  "dataset_revisions",
  {
    id: identity(),
    workspaceId: uuid("workspace_id").notNull(),
    postId: uuid("post_id").notNull(),
    observed: jsonb("observed").notNull(),
    patterns: jsonb("patterns"),
    modelVersions: jsonb("model_versions").notNull().default({}),
    state: text("state").default("needs_review").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: time(),
  },
  (t) => [
    unique().on(t.workspaceId, t.id),
    unique().on(t.workspaceId, t.postId, t.id),
    foreignKey({
      columns: [t.workspaceId, t.postId],
      foreignColumns: [posts.workspaceId, posts.id],
    }),
    check(
      "dataset_review_state",
      sql`${t.state} in ('needs_review','approved','rejected')`,
    ),
  ],
);
export const evidence = pgTable(
  "dataset_evidence",
  {
    id: identity(),
    workspaceId: uuid("workspace_id").notNull(),
    postId: uuid("post_id").notNull(),
    recordingId: uuid("recording_id").notNull(),
    generation: integer("generation").notNull(),
    occurrenceKey: text("occurrence_key").notNull(),
    frames: jsonb("frames").notNull(),
    metrics: jsonb("metrics").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }),
    createdAt: time(),
  },
  (t) => [
    unique().on(t.workspaceId, t.recordingId, t.generation, t.occurrenceKey),
    foreignKey({
      columns: [t.workspaceId, t.postId],
      foreignColumns: [posts.workspaceId, posts.id],
    }),
    foreignKey({
      columns: [t.workspaceId, t.recordingId],
      foreignColumns: [recordings.workspaceId, recordings.id],
    }),
    index().on(t.workspaceId, t.postId),
  ],
);
export const duplicates = pgTable(
  "dataset_duplicates",
  {
    id: identity(),
    workspaceId: uuid("workspace_id").notNull(),
    leftId: uuid("left_id").notNull(),
    rightId: uuid("right_id").notNull(),
    state: text("state").default("open").notNull(),
    reason: text("reason").notNull(),
    createdAt: time(),
  },
  (t) => [
    unique().on(t.workspaceId, t.leftId, t.rightId),
    foreignKey({
      columns: [t.workspaceId, t.leftId],
      foreignColumns: [posts.workspaceId, posts.id],
    }),
    foreignKey({
      columns: [t.workspaceId, t.rightId],
      foreignColumns: [posts.workspaceId, posts.id],
    }),
    check("dataset_duplicate_distinct_ids", sql`${t.leftId} <> ${t.rightId}`),
  ],
);
export const decisions = pgTable("dataset_decisions", {
  id: identity(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id),
  subjectId: uuid("subject_id").notNull(),
  revisionId: uuid("revision_id"),
  actorId: text("actor_id").notNull(),
  action: text("action").notNull(),
  reason: text("reason").notNull(),
  createdAt: time(),
});
export const postAnalyses = pgTable(
  "dataset_post_analyses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    postId: uuid("post_id").notNull(),
    revisionId: uuid("revision_id").notNull(),
    version: integer("version").notNull(),
    payload: jsonb("payload").notNull(),
    origin: text("origin").notNull(),
    actorId: text("actor_id"),
    model: text("model"),
    promptVersion: text("prompt_version"),
    createdAt: time(),
  },
  (t) => [
    unique().on(t.workspaceId, t.postId, t.revisionId, t.version),
    unique().on(t.workspaceId, t.id),
    foreignKey({
      columns: [t.workspaceId, t.postId],
      foreignColumns: [posts.workspaceId, posts.id],
    }),
    foreignKey({
      columns: [t.workspaceId, t.postId, t.revisionId],
      foreignColumns: [revisions.workspaceId, revisions.postId, revisions.id],
    }).onDelete("cascade"),
    check("dataset_analysis_origin", sql`${t.origin} in ('model','human')`),
    index().on(t.workspaceId, t.postId, t.revisionId, t.version),
  ],
);
export const analysisJobs = pgTable(
  "dataset_analysis_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    postId: uuid("post_id").notNull(),
    revisionId: uuid("revision_id").notNull(),
    requesterId: text("requester_id").notNull(),
    status: text("status").default("pending").notNull(),
    attempt: integer("attempt").default(0).notNull(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    error: jsonb("error"),
    createdAt: time(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    unique().on(t.workspaceId, t.postId, t.revisionId),
    foreignKey({
      columns: [t.workspaceId, t.postId],
      foreignColumns: [posts.workspaceId, posts.id],
    }),
    foreignKey({
      columns: [t.workspaceId, t.postId, t.revisionId],
      foreignColumns: [revisions.workspaceId, revisions.postId, revisions.id],
    }).onDelete("cascade"),
    index().on(t.workspaceId, t.status, t.createdAt),
    check(
      "dataset_analysis_job_status",
      sql`${t.status} in ('pending','processing','succeeded','failed','uncertain','cancelled')`,
    ),
  ],
);
const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => "vector",
  toDriver: (v) => JSON.stringify(v),
  fromDriver: (v) => JSON.parse(v),
});
export const analysisEmbeddings = pgTable(
  "dataset_analysis_embeddings",
  {
    workspaceId: uuid("workspace_id").notNull(),
    analysisId: uuid("analysis_id").notNull(),
    model: text("model").notNull(),
    contentHash: text("content_hash").notNull(),
    vector: vector("vector").notNull(),
    createdAt: time(),
  },
  (t) => [
    primaryKey({
      columns: [t.workspaceId, t.analysisId, t.model, t.contentHash],
    }),
    foreignKey({
      columns: [t.workspaceId, t.analysisId],
      foreignColumns: [postAnalyses.workspaceId, postAnalyses.id],
    }).onDelete("cascade"),
  ],
);
export const analysisIndexJobs = pgTable(
  "dataset_analysis_index_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    analysisId: uuid("analysis_id").notNull(),
    model: text("model").notNull(),
    contentHash: text("content_hash").notNull(),
    requesterId: text("requester_id").notNull(),
    status: text("status").default("pending").notNull(),
    attempt: integer("attempt").default(0).notNull(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    error: jsonb("error"),
    createdAt: time(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    unique().on(t.workspaceId, t.analysisId, t.model, t.contentHash),
    foreignKey({
      columns: [t.workspaceId, t.analysisId],
      foreignColumns: [postAnalyses.workspaceId, postAnalyses.id],
    }).onDelete("cascade"),
    index().on(t.workspaceId, t.status, t.createdAt),
    check(
      "dataset_analysis_index_job_status",
      sql`${t.status} in ('pending','processing','succeeded','failed','uncertain','cancelled')`,
    ),
  ],
);
export const embeddings = pgTable(
  "dataset_embeddings",
  {
    workspaceId: uuid("workspace_id").notNull(),
    revisionId: uuid("revision_id").notNull(),
    model: text("model").notNull(),
    contentHash: text("content_hash").notNull(),
    vector: vector("vector").notNull(),
    createdAt: time(),
  },
  (t) => [
    primaryKey({ columns: [t.revisionId, t.model] }),
    foreignKey({
      columns: [t.workspaceId, t.revisionId],
      foreignColumns: [revisions.workspaceId, revisions.id],
    }),
  ],
);
export const exportsTable = pgTable(
  "dataset_exports",
  {
    id: identity(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    requesterId: text("requester_id").notNull(),
    format: text("format").notNull(),
    filters: jsonb("filters").notNull(),
    epoch: integer("epoch").notNull(),
    status: text("status").default("pending").notNull(),
    items: jsonb("items").notNull().default([]),
    objectKey: text("object_key"),
    createdAt: time(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index().on(t.workspaceId, t.createdAt)],
);
export const idempotency = pgTable(
  "dataset_idempotency",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    actorId: text("actor_id").notNull(),
    operation: text("operation").notNull(),
    key: text("key").notNull(),
    digest: text("digest").notNull(),
    response: jsonb("response").notNull(),
    createdAt: time(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.actorId, t.operation, t.key] }),
  ],
);
export const pricingValidation = pgTable(
  "dataset_pricing_validation",
  {
    policy: text("policy").primaryKey(),
    status: text("status").default("unverified").notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    fingerprint: text("fingerprint"),
    evidence: jsonb("evidence"),
    lastError: text("last_error"),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
  },
  (t) => [
    check(
      "dataset_pricing_validation_status",
      sql`${t.status} IN ('unverified','verified','unavailable','review_required')`,
    ),
  ],
);
export const spending = pgTable(
  "dataset_spending",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspaces.id),
    limitMicrousd: bigint("limit_microusd", { mode: "number" }).notNull(),
    committedMicrousd: bigint("committed_microusd", { mode: "number" })
      .default(0)
      .notNull(),
    createdAt: time(),
  },
  (t) => [
    check(
      "dataset_spending_bounded",
      sql`${t.limitMicrousd} >= 0 AND ${t.committedMicrousd} >= 0 AND ${t.committedMicrousd} <= ${t.limitMicrousd}`,
    ),
  ],
);
export const spendingRequests = pgTable(
  "dataset_spending_requests",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => spending.workspaceId),
    reservedMicrousd: bigint("reserved_microusd", { mode: "number" }).notNull(),
    chargedMicrousd: bigint("charged_microusd", { mode: "number" }),
    createdAt: time(),
  },
  (t) => [
    check(
      "dataset_spending_request_bounded",
      sql`${t.reservedMicrousd} > 0 AND (${t.chargedMicrousd} IS NULL OR (${t.chargedMicrousd} >= 0 AND ${t.chargedMicrousd} <= ${t.reservedMicrousd}))`,
    ),
  ],
);
export const budget = pgTable(
  "dataset_budget",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspaces.id),
    calls: integer("calls").default(0).notNull(),
    limit: integer("call_limit").notNull(),
  },
  (t) => [
    check("dataset_budget_positive", sql`${t.limit} >= 0 and ${t.calls} >= 0`),
  ],
);
