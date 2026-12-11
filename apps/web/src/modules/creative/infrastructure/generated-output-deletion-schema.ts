import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { identityAuditEvents } from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";
import {
  creativeGenerationReceipts,
  creativeJobs,
  creativeMedia,
} from "./schema";
export const creativeGeneratedOutputDeletions = pgTable(
  "creative_generated_output_deletions",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    mediaId: uuid("media_id").notNull(),
    sourceJobId: uuid("source_job_id").notNull(),
    sourceMediaVersion: integer("source_media_version").notNull(),
    archivedMediaVersion: integer("archived_media_version").notNull(),
    requestedBy: uuid("requested_by").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    captureReceiptId: uuid("capture_receipt_id").notNull(),
    auditId: uuid("audit_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({
      name: "creative_generated_output_deletions_pkey",
      columns: [t.id],
    }),
    unique("creative_output_deletion_workspace_id_uq").on(t.workspaceId, t.id),
    unique("creative_output_deletion_media_uq").on(t.workspaceId, t.mediaId),
    unique("creative_output_deletion_job_uq").on(t.workspaceId, t.sourceJobId),
    unique("creative_output_deletion_request_uq").on(
      t.workspaceId,
      t.idempotencyKey,
    ),
    unique("creative_output_deletion_audit_uq").on(t.auditId),
    check(
      "creative_output_deletion_versions_check",
      sql`source_media_version > 0 AND source_media_version < 2147483646 AND archived_media_version=source_media_version+1`,
    ),
    check(
      "creative_output_deletion_request_check",
      sql`length(btrim(idempotency_key)) BETWEEN 8 AND 200 AND length(idempotency_key)<=200 AND request_hash ~ '^[0-9a-f]{64}$'`,
    ),
    foreignKey({
      name: "creative_output_deletion_media_fk",
      columns: [t.workspaceId, t.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "creative_output_deletion_job_fk",
      columns: [t.workspaceId, t.sourceJobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "creative_output_deletion_capture_fk",
      columns: [t.workspaceId, t.sourceJobId, t.captureReceiptId],
      foreignColumns: [
        creativeGenerationReceipts.workspaceId,
        creativeGenerationReceipts.jobId,
        creativeGenerationReceipts.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "creative_output_deletion_requester_fk",
      columns: [t.requestedBy],
      foreignColumns: [users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "creative_output_deletion_audit_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    }).onDelete("restrict"),
  ],
);
