import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { identityWorkspaces } from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";
import type {
  Brief,
  Context,
  GenerationFingerprint,
  Prospect,
  ValidationIdentity,
  ValidationResult,
} from "../domain/model";

const base = () => ({
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => identityWorkspaces.id),
  actorId: uuid("actor_id")
    .notNull()
    .references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
const version = () => integer("version").notNull().default(1);
export const outboundBriefs = pgTable(
  "outbound_briefs",
  { ...base(), version: version() },
  (t) => [
    unique("outbound_briefs_ws_id").on(t.workspaceId, t.id),
    check("outbound_briefs_version", sql`${t.version} > 0`),
  ],
);
export const outboundBriefRevisions = pgTable(
  "outbound_brief_revisions",
  {
    ...base(),
    briefId: uuid("brief_id").notNull(),
    version: version(),
    snapshot: jsonb("snapshot").$type<Brief>().notNull(),
  },
  (t) => [
    unique("outbound_brief_revisions_ws_id").on(t.workspaceId, t.id),
    unique("outbound_brief_revisions_version").on(
      t.workspaceId,
      t.briefId,
      t.version,
    ),
    foreignKey({
      columns: [t.workspaceId, t.briefId],
      foreignColumns: [outboundBriefs.workspaceId, outboundBriefs.id],
    }).onDelete("cascade"),
  ],
);
export const outboundProspects = pgTable(
  "outbound_prospects",
  { ...base(), version: version() },
  (t) => [
    unique("outbound_prospects_ws_id").on(t.workspaceId, t.id),
    check("outbound_prospects_version", sql`${t.version}>0`),
  ],
);
export const outboundProspectRevisions = pgTable(
  "outbound_prospect_revisions",
  {
    ...base(),
    prospectId: uuid("prospect_id").notNull(),
    version: version(),
    snapshot: jsonb("snapshot").$type<Prospect>().notNull(),
  },
  (t) => [
    unique("outbound_prospect_revisions_ws_id").on(t.workspaceId, t.id),
    unique("outbound_prospect_revisions_parent_id").on(
      t.workspaceId,
      t.prospectId,
      t.id,
    ),
    unique("outbound_prospect_revisions_version").on(
      t.workspaceId,
      t.prospectId,
      t.version,
    ),
    foreignKey({
      columns: [t.workspaceId, t.prospectId],
      foreignColumns: [outboundProspects.workspaceId, outboundProspects.id],
    }).onDelete("cascade"),
  ],
);
export const outboundContexts = pgTable(
  "outbound_contexts",
  {
    ...base(),
    prospectId: uuid("prospect_id").notNull(),
    prospectRevisionId: uuid("prospect_revision_id").notNull(),
    briefRevisionId: uuid("brief_revision_id").notNull(),
    snapshot: jsonb("snapshot").$type<Context>().notNull(),
    digest: text("digest").notNull(),
    reviewVersion: version(),
    status: text("status").notNull().default("pending"),
    confirmedReviewVersion: integer("confirmed_review_version"),
  },
  (t) => [
    unique("outbound_contexts_ws_id").on(t.workspaceId, t.id),
    unique("outbound_contexts_prospect_id").on(
      t.workspaceId,
      t.prospectId,
      t.id,
    ),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.prospectRevisionId],
      foreignColumns: [
        outboundProspectRevisions.workspaceId,
        outboundProspectRevisions.prospectId,
        outboundProspectRevisions.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.workspaceId, t.briefRevisionId],
      foreignColumns: [
        outboundBriefRevisions.workspaceId,
        outboundBriefRevisions.id,
      ],
    }),
    check(
      "outbound_context_status",
      sql`${t.status} in ('pending','clear','blocked','unavailable','incomplete')`,
    ),
    check(
      "outbound_context_confirmation",
      sql`${t.confirmedReviewVersion} is null or (${t.status}='clear' and ${t.confirmedReviewVersion}=${t.reviewVersion})`,
    ),
  ],
);
export const outboundDrafts = pgTable(
  "outbound_draft_sets",
  {
    ...base(),
    prospectId: uuid("prospect_id").notNull(),
    contextId: uuid("context_id").notNull(),
    mode: text("mode").notNull(),
    version: version(),
    contextEpoch: integer("context_epoch").notNull().default(1),
  },
  (t) => [
    unique("outbound_drafts_ws_id").on(t.workspaceId, t.id),
    unique("outbound_drafts_prospect_id").on(t.workspaceId, t.prospectId, t.id),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.contextId],
      foreignColumns: [
        outboundContexts.workspaceId,
        outboundContexts.prospectId,
        outboundContexts.id,
      ],
    }).onDelete("cascade"),
    check(
      "outbound_draft_mode",
      sql`${t.mode} in ('connection_request','existing_connection')`,
    ),
    check(
      "outbound_draft_version",
      sql`${t.version}>0 and ${t.contextEpoch}>0`,
    ),
  ],
);
export const outboundCandidates = pgTable(
  "outbound_candidates",
  {
    ...base(),
    draftId: uuid("draft_id").notNull(),
    slot: text("slot").notNull(),
  },
  (t) => [
    unique("outbound_candidates_ws_id").on(t.workspaceId, t.id),
    unique("outbound_candidates_slot_id").on(
      t.workspaceId,
      t.draftId,
      t.slot,
      t.id,
    ),
    foreignKey({
      columns: [t.workspaceId, t.draftId],
      foreignColumns: [outboundDrafts.workspaceId, outboundDrafts.id],
    }).onDelete("cascade"),
    check(
      "outbound_candidate_slot",
      sql`${t.slot} in ('note','initial','follow_up_1','follow_up_2')`,
    ),
  ],
);
export const outboundTextRevisions = pgTable(
  "outbound_message_revisions",
  {
    ...base(),
    draftId: uuid("draft_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    slot: text("slot").notNull(),
    text: text("text").notNull(),
    codePointCount: integer("code_point_count").notNull(),
    provenance: text("provenance").notNull(),
  },
  (t) => [
    unique("outbound_text_ws_id").on(t.workspaceId, t.id),
    unique("outbound_text_slot_id").on(t.workspaceId, t.draftId, t.slot, t.id),
    foreignKey({
      columns: [t.workspaceId, t.draftId, t.slot, t.candidateId],
      foreignColumns: [
        outboundCandidates.workspaceId,
        outboundCandidates.draftId,
        outboundCandidates.slot,
        outboundCandidates.id,
      ],
    }).onDelete("cascade"),
    check(
      "outbound_text_storage",
      sql`${t.codePointCount}=char_length(${t.text}) and ${t.codePointCount}<=10000 and position(chr(13) in ${t.text})=0`,
    ),
    check(
      "outbound_text_provenance",
      sql`${t.provenance} in ('edited','generated')`,
    ),
  ],
);
export const outboundSelections = pgTable(
  "outbound_selections",
  {
    ...base(),
    draftId: uuid("draft_id").notNull(),
    slot: text("slot").notNull(),
    revisionId: uuid("revision_id").notNull(),
  },
  (t) => [
    unique("outbound_selections_ws_id").on(t.workspaceId, t.id),
    unique("outbound_selection_slot").on(t.workspaceId, t.draftId, t.slot),
    foreignKey({
      columns: [t.workspaceId, t.draftId, t.slot, t.revisionId],
      foreignColumns: [
        outboundTextRevisions.workspaceId,
        outboundTextRevisions.draftId,
        outboundTextRevisions.slot,
        outboundTextRevisions.id,
      ],
    }).onDelete("cascade"),
  ],
);
export const outboundValidations = pgTable(
  "outbound_validations",
  {
    ...base(),
    prospectId: uuid("prospect_id").notNull(),
    draftId: uuid("draft_id"),
    contextId: uuid("context_id").notNull(),
    slot: text("slot"),
    revisionId: uuid("revision_id"),
    identityDigest: text("identity_digest").notNull(),
    identity: jsonb("identity")
      .$type<
        | ValidationIdentity
        | { contextId: string; digest: string; reviewerVersion: string }
      >()
      .notNull(),
    cycle: integer("cycle").notNull().default(1),
    status: text("status").notNull().default("pending"),
    result: jsonb("result").$type<ValidationResult>(),
  },
  (t) => [
    unique("outbound_validations_ws_id").on(t.workspaceId, t.id),
    unique("outbound_validation_exact_text").on(
      t.workspaceId,
      t.draftId,
      t.slot,
      t.revisionId,
      t.contextId,
      t.id,
    ),
    foreignKey({
      columns: [t.workspaceId, t.draftId, t.slot, t.revisionId],
      foreignColumns: [
        outboundTextRevisions.workspaceId,
        outboundTextRevisions.draftId,
        outboundTextRevisions.slot,
        outboundTextRevisions.id,
      ],
    }).onDelete("cascade"),
    check(
      "outbound_validation_text_scope",
      sql`(${t.draftId} is null and ${t.slot} is null and ${t.revisionId} is null) or (${t.draftId} is not null and ${t.slot} is not null and ${t.revisionId} is not null)`,
    ),
    unique("outbound_validations_context_id").on(
      t.workspaceId,
      t.contextId,
      t.id,
    ),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.draftId],
      foreignColumns: [
        outboundDrafts.workspaceId,
        outboundDrafts.prospectId,
        outboundDrafts.id,
      ],
    }).onDelete("cascade"),
    unique("outbound_validation_identity").on(t.workspaceId, t.identityDigest),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.contextId],
      foreignColumns: [
        outboundContexts.workspaceId,
        outboundContexts.prospectId,
        outboundContexts.id,
      ],
    }).onDelete("cascade"),
    check(
      "outbound_validation_status",
      sql`${t.status} in ('pending','pass','block','unavailable')`,
    ),
  ],
);
export const outboundAcceptances = pgTable(
  "outbound_acceptances",
  {
    ...base(),
    prospectId: uuid("prospect_id").notNull(),
    draftId: uuid("draft_id").notNull(),
    slot: text("slot").notNull(),
    revisionId: uuid("revision_id").notNull(),
    contextId: uuid("context_id").notNull(),
    validationId: uuid("validation_id").notNull(),
    identity: jsonb("identity").$type<ValidationIdentity>().notNull(),
    active: boolean("active").notNull().default(true),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    acknowledgedWarningIds: jsonb("acknowledged_warning_ids")
      .$type<string[]>()
      .notNull(),
  },
  (t) => [
    unique("outbound_acceptances_ws_id").on(t.workspaceId, t.id),
    uniqueIndex("outbound_active_acceptance")
      .on(t.workspaceId, t.draftId, t.slot)
      .where(sql`${t.active}`),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.draftId],
      foreignColumns: [
        outboundDrafts.workspaceId,
        outboundDrafts.prospectId,
        outboundDrafts.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.workspaceId, t.draftId, t.slot, t.revisionId],
      foreignColumns: [
        outboundTextRevisions.workspaceId,
        outboundTextRevisions.draftId,
        outboundTextRevisions.slot,
        outboundTextRevisions.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.contextId],
      foreignColumns: [
        outboundContexts.workspaceId,
        outboundContexts.prospectId,
        outboundContexts.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      columns: [
        t.workspaceId,
        t.draftId,
        t.slot,
        t.revisionId,
        t.contextId,
        t.validationId,
      ],
      foreignColumns: [
        outboundValidations.workspaceId,
        outboundValidations.draftId,
        outboundValidations.slot,
        outboundValidations.revisionId,
        outboundValidations.contextId,
        outboundValidations.id,
      ],
    }).onDelete("cascade"),
  ],
);
export const outboundJobs = pgTable(
  "outbound_jobs",
  {
    ...base(),
    prospectId: uuid("prospect_id").notNull(),
    draftId: uuid("draft_id"),
    requestId: uuid("request_id").notNull(),
    kind: text("kind").notNull(),
    state: text("state").notNull().default("queued"),
    cycle: integer("cycle").notNull().default(1),
    attemptCount: integer("attempt_count").notNull().default(0),
    fence: integer("fence").notNull().default(0),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    deadline: timestamp("deadline", { withTimezone: true }).notNull(),
    availableAt: timestamp("available_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    disposition: text("disposition"),
  },
  (t) => [
    unique("outbound_jobs_ws_id").on(t.workspaceId, t.id),
    unique("outbound_jobs_prospect_id").on(t.workspaceId, t.prospectId, t.id),
    unique("outbound_jobs_request_cycle").on(
      t.workspaceId,
      t.requestId,
      t.cycle,
    ),
    index("outbound_runnable").on(t.state, t.availableAt),
    check(
      "outbound_job_kind",
      sql`${t.kind} in ('generation','context_review','validation')`,
    ),
    check(
      "outbound_job_state",
      sql`${t.state} in ('queued','running','settling','succeeded','blocked','failed','cancelled')`,
    ),
    check(
      "outbound_job_bounds",
      sql`${t.attemptCount} between 0 and 3 and ${t.fence}>=0 and ${t.cycle}>0`,
    ),
  ],
);
export const outboundAttempts = pgTable(
  "outbound_attempts",
  {
    ...base(),
    jobId: uuid("job_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    fence: integer("fence").notNull(),
    attemptKey: uuid("attempt_key").notNull(),
    providerEvidence: jsonb("provider_evidence").$type<{
      requestKey: string;
      providerRequestId?: string;
      modelVersion: string;
      settingsVersion: string;
    }>(),
    state: text("state").notNull(),
    deadline: timestamp("deadline", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("outbound_attempts_ws_id").on(t.workspaceId, t.id),
    unique("outbound_attempt_ordinal").on(t.workspaceId, t.jobId, t.ordinal),
    unique("outbound_attempt_key").on(t.workspaceId, t.attemptKey),
    foreignKey({
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [outboundJobs.workspaceId, outboundJobs.id],
    }),
    check("outbound_attempt_bounds", sql`${t.ordinal} between 1 and 3`),
    check(
      "outbound_attempt_state",
      sql`${t.state} in ('prepared','dispatched','unknown','succeeded','failed','expired')`,
    ),
  ],
);
export const outboundStaging = pgTable(
  "outbound_staging",
  {
    ...base(),
    prospectId: uuid("prospect_id").notNull(),
    draftId: uuid("draft_id"),
    jobId: uuid("job_id").notNull(),
    contextId: uuid("context_id").notNull(),
    fingerprint: jsonb("fingerprint").$type<GenerationFingerprint>(),
    payload: jsonb("payload").notNull(),
  },
  (t) => [
    unique("outbound_staging_ws_id").on(t.workspaceId, t.id),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.draftId],
      foreignColumns: [
        outboundDrafts.workspaceId,
        outboundDrafts.prospectId,
        outboundDrafts.id,
      ],
    }).onDelete("cascade"),
    unique("outbound_staging_job").on(t.workspaceId, t.jobId),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.jobId],
      foreignColumns: [
        outboundJobs.workspaceId,
        outboundJobs.prospectId,
        outboundJobs.id,
      ],
    }),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.contextId],
      foreignColumns: [
        outboundContexts.workspaceId,
        outboundContexts.prospectId,
        outboundContexts.id,
      ],
    }).onDelete("cascade"),
  ],
);
export const outboundReceipts = pgTable(
  "outbound_receipts",
  {
    ...base(),
    operation: text("operation").notNull(),
    requestKey: uuid("request_key").notNull(),
    bodyDigest: text("body_digest").notNull(),
    resourceId: uuid("resource_id").notNull(),
    resourceKind: text("resource_kind").notNull(),
  },
  (t) => [
    unique("outbound_receipts_ws_id").on(t.workspaceId, t.id),
    unique("outbound_receipt_key").on(
      t.workspaceId,
      t.actorId,
      t.operation,
      t.requestKey,
    ),
  ],
);
export const outboundUsage = pgTable(
  "outbound_usage_events",
  {
    ...base(),
    jobId: uuid("job_id").notNull(),
    kind: text("kind").notNull(),
    cycle: integer("cycle").notNull().default(1),
  },
  (t) => [
    unique("outbound_usage_ws_id").on(t.workspaceId, t.id),
    unique("outbound_usage_job").on(t.workspaceId, t.jobId),
    index("outbound_usage_window").on(t.workspaceId, t.kind, t.createdAt),
    foreignKey({
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [outboundJobs.workspaceId, outboundJobs.id],
    }),
    check("outbound_usage_kind", sql`${t.kind} in ('generation','validation')`),
  ],
);
export const outboundObligations = pgTable(
  "outbound_billing_obligations",
  {
    ...base(),
    requestId: uuid("request_id").notNull(),
    jobId: uuid("job_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    quoteId: uuid("quote_id").notNull(),
    providerEvidenceId: uuid("provider_evidence_id"),
    cleanupUpdatedAt: timestamp("cleanup_updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    quotedAmount: bigint("quoted_amount", { mode: "bigint" }).notNull(),
    policyVersion: text("policy_version").notNull(),
    action: text("action").notNull(),
    state: text("state").notNull(),
    disposition: text("disposition").notNull(),
    fence: integer("fence").notNull().default(0),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (t) => [
    unique("outbound_obligations_ws_id").on(t.workspaceId, t.id),
    unique("outbound_obligation_request").on(t.workspaceId, t.requestId),
    foreignKey({
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [outboundJobs.workspaceId, outboundJobs.id],
    }),
    check("outbound_obligation_amount", sql`${t.quotedAmount}>=0`),
  ],
);
export const outboundContextConflicts = pgTable(
  "outbound_context_conflicts",
  {
    ...base(),
    prospectId: uuid("prospect_id").notNull(),
    contextId: uuid("context_id").notNull(),
    reviewVersion: integer("review_version").notNull(),
    factIds: jsonb("fact_ids").$type<string[]>().notNull(),
    reason: text("reason").notNull(),
    resolvedContextId: uuid("resolved_context_id"),
  },
  (t) => [
    unique("outbound_conflicts_ws_id").on(t.workspaceId, t.id),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.contextId],
      foreignColumns: [
        outboundContexts.workspaceId,
        outboundContexts.prospectId,
        outboundContexts.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.workspaceId, t.prospectId, t.resolvedContextId],
      foreignColumns: [
        outboundContexts.workspaceId,
        outboundContexts.prospectId,
        outboundContexts.id,
      ],
    }).onDelete("cascade"),
  ],
);
export const outboundDeletionBoundaries = pgTable(
  "outbound_deletion_boundaries",
  {
    ...base(),
    resourceId: uuid("resource_id").notNull(),
    kind: text("kind").notNull(),
  },
  (t) => [
    unique("outbound_deletion_ws_id").on(t.workspaceId, t.id),
    unique("outbound_deletion_resource").on(
      t.workspaceId,
      t.kind,
      t.resourceId,
    ),
    check("outbound_deletion_kind", sql`${t.kind} in ('prospect','draft')`),
  ],
);
export const outboundBillingCommands = pgTable(
  "outbound_billing_commands",
  {
    ...base(),
    obligationId: uuid("obligation_id").notNull(),
    action: text("action").notNull(),
    actionKey: text("action_key").notNull(),
    state: text("state").notNull(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
  },
  (t) => [
    unique("outbound_commands_ws_id").on(t.workspaceId, t.id),
    unique("outbound_command_key").on(t.workspaceId, t.actionKey),
    unique("outbound_command_action").on(
      t.workspaceId,
      t.obligationId,
      t.action,
    ),
    foreignKey({
      columns: [t.workspaceId, t.obligationId],
      foreignColumns: [outboundObligations.workspaceId, outboundObligations.id],
    }),
    check(
      "outbound_command_action_check",
      sql`${t.action} in ('reserve','settle','release','reverse')`,
    ),
    check(
      "outbound_command_state",
      sql`${t.state} in ('prepared','unknown','acknowledged','rejected')`,
    ),
  ],
);
