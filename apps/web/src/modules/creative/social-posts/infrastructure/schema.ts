import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import {
  identityMemberships,
  identityWorkspaces,
} from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";
import type {
  SocialDeliveryReceipt,
  SocialMode,
  SocialModeHealth,
} from "../application/ports";
import {
  type Context,
  type ContextInput,
  type Platform,
  platformSchema,
  socialModelIdentitySchema,
} from "../domain/contracts";
import type { AttemptOutcome, Purpose } from "../domain/operations";

const created = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const workspace = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => identityWorkspaces.id);
const actor = () =>
  uuid("actor_id")
    .notNull()
    .references(() => users.id);
const operationKey = () => ({
  workspaceId: uuid("workspace_id").notNull(),
  actorId: uuid("actor_id").notNull(),
  operationId: varchar("operation_id", { length: 200 }).notNull(),
});

// Only live grants follow membership deletion. Historical work and financial
// evidence retain the initiator for reconciliation after access is revoked.
export const socialPermissions = pgTable(
  "creative_social_permissions",
  {
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    clerkUserId: text("clerk_user_id").notNull(),
    canRead: boolean("can_read").notNull().default(false),
    canWrite: boolean("can_write").notNull().default(false),
    canGenerate: boolean("can_generate").notNull().default(false),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    primaryKey({
      name: "social_permissions_pk",
      columns: [t.workspaceId, t.actorId],
    }),
    foreignKey({
      name: "social_permissions_membership_fk",
      columns: [t.workspaceId, t.actorId],
      foreignColumns: [
        identityMemberships.workspaceId,
        identityMemberships.userId,
      ],
    }).onDelete("cascade"),
    check(
      "social_permissions_version",
      sql`version > 0 and clerk_user_id <> ''`,
    ),
  ],
);

// A deployment's health cannot grant rollout approval or switch modes on.
export const socialRollouts = pgTable("creative_social_rollouts", {
  workspaceId: workspace().primaryKey(),
  deploymentId: text("deployment_id").notNull(),
  brandOnly: boolean("brand_only").notNull().default(false),
  rag: boolean("rag").notNull().default(false),
  approvedBy: uuid("approved_by")
    .notNull()
    .references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }).notNull(),
});

// POL persistence map (0061, no new migration).
// - A health row belongs to one deployment scope. Keep independent worker and
//   settlement times. Rollout approval always uses the raw deployment ID.
// - Bindings freeze model/plan versions and hashes. Delivery receipts pin the
//   settlement version for historical verification against approved settings.
// - New fenced observations append to attempt/delivery receipts and their
//   normalized links. Never replace a prior unknown receipt.
// - Cleanup keys identify resources per tenant. Resolve dependencies through
//   context parent IDs, work and revision links before purging shared inputs.
//
// The v2 writer and reader must both use this key. The leading "[" is outside
// the deployment ID alphabet, so old joins cannot accept mode-specific proof.
// A rotated pin gets a fresh row. Only unexpired proof for the exact key counts.
export function socialHealthScope({
  deploymentId,
  platform,
  identity,
}: Pick<SocialModeHealth, "deploymentId" | "platform" | "identity">): string {
  if (!/^[\w./:-]{1,200}$/.test(deploymentId))
    throw new Error("Invalid deployment ID");
  const pin = socialModelIdentitySchema.parse(identity);
  return JSON.stringify([
    pin.version,
    deploymentId,
    platformSchema.parse(platform),
    pin.mode,
    pin.textHash,
    pin.mode === "rag" ? pin.retrievalHash : null,
  ]);
}

export const socialHealth = pgTable(
  "creative_social_health",
  {
    workspaceId: workspace(),
    deploymentId: text("deployment_id").notNull(),
    modelManifestVersion: text("model_manifest_version").notNull(),
    stagePlanVersion: text("stage_plan_version").notNull(),
    settlementPolicyVersion: text("settlement_policy_version").notNull(),
    workerCheckedAt: timestamp("worker_checked_at", {
      withTimezone: true,
    }).notNull(),
    settlementCheckedAt: timestamp("settlement_checked_at", {
      withTimezone: true,
    }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({
      name: "social_health_pk",
      columns: [t.workspaceId, t.deploymentId],
    }),
    check(
      "social_health_window",
      sql`expires_at > greatest(worker_checked_at,settlement_checked_at)`,
    ),
  ],
);

export const socialBriefs = pgTable(
  "creative_social_briefs",
  {
    workspaceId: workspace(),
    briefId: text("brief_id").notNull(),
    actorId: actor(),
    createdAt: created(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({
      name: "social_briefs_pk",
      columns: [t.workspaceId, t.briefId],
    }),
  ],
);

export const socialBriefVersions = pgTable(
  "creative_social_brief_versions",
  {
    workspaceId: uuid("workspace_id").notNull(),
    briefId: text("brief_id").notNull(),
    revision: text("revision").notNull(),
    headVersion: integer("head_version").notNull(),
    isHead: boolean("is_head").notNull().default(true),
    fields: jsonb("fields").$type<Partial<ContextInput["brief"]>>().notNull(),
    actorId: actor(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({
      name: "social_brief_versions_pk",
      columns: [t.workspaceId, t.briefId, t.revision],
    }),
    foreignKey({
      name: "social_brief_versions_brief_fk",
      columns: [t.workspaceId, t.briefId],
      foreignColumns: [socialBriefs.workspaceId, socialBriefs.briefId],
    }),
    unique("social_brief_head_version").on(
      t.workspaceId,
      t.briefId,
      t.headVersion,
    ),
    uniqueIndex("social_brief_one_head")
      .on(t.workspaceId, t.briefId)
      .where(sql`is_head`),
    check(
      "social_brief_version_input",
      sql`head_version > 0 and jsonb_typeof(fields) = 'object'`,
    ),
  ],
);

// Preparation, preview and confirmation each insert a new frozen record.
// Dependencies include the precise source revisions and permission versions.
export const socialContexts = pgTable(
  "creative_social_contexts",
  {
    workspaceId: uuid("workspace_id").notNull(),
    contextId: text("context_id").notNull(),
    briefId: text("brief_id").notNull(),
    briefRevision: text("brief_revision").notNull(),
    parentId: text("parent_id"),
    actorId: actor(),
    stage: text("stage")
      .$type<"preparation" | "preview" | "confirmed">()
      .notNull(),
    mode: text("mode").$type<SocialMode>().notNull(),
    use: text("use").$type<ContextInput["use"]>().notNull(),
    evidence: jsonb("evidence")
      .$type<Context | Record<string, unknown>>()
      .notNull(),
    dependencies: jsonb("dependencies").notNull(),
    signature: text("signature").notNull(),
    admissionUntil: timestamp("admission_until", { withTimezone: true }),
    createdAt: created(),
  },
  (t) => [
    primaryKey({
      name: "social_contexts_pk",
      columns: [t.workspaceId, t.contextId],
    }),
    unique("social_context_brief").on(
      t.workspaceId,
      t.briefId,
      t.briefRevision,
      t.contextId,
    ),
    unique("social_context_stage").on(
      t.workspaceId,
      t.briefId,
      t.briefRevision,
      t.contextId,
      t.stage,
    ),
    foreignKey({
      name: "social_context_brief_fk",
      columns: [t.workspaceId, t.briefId, t.briefRevision],
      foreignColumns: [
        socialBriefVersions.workspaceId,
        socialBriefVersions.briefId,
        socialBriefVersions.revision,
      ],
    }),
    foreignKey({
      name: "social_context_parent_fk",
      columns: [t.workspaceId, t.briefId, t.briefRevision, t.parentId],
      foreignColumns: [t.workspaceId, t.briefId, t.briefRevision, t.contextId],
    }),
    check(
      "social_context_shape",
      sql`jsonb_typeof(evidence) = 'object' and stage in ('preparation','preview','confirmed') and mode in ('brand_only','rag') and "use" in ('generation','revision_recovery') and signature <> ''`,
    ),
    check(
      "social_context_window",
      sql`case when stage='confirmed' and "use"='generation' then admission_until is not null and admission_until > created_at and admission_until <= created_at + interval '30 minutes' else admission_until is null end`,
    ),
  ],
);

export const socialDraftSets = pgTable(
  "creative_social_draft_sets",
  {
    workspaceId: uuid("workspace_id").notNull(),
    setId: text("set_id").notNull(),
    briefId: text("brief_id").notNull(),
    briefRevision: text("brief_revision").notNull(),
    createdAt: created(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({
      name: "social_draft_sets_pk",
      columns: [t.workspaceId, t.setId],
    }),
    unique("social_set_brief").on(
      t.workspaceId,
      t.briefId,
      t.briefRevision,
      t.setId,
    ),
    foreignKey({
      name: "social_set_brief_fk",
      columns: [t.workspaceId, t.briefId, t.briefRevision],
      foreignColumns: [
        socialBriefVersions.workspaceId,
        socialBriefVersions.briefId,
        socialBriefVersions.revision,
      ],
    }),
  ],
);

export const socialRevisions = pgTable(
  "creative_social_revisions",
  {
    workspaceId: uuid("workspace_id").notNull(),
    setId: text("set_id").notNull(),
    variantId: text("variant_id").notNull(),
    revisionId: text("revision_id").notNull(),
    parentId: text("parent_id"),
    briefId: text("brief_id").notNull(),
    briefRevision: text("brief_revision").notNull(),
    contextId: text("context_id").notNull(),
    contextStage: text("context_stage").notNull().default("confirmed"),
    origin: text("origin").notNull(),
    body: text("body").notNull(),
    isHead: boolean("is_head").notNull().default(true),
    actorId: actor(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({
      name: "social_revisions_pk",
      columns: [t.workspaceId, t.revisionId],
    }),
    unique("social_variant_revision").on(
      t.workspaceId,
      t.setId,
      t.variantId,
      t.revisionId,
    ),
    uniqueIndex("social_variant_one_head")
      .on(t.workspaceId, t.setId, t.variantId)
      .where(sql`is_head`),
    foreignKey({
      name: "social_revision_set_fk",
      columns: [t.workspaceId, t.briefId, t.briefRevision, t.setId],
      foreignColumns: [
        socialDraftSets.workspaceId,
        socialDraftSets.briefId,
        socialDraftSets.briefRevision,
        socialDraftSets.setId,
      ],
    }),
    foreignKey({
      name: "social_revision_context_fk",
      columns: [
        t.workspaceId,
        t.briefId,
        t.briefRevision,
        t.contextId,
        t.contextStage,
      ],
      foreignColumns: [
        socialContexts.workspaceId,
        socialContexts.briefId,
        socialContexts.briefRevision,
        socialContexts.contextId,
        socialContexts.stage,
      ],
    }),
    check("social_revision_confirmed", sql`context_stage='confirmed'`),
    foreignKey({
      name: "social_revision_parent_fk",
      columns: [t.workspaceId, t.setId, t.variantId, t.parentId],
      foreignColumns: [t.workspaceId, t.setId, t.variantId, t.revisionId],
    }),
    check(
      "social_revision_origin",
      sql`origin in ('generated','edit','context_adoption') and parent_id is distinct from revision_id`,
    ),
  ],
);

export const socialSelections = pgTable(
  "creative_social_selections",
  {
    workspaceId: uuid("workspace_id").notNull(),
    setId: text("set_id").notNull(),
    version: integer("version").notNull(),
    variantId: text("variant_id"),
    revisionId: text("revision_id"),
    actorId: actor(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({
      name: "social_selections_pk",
      columns: [t.workspaceId, t.setId, t.version],
    }),
    unique("social_selected_revision").on(
      t.workspaceId,
      t.setId,
      t.version,
      t.revisionId,
    ),
    foreignKey({
      name: "social_selection_set_fk",
      columns: [t.workspaceId, t.setId],
      foreignColumns: [socialDraftSets.workspaceId, socialDraftSets.setId],
    }),
    foreignKey({
      name: "social_selection_revision_fk",
      columns: [t.workspaceId, t.setId, t.variantId, t.revisionId],
      foreignColumns: [
        socialRevisions.workspaceId,
        socialRevisions.setId,
        socialRevisions.variantId,
        socialRevisions.revisionId,
      ],
    }),
    check(
      "social_selection_pair",
      sql`version >= 0 and (variant_id is null) = (revision_id is null)`,
    ),
  ],
);

export const socialValidations = pgTable(
  "creative_social_validations",
  {
    workspaceId: uuid("workspace_id").notNull(),
    revisionId: text("revision_id").notNull(),
    validationId: text("validation_id").notNull(),
    contextSignature: text("context_signature").notNull(),
    signature: text("signature").notNull(),
    checkerPolicy: text("checker_policy").notNull(),
    state: text("state").notNull(),
    findings: jsonb("findings").notNull(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({
      name: "social_validations_pk",
      columns: [t.workspaceId, t.validationId],
    }),
    unique("social_validated_revision").on(
      t.workspaceId,
      t.revisionId,
      t.validationId,
      t.state,
    ),
    foreignKey({
      name: "social_validation_revision_fk",
      columns: [t.workspaceId, t.revisionId],
      foreignColumns: [socialRevisions.workspaceId, socialRevisions.revisionId],
    }),
    check(
      "social_validation_state",
      sql`state in ('valid','blocked','unavailable')`,
    ),
  ],
);

export const socialAcceptances = pgTable(
  "creative_social_acceptances",
  {
    workspaceId: uuid("workspace_id").notNull(),
    acceptanceId: text("acceptance_id").notNull(),
    setId: text("set_id").notNull(),
    selectionVersion: integer("selection_version").notNull(),
    revisionId: text("revision_id").notNull(),
    validationId: text("validation_id").notNull(),
    state: text("state").default("valid").notNull(),
    warningAcknowledgements: text("warning_acknowledgements").array().notNull(),
    actorId: actor(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({
      name: "social_acceptances_pk",
      columns: [t.workspaceId, t.acceptanceId],
    }),
    foreignKey({
      name: "social_acceptance_selection_fk",
      columns: [t.workspaceId, t.setId, t.selectionVersion, t.revisionId],
      foreignColumns: [
        socialSelections.workspaceId,
        socialSelections.setId,
        socialSelections.version,
        socialSelections.revisionId,
      ],
    }),
    foreignKey({
      name: "social_acceptance_validation_fk",
      columns: [t.workspaceId, t.revisionId, t.validationId, t.state],
      foreignColumns: [
        socialValidations.workspaceId,
        socialValidations.revisionId,
        socialValidations.validationId,
        socialValidations.state,
      ],
    }),
    check("social_acceptance_valid", sql`state='valid'`),
  ],
);

// Keep non-content bindings and receipts independent of mutable job state and
// erasable work. The quote precedes admission. Attach the hold exactly once.
export const socialOperationBindings = pgTable(
  "creative_social_operation_bindings",
  {
    ...operationKey(),
    clerkUserId: text("clerk_user_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    permissionVersion: integer("permission_version").notNull(),
    datasetWorkspaceId: uuid("dataset_workspace_id").notNull(),
    bindingVersion: integer("binding_version").notNull(),
    membershipVersion: integer("membership_version").notNull(),
    contextId: text("context_id").notNull(),
    briefId: text("brief_id").notNull(),
    briefRevision: text("brief_revision").notNull(),
    briefHeadVersion: integer("brief_head_version").notNull(),
    platform: text("platform").$type<Platform>().notNull(),
    subject: jsonb("subject")
      .$type<ContextInput["brief"]["subject"]>()
      .notNull(),
    mode: text("mode").$type<SocialMode>().notNull(),
    use: text("use").$type<ContextInput["use"]>().notNull(),
    target: jsonb("target").$type<ContextInput["target"]>(),
    purpose: text("purpose").$type<Purpose>().notNull(),
    inputHash: text("input_hash").notNull(),
    requestHash: text("request_hash").notNull(),
    modelManifestVersion: text("model_manifest_version").notNull(),
    stagePlanVersion: text("stage_plan_version").notNull(),
    policyVersion: text("policy_version").notNull(),
    quoteId: uuid("quote_id").notNull(),
    reservationId: text("reservation_id"),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      name: "social_binding_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    }),
    foreignKey({
      name: "social_binding_actor_fk",
      columns: [t.actorId],
      foreignColumns: [users.id],
    }),
    primaryKey({
      name: "social_operation_bindings_pk",
      columns: [t.workspaceId, t.actorId, t.operationId],
    }),
    unique("social_binding_hold").on(t.workspaceId, t.reservationId),
    unique("social_binding_operation_hold").on(
      t.workspaceId,
      t.actorId,
      t.operationId,
      t.reservationId,
    ),
    unique("social_binding_evidence").on(
      t.workspaceId,
      t.actorId,
      t.operationId,
      t.reservationId,
      t.inputHash,
      t.requestHash,
      t.purpose,
    ),
    unique("social_binding_source").on(
      t.workspaceId,
      t.actorId,
      t.operationId,
      t.contextId,
      t.briefId,
      t.briefRevision,
    ),
    check(
      "social_binding_identity",
      sql`operation_id <> '' and clerk_user_id <> '' and binding_version > 0 and membership_version > 0 and permission_version > 0 and brief_head_version > 0 and (reservation_id is null or reservation_id <> '')`,
    ),
    check(
      "social_binding_scope",
      sql`platform in ('x','linkedin') and mode in ('brand_only','rag') and jsonb_typeof(subject)='object' and input_hash ~ '^[0-9a-f]{64}$' and request_hash ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "social_binding_use",
      sql`("use"='generation' and target is null and purpose in ('prepare','full','refine','validate')) or ("use"='revision_recovery' and target is not null and jsonb_typeof(target)='object' and target ?& array['variantId','revisionId','textHash','selectionVersion'] and purpose in ('recovery_prepare','validate'))`,
    ),
  ],
);

export const socialOperationWork = pgTable(
  "creative_social_operation_work",
  {
    ...operationKey(),
    contextId: text("context_id").notNull(),
    briefId: text("brief_id").notNull(),
    briefRevision: text("brief_revision").notNull(),
    work: jsonb("work").$type<Record<string, unknown>>().notNull(),
  },
  (t) => [
    primaryKey({
      name: "social_operation_work_pk",
      columns: [t.workspaceId, t.actorId, t.operationId],
    }),
    foreignKey({
      name: "social_work_binding_fk",
      columns: [
        t.workspaceId,
        t.actorId,
        t.operationId,
        t.contextId,
        t.briefId,
        t.briefRevision,
      ],
      foreignColumns: [
        socialOperationBindings.workspaceId,
        socialOperationBindings.actorId,
        socialOperationBindings.operationId,
        socialOperationBindings.contextId,
        socialOperationBindings.briefId,
        socialOperationBindings.briefRevision,
      ],
    }),
    foreignKey({
      name: "social_work_context_fk",
      columns: [t.workspaceId, t.briefId, t.briefRevision, t.contextId],
      foreignColumns: [
        socialContexts.workspaceId,
        socialContexts.briefId,
        socialContexts.briefRevision,
        socialContexts.contextId,
      ],
    }),
    check(
      "social_work_shape",
      sql`jsonb_typeof(work)='object' and not (work ?| array['actor','sessionId','credentials','prompt'])`,
    ),
  ],
);

// Append an intent and subsequent observations at their fenced operation
// versions. A receipt is never overwritten by a late provider response.
export const socialAttemptReceipts = pgTable(
  "creative_social_attempt_receipts",
  {
    ...operationKey(),
    attemptId: uuid("attempt_id").notNull(),
    operationVersion: integer("operation_version").notNull(),
    reservationId: text("reservation_id").notNull(),
    lease: text("lease").notNull(),
    step: text("step").notNull(),
    attempt: integer("attempt").notNull(),
    recovery: boolean("recovery").notNull(),
    outcome: text("outcome").$type<AttemptOutcome>().notNull(),
    requestedModelId: text("requested_model_id").notNull(),
    servedModelId: text("served_model_id"),
    providerResponseId: text("provider_response_id"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    createdAt: created(),
  },
  (t) => [
    primaryKey({
      name: "social_attempt_receipts_pk",
      columns: [
        t.workspaceId,
        t.actorId,
        t.operationId,
        t.attemptId,
        t.operationVersion,
      ],
    }),
    foreignKey({
      name: "social_attempt_hold_fk",
      columns: [t.workspaceId, t.actorId, t.operationId, t.reservationId],
      foreignColumns: [
        socialOperationBindings.workspaceId,
        socialOperationBindings.actorId,
        socialOperationBindings.operationId,
        socialOperationBindings.reservationId,
      ],
    }),
    uniqueIndex("social_attempt_one_intent")
      .on(t.workspaceId, t.actorId, t.operationId, t.step, t.attempt)
      .where(sql`outcome='submission_intent'`),
    check(
      "social_attempt_bounds",
      sql`operation_version > 0 and attempt > 0 and lease <> '' and step <> '' and requested_model_id <> '' and input_tokens >= 0 and output_tokens >= 0`,
    ),
    check(
      "social_attempt_outcome",
      sql`outcome in ('submission_intent','response','known_invalid_response','known_not_submitted','provider_unknown')`,
    ),
  ],
);

export const socialDeliveryReceipts = pgTable(
  "creative_social_delivery_receipts",
  {
    ...operationKey(),
    evidenceId: uuid("evidence_id").primaryKey(),
    reservationId: text("reservation_id").notNull(),
    purpose: text("purpose").$type<Purpose>().notNull(),
    inputHash: text("input_hash").notNull(),
    requestHash: text("request_hash").notNull(),
    operationVersion: integer("operation_version").notNull(),
    settlementPolicyVersion: text("settlement_policy_version").notNull(),
    outcome: text("outcome")
      .$type<SocialDeliveryReceipt["outcome"]>()
      .notNull(),
    billingOutcome:
      text("billing_outcome").$type<SocialDeliveryReceipt["outcome"]>(),
    hadResult: boolean("had_result"),
    createdAt: created(),
  },
  (t) => [
    unique("social_delivery_operation").on(
      t.workspaceId,
      t.actorId,
      t.operationId,
      t.evidenceId,
    ),
    foreignKey({
      name: "social_delivery_binding_fk",
      columns: [
        t.workspaceId,
        t.actorId,
        t.operationId,
        t.reservationId,
        t.inputHash,
        t.requestHash,
        t.purpose,
      ],
      foreignColumns: [
        socialOperationBindings.workspaceId,
        socialOperationBindings.actorId,
        socialOperationBindings.operationId,
        socialOperationBindings.reservationId,
        socialOperationBindings.inputHash,
        socialOperationBindings.requestHash,
        socialOperationBindings.purpose,
      ],
    }),
    check(
      "social_delivery_outcome",
      sql`operation_version > 0 and settlement_policy_version <> '' and outcome in ('delivered','confirmed_failure','unknown')`,
    ),
    check(
      "social_delivery_billing_verdict",
      sql`(billing_outcome is null and had_result is null) or
        (billing_outcome is not null and
          (billing_outcome = 'unknown' or (billing_outcome = outcome and had_result is not null)))`,
    ),
  ],
);

// Normalized attemptIds bind a delivery to the exact observation versions.
export const socialDeliveryAttempts = pgTable(
  "creative_social_delivery_attempts",
  {
    ...operationKey(),
    evidenceId: uuid("evidence_id").notNull(),
    attemptId: uuid("attempt_id").notNull(),
    operationVersion: integer("operation_version").notNull(),
  },
  (t) => [
    primaryKey({
      name: "social_delivery_attempts_pk",
      columns: [t.evidenceId, t.attemptId],
    }),
    foreignKey({
      name: "social_delivery_receipt_fk",
      columns: [t.workspaceId, t.actorId, t.operationId, t.evidenceId],
      foreignColumns: [
        socialDeliveryReceipts.workspaceId,
        socialDeliveryReceipts.actorId,
        socialDeliveryReceipts.operationId,
        socialDeliveryReceipts.evidenceId,
      ],
    }),
    foreignKey({
      name: "social_delivery_attempt_fk",
      columns: [
        t.workspaceId,
        t.actorId,
        t.operationId,
        t.attemptId,
        t.operationVersion,
      ],
      foreignColumns: [
        socialAttemptReceipts.workspaceId,
        socialAttemptReceipts.actorId,
        socialAttemptReceipts.operationId,
        socialAttemptReceipts.attemptId,
        socialAttemptReceipts.operationVersion,
      ],
    }),
  ],
);

export const socialCleanup = pgTable(
  "creative_social_cleanup",
  {
    workspaceId: workspace(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id").notNull(),
    purgeAt: timestamp("purge_at", { withTimezone: true }).notNull(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({
      name: "social_cleanup_pk",
      columns: [t.workspaceId, t.resourceType, t.resourceId],
    }),
    index("social_cleanup_due").on(t.purgeAt),
    check(
      "social_cleanup_partials",
      sql`resource_type <> 'diagnostic_partial' or purge_at <= created_at + interval '24 hours'`,
    ),
  ],
);

export const socialReplayTombstones = pgTable(
  "creative_social_replay_tombstones",
  {
    ...operationKey(),
    inputHash: text("input_hash").notNull(),
    erased: boolean("erased").notNull().default(false),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      name: "social_replay_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    }),
    foreignKey({
      name: "social_replay_actor_fk",
      columns: [t.actorId],
      foreignColumns: [users.id],
    }),
    primaryKey({
      name: "social_replay_tombstones_pk",
      columns: [t.workspaceId, t.actorId, t.operationId],
    }),
    check(
      "social_replay_hash",
      sql`operation_id <> '' and input_hash ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);
