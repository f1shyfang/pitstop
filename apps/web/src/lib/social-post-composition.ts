import "server-only";
import { createOpenAI } from "@ai-sdk/openai";
import {
  analysisPayloadSchema,
  validateAnalysisSpans,
} from "@repo/datasets/analysis";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  brandProducts,
  brandProfiles,
  brandRules,
} from "@/modules/brand/infrastructure/schema";
import {
  confirmedContext,
  hash,
} from "@/modules/creative/social-posts/domain/context";
import type {
  Context,
  Fact,
  Rule,
} from "@/modules/creative/social-posts/domain/contracts";
import { SocialPostError as DomainSocialPostError } from "@/modules/creative/social-posts/domain/contracts";
import {
  localChecks,
  modelFindings,
  postFormatting,
  validationSignature,
} from "@/modules/creative/social-posts/domain/validation";
import {
  createSocialTextModel,
  type ModelManifest,
  SOCIAL_POST_VALIDATION_POLICY_VERSION,
} from "@/modules/creative/social-posts/infrastructure/ai";
import { socialPostConfig } from "@/modules/creative/social-posts/infrastructure/config";
import { resolveDatasetBindingInTransaction } from "@/modules/identity/application/dataset-bindings";

export class SocialPostError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}
export const cpLength = (value: string) => Array.from(value).length;
export function draftValidationReceipt(
  context: Context,
  text: string,
  config: ReturnType<typeof socialPostConfig>,
) {
  return validationSignature(
    context,
    text,
    `${config.modelVersion}:${config.checkerModel}:${SOCIAL_POST_VALIDATION_POLICY_VERSION}`,
  );
}
export function sqlRows<
  T extends Record<string, unknown> = Record<string, unknown>,
>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (
    result &&
    typeof result === "object" &&
    Array.isArray((result as { rows?: unknown }).rows)
  )
    return (result as { rows: T[] }).rows;
  return [];
}
export function validateSlotText(
  text: string,
  structure: unknown,
  _reference: string,
) {
  const length = cpLength(text);
  const notes: string[] = [];
  if (!text.trim()) notes.push("Draft is empty.");
  if (length > 280)
    notes.push(`Draft is ${length} code points; X allows at most 280.`);
  const factual = {
    passed: false,
    unsupported: ["Independent factual checker has not run."],
  };
  const rules = {
    passed: !notes.some((x) => x.includes("280")),
    violations: notes.filter((x) => x.includes("280")),
  };
  return {
    passed: false,
    checkedAt: new Date().toISOString(),
    factualSupport: factual,
    rules,
    copyFidelity: {
      passed: false,
      score: 0,
      notes: ["Independent copy and structure checker has not run."],
    },
    structureFidelity: {
      passed: !!structure,
      score: structure ? 1 : 0,
      notes: structure ? [] : ["No confirmed structure captured."],
    },
  };
}

export async function authorizeDatasetSource(
  tx: AppTx,
  actor: Actor,
  workspaceId: string,
  postId: string,
) {
  const binding = await resolveDatasetBindingInTransaction(
    tx,
    actor,
    workspaceId,
  );
  return {
    binding,
    ...(await loadDatasetSource(tx, binding.datasetWorkspaceId, postId)),
  };
}

export async function requireDraftingEnabled(
  workspaceId: string,
  expectedVersion: number,
) {
  const config = socialPostConfig();
  if (
    !config.enabled ||
    !config.generatorModel ||
    !config.checkerModel ||
    !config.workspaceAllowlist.includes(workspaceId)
  )
    throw new SocialPostError(
      503,
      "DRAFTING_UNAVAILABLE",
      "Drafting is not enabled for this workspace.",
    );
  if (expectedVersion < 0)
    throw new SocialPostError(
      409,
      "VERSION_CONFLICT",
      "Brand context changed.",
    );
}

export function socialTextModel() {
  const config = socialPostConfig();
  const key = process.env.OPENAI_API_KEY;
  if (
    !key ||
    !config.generatorModel ||
    !config.checkerModel ||
    !config.embeddingModel ||
    !config.modelVersion ||
    !config.contextWindow ||
    !config.framingTokenReserve ||
    !config.dimensions
  )
    throw new SocialPostError(
      503,
      "MODEL_CONFIGURATION_MISSING",
      "Draft generator and independent checker configuration is incomplete.",
    );
  const openai = createOpenAI({ apiKey: key });
  const manifest: ModelManifest = {
    version: config.modelVersion,
    inputBudgetVersion: "utf8-bytes-v1",
    generationId: config.generatorModel,
    checkerId: config.checkerModel,
    embeddingId: config.embeddingModel,
    dimensions: config.dimensions,
    contextWindow: config.contextWindow,
    framingTokenReserve: config.framingTokenReserve,
  };
  return createSocialTextModel({
    enabled: config.enabled,
    manifest,
    generator: openai(config.generatorModel),
    checker: openai(config.checkerModel),
    embedding: openai.embeddingModel(config.embeddingModel),
  });
}

export function confirmedDraftContext(input: {
  draftId: string;
  workspaceId: string;
  actorId: string;
  brandVersion: number;
  bindingVersion: number;
  productId?: string | null;
  modelVersion?: string;
  voice?: string;
  brief: {
    audience: string;
    topic: string;
    objective: string;
    takeaway: string;
  };
  assertions: Array<{
    id: string;
    text: string;
    revision: string;
    permissionVersion: string;
    kind: "identity" | "business_summary" | "support";
    confirmedBy: string;
    productId?: string | null;
  }>;
  rules: Array<{
    id: string;
    kind: "do" | "dont";
    text: string;
    revision: string;
  }>;
  supportingContext?: {
    personalExperience?: string;
    customerResult?: string;
    metric?: string;
  };
  sourcePostId: string;
  sourceRevisionId: string;
  sourceAnalysisId: string;
  sourceAnalysisVersion: number;
  sourcePermissionVersion: string;
  sourceBody: string;
  sourceAuthor?: string | null;
  sourceFormatting?: Array<{ blank: boolean; prefix: string | null }>;
  sourceStructure: Array<{
    role:
      | "hook"
      | "setup"
      | "problem"
      | "insight"
      | "evidence"
      | "takeaway"
      | "cta";
    format: "paragraph" | "list" | "line";
    purpose: string;
  }>;
  confirmedAt?: Date;
}): Context {
  const facts: Fact[] = input.assertions.map((fact) => ({
    ref: {
      id: fact.id,
      revision: fact.revision,
      contentHash: hash(fact.text),
      permissionVersion: fact.permissionVersion,
    },
    kind: fact.kind,
    subject: {
      brandId: input.workspaceId,
      productId: fact.productId ?? null,
      speakerId: null,
    },
    statement: fact.text,
    qualifiers: [],
    confirmedBy: fact.confirmedBy,
    processing: "allowed",
    publicOutput: "allowed",
    validFrom: null,
    validUntil: null,
  }));
  for (const [kind, text] of [
    ["personal_experience", input.supportingContext?.personalExperience],
    ["customer_result", input.supportingContext?.customerResult],
    ["metric", input.supportingContext?.metric],
  ] as const)
    if (text?.trim())
      facts.push({
        ref: {
          id: `user-${kind}`,
          revision: "confirmed",
          contentHash: hash(text),
          permissionVersion: "user-confirmed-v1",
        },
        kind: "support",
        subject: {
          brandId: input.workspaceId,
          productId: null,
          speakerId: null,
        },
        statement: text.trim(),
        qualifiers: [],
        confirmedBy: input.actorId,
        processing: "allowed",
        publicOutput: "allowed",
        validFrom: null,
        validUntil: null,
      });
  const rules: Rule[] = input.rules.map((rule) => ({
    ref: {
      id: rule.id,
      revision: rule.revision,
      contentHash: hash(rule.text),
      permissionVersion: String(input.brandVersion),
    },
    mandatory: true,
    literal: null,
    externalText: rule.text,
    enforcement: "semantic",
  }));
  const now = input.confirmedAt ?? new Date();
  const expires = new Date(now.getTime() + 25 * 60_000);
  return confirmedContext({
    id: input.draftId,
    use: "generation",
    target: null,
    brief: {
      id: input.draftId,
      revision: String(input.brandVersion),
      headVersion: input.brandVersion || 1,
      workspaceId: input.workspaceId,
      platform: "x",
      subject: {
        brandId: input.workspaceId,
        productId: input.productId ?? null,
        speakerId: null,
      },
      ...input.brief,
    },
    voice: input.voice ?? "",
    briefProcessing: "allowed",
    mode: "reference_adaptation",
    facts,
    rules,
    examples: [
      {
        ref: {
          id: input.sourcePostId,
          revision: input.sourceRevisionId,
          contentHash: hash(input.sourceBody),
          permissionVersion: input.sourcePermissionVersion,
        },
        platform: "x",
        body: input.sourceBody,
        authorId: input.sourceAuthor ?? null,
        canonicalId: input.sourcePostId,
        patternIds: [],
        processing: "allowed",
        publicOutput: "allowed",
        relevant: true,
      },
    ],
    referenceAdaptation: {
      formatting: input.sourceFormatting ?? postFormatting(input.sourceBody),
      anchorId: input.sourcePostId,
      analysisId: input.sourceAnalysisId,
      analysisVersion: input.sourceAnalysisVersion,
      taxonomyVersion: "post-library-v1",
      structure: input.sourceStructure,
    },
    exclusions: [],
    mandatoryRuleFingerprint: hash(input.rules),
    bindingVersion: String(input.bindingVersion),
    policyVersion: "post-library-v1",
    modelManifestVersion: input.modelVersion ?? socialPostConfig().modelVersion,
    stagePlanVersion: "social-post-check-v1",
    confirmedAt: now.toISOString(),
    generationAdmissionUntil: expires.toISOString(),
  });
}

export function contextForPersistedDraft(
  draft: {
    id: string;
    workspaceId: string;
    createdBy: string;
    brandVersion: number;
    bindingVersion: number;
    brief: unknown;
    context: unknown;
    structure: unknown;
    sourcePostId: string;
    sourceRevisionId: string;
    sourceAnalysisId: string | null;
    sourceAnalysisVersion: number | null;
    voice: string;
    reference?: unknown;
  },
  source: {
    body: string;
    permissionVersion: string;
    row: Record<string, unknown>;
  },
  modelVersion?: string,
) {
  const snapshot = draft.context as {
    assertions: Array<{
      id: string;
      text: string;
      revision: string;
      permissionVersion: string;
      kind: "identity" | "business_summary" | "support";
      confirmedBy: string;
      productId?: string | null;
    }>;
    rules: Array<{
      id: string;
      kind: "do" | "dont";
      text: string;
      revision: string;
    }>;
    supportingContext?: {
      personalExperience?: string;
      customerResult?: string;
      metric?: string;
    };
    productId?: string | null;
    confirmation?: { confirmedAt: string; modelVersion: string };
  };
  return confirmedDraftContext({
    draftId: draft.id,
    workspaceId: draft.workspaceId,
    actorId: draft.createdBy,
    brandVersion: draft.brandVersion,
    bindingVersion: draft.bindingVersion,
    productId: snapshot.productId,
    modelVersion: snapshot.confirmation?.modelVersion ?? modelVersion,
    confirmedAt: snapshot.confirmation?.confirmedAt
      ? new Date(snapshot.confirmation.confirmedAt)
      : undefined,
    voice: draft.voice,
    brief: draft.brief as never,
    assertions: snapshot.assertions,
    rules: snapshot.rules,
    supportingContext: snapshot.supportingContext,
    sourcePostId: draft.sourcePostId,
    sourceRevisionId: draft.sourceRevisionId,
    sourceAnalysisId: draft.sourceAnalysisId ?? "",
    sourceAnalysisVersion: draft.sourceAnalysisVersion ?? 0,
    sourcePermissionVersion: `${draft.bindingVersion}:${source.permissionVersion}`,
    sourceBody: source.body,
    sourceFormatting: (
      draft.reference as {
        formatting?: Array<{ blank: boolean; prefix: string | null }>;
      }
    )?.formatting,
    sourceAuthor:
      String((source.row.observed as Record<string, unknown>).author ?? "") ||
      null,
    sourceStructure: draftStructure(draft),
  });
}
function draftStructure(draft: { structure: unknown }): Array<{
  role:
    | "hook"
    | "setup"
    | "problem"
    | "insight"
    | "evidence"
    | "takeaway"
    | "cta";
  format: "paragraph" | "list" | "line";
  purpose: string;
}> {
  return (
    draft.structure as Array<{
      role:
        | "hook"
        | "setup"
        | "problem"
        | "insight"
        | "evidence"
        | "takeaway"
        | "cta";
      format: "paragraph" | "list" | "line";
      purpose: string;
    }>
  ).map(({ role, format, purpose }) => ({ role, format, purpose }));
}

export async function checkDraftText(context: Context, text: string) {
  const model = socialTextModel();
  let result: Awaited<ReturnType<typeof model.validate>>;
  try {
    result = await model.validate(context, text, "allowed");
  } catch (error) {
    if (error instanceof DomainSocialPostError)
      throw new SocialPostError(error.status ?? 422, error.code, error.message);
    throw error;
  }
  if (result.status === "provider_unknown")
    throw new SocialPostError(
      503,
      "CHECKER_UNKNOWN",
      "The checker outcome is unknown; no automatic retry was attempted.",
    );
  if (result.status === "invalid_response")
    throw new SocialPostError(
      503,
      "CHECKER_INVALID",
      "The checker returned an invalid response.",
    );
  console.info(
    JSON.stringify({
      event: "social_post_validation_usage",
      ...result.observation,
    }),
  );
  const facts = modelFindings(context, text, result.value);
  const local = localChecks(context, text);
  const findings = [...facts, ...local];
  const structurePassed =
    result.value.structure.score >= 0.8 &&
    result.value.structure.notes.length === 0;
  return {
    passed: findings.length === 0 && structurePassed,
    checkedAt: new Date().toISOString(),
    factualSupport: {
      passed: !facts.some(
        (x) => x.code.includes("CLAIM") || x.code.includes("UNSUPPORTED"),
      ),
      unsupported: facts.filter(
        (x) => x.code.includes("CLAIM") || x.code.includes("UNSUPPORTED"),
      ),
    },
    rules: {
      passed: !findings.some((x) => x.code.includes("RULE")),
      violations: findings.filter((x) => x.code.includes("RULE")),
    },
    copyFidelity: {
      passed: !findings.some((x) => x.code.includes("COPY")),
      score: findings.some((x) => x.code.includes("COPY")) ? 0 : 1,
      notes: findings.filter((x) => x.code.includes("COPY")),
    },
    structureFidelity: {
      passed:
        structurePassed &&
        !findings.some((x) => x.code === "STRUCTURE_MAPPING_FAILED"),
      score: result.value.structure.score,
      notes: [
        ...result.value.structure.notes,
        ...(findings.some((f) => f.code === "STRUCTURE_FORMATTING_FAILED")
          ? [
              "Preserve the confirmed line breaks, blank paragraphs and list markers.",
            ]
          : []),
        ...(findings.some((x) => x.code === "STRUCTURE_MAPPING_FAILED")
          ? ["Draft role mapping is missing, reordered or has invalid spans."]
          : []),
      ],
      sections: result.value.structure.sections ?? [],
    },
  };
}

export async function authorizeDraftReference(
  tx: AppTx,
  actor: Actor,
  workspaceId: string,
  draft: {
    sourcePostId: string;
    sourceRevisionId: string;
    sourceAnalysisId: string | null;
    sourceAnalysisVersion: number | null;
    datasetWorkspaceId: string;
    bindingVersion: number;
    reference?: unknown;
  },
) {
  const source = await authorizeDatasetSource(
    tx,
    actor,
    workspaceId,
    draft.sourcePostId,
  );
  if (
    source.binding.datasetWorkspaceId !== draft.datasetWorkspaceId ||
    source.binding.bindingVersion !== draft.bindingVersion ||
    source.row.current_revision_id !== draft.sourceRevisionId ||
    source.row.analysis_id !== draft.sourceAnalysisId ||
    Number(source.row.analysis_version) !== draft.sourceAnalysisVersion
  )
    throw new SocialPostError(
      410,
      "SOURCE_REVOKED",
      "The reference or its company binding changed. Historical draft text is preserved, but reuse and export are blocked.",
    );
  if (
    (draft.reference as { permissionVersion?: string } | undefined)
      ?.permissionVersion !== source.permissionVersion
  )
    throw new SocialPostError(
      410,
      "SOURCE_REVOKED",
      "Reference permissions changed. Historical draft text is preserved, but reuse and export are blocked.",
    );
  return source;
}

export async function authorizeWorkerDraftReference(
  tx: AppTx,
  draft: {
    workspaceId: string;
    createdBy: string;
    sourcePostId: string;
    sourceRevisionId: string;
    sourceAnalysisId: string | null;
    sourceAnalysisVersion: number | null;
    datasetWorkspaceId: string;
    bindingVersion: number;
    reference?: unknown;
  },
) {
  await tx.execute(
    sql`SELECT id FROM identity_workspaces WHERE id=${draft.workspaceId} FOR UPDATE`,
  );
  await tx.execute(
    sql`SELECT id FROM dataset_workspaces WHERE id=${draft.datasetWorkspaceId} FOR UPDATE`,
  );
  const access = await tx.execute(
    sql`SELECT b.dataset_workspace_id,b.version AS binding_version FROM identity_memberships im JOIN identity_dataset_bindings b ON b.workspace_id=im.workspace_id AND b.enabled JOIN dataset_workspaces dw ON dw.id=b.dataset_workspace_id AND dw.enabled JOIN users u ON u.id=im.user_id JOIN dataset_memberships dm ON dm.workspace_id=dw.id AND dm.user_id=u.clerk_user_id AND dm.enabled WHERE im.workspace_id=${draft.workspaceId} AND im.user_id=${draft.createdBy} AND b.dataset_workspace_id=${draft.datasetWorkspaceId} AND b.version=${draft.bindingVersion} AND dm.role IN ('consumer','curator','administrator') LIMIT 1`,
  );
  const binding = sqlRows(access)[0];
  if (!binding)
    throw new SocialPostError(
      410,
      "SOURCE_REVOKED",
      "The initiator lost workspace or dataset access before generation.",
    );
  const loaded = await loadDatasetSource(
    tx,
    draft.datasetWorkspaceId,
    draft.sourcePostId,
  );
  if (
    loaded.row.current_revision_id !== draft.sourceRevisionId ||
    loaded.row.analysis_id !== draft.sourceAnalysisId ||
    Number(loaded.row.analysis_version) !== draft.sourceAnalysisVersion
  )
    throw new SocialPostError(
      410,
      "SOURCE_REVOKED",
      "The source revision or analysis changed before generation.",
    );
  if (
    (draft.reference as { permissionVersion?: string } | undefined)
      ?.permissionVersion !== loaded.permissionVersion
  )
    throw new SocialPostError(
      410,
      "SOURCE_REVOKED",
      "Reference permissions changed before generation.",
    );
  return loaded;
}

async function loadDatasetSource(
  tx: AppTx,
  datasetWorkspaceId: string,
  postId: string,
) {
  const rows = await tx.execute(
    sql`SELECT p.id,p.current_revision_id,p.suspended,p.deleted_at,p.created_at,r.observed,r.patterns,r.state,a.id AS analysis_id,a.version AS analysis_version,a.payload AS analysis_payload,a.created_at AS analysis_created_at,(SELECT jsonb_agg(jsonb_build_object('recordingId',s.id,'permissionVersion',s.permission_version) ORDER BY s.id) FROM dataset_evidence e JOIN dataset_recordings s ON s.id=e.recording_id AND s.workspace_id=e.workspace_id WHERE e.workspace_id=p.workspace_id AND e.post_id=p.id) AS permission_snapshot,EXISTS(SELECT 1 FROM dataset_evidence e JOIN dataset_recordings s ON s.id=e.recording_id AND s.workspace_id=e.workspace_id WHERE e.workspace_id=p.workspace_id AND e.post_id=p.id AND s.deleted_at IS NULL AND s.upload_state='ready' AND s.permissions->>'internalReview'='allowed' AND s.permissions->>'downstreamUse'='allowed' AND s.permissions->>'externalModel'='allowed') AND NOT EXISTS(SELECT 1 FROM dataset_evidence e JOIN dataset_recordings s ON s.id=e.recording_id AND s.workspace_id=e.workspace_id WHERE e.workspace_id=p.workspace_id AND e.post_id=p.id AND (s.deleted_at IS NOT NULL OR s.upload_state<>'ready' OR s.permissions->>'internalReview' IS DISTINCT FROM 'allowed' OR s.permissions->>'downstreamUse' IS DISTINCT FROM 'allowed' OR s.permissions->>'externalModel' IS DISTINCT FROM 'allowed')) AS permission_ok,EXISTS(SELECT 1 FROM dataset_duplicates d WHERE d.workspace_id=p.workspace_id AND (d.left_id=p.id OR d.right_id=p.id) AND d.state='open') AS has_duplicate FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id AND r.workspace_id=p.workspace_id LEFT JOIN LATERAL(SELECT * FROM dataset_post_analyses x WHERE x.workspace_id=p.workspace_id AND x.post_id=p.id AND x.revision_id=p.current_revision_id ORDER BY x.version DESC LIMIT 1)a ON true WHERE p.workspace_id=${datasetWorkspaceId} AND p.id=${postId} AND p.canonical_id IS NULL AND r.patterns IS NOT NULL AND r.observed->>'completeness'='complete' LIMIT 1`,
  );
  const row = sqlRows(rows)[0];
  if (
    !row ||
    row.suspended ||
    row.deleted_at ||
    row.state !== "approved" ||
    !row.permission_ok ||
    row.has_duplicate
  )
    throw new SocialPostError(
      404,
      "REFERENCE_UNAVAILABLE",
      "This reference is not available for drafting.",
    );
  if (!row.analysis_payload || !row.analysis_id)
    throw new SocialPostError(
      409,
      "ANALYSIS_REQUIRED",
      "Finish the reference analysis before drafting.",
    );
  const analysis = analysisPayloadSchema.safeParse(row.analysis_payload);
  const body = String((row.observed as Record<string, unknown>).body ?? "");
  if (!analysis.success || !validateAnalysisSpans(analysis.data, body))
    throw new SocialPostError(
      409,
      "ANALYSIS_INVALID",
      "Reference analysis needs review before drafting.",
    );
  const permissionSnapshot = (row.permission_snapshot ?? []) as Array<{
    recordingId: string;
    permissionVersion: number;
  }>;
  return {
    row,
    body,
    analysis: analysis.data,
    permissionSnapshot,
    permissionVersion: hash(permissionSnapshot),
  };
}

export async function requireAppWorkspace(
  tx: AppTx,
  actor: Actor,
  workspaceId: string,
) {
  return requireWorkspaceInTransaction(tx, actor, workspaceId, "member");
}
export async function assertDraftBrandCurrent(
  tx: AppTx,
  draft: { workspaceId: string; brandVersion: number; context: unknown },
) {
  const [profile] = await tx
    .select({ revision: brandProfiles.revision })
    .from(brandProfiles)
    .where(eq(brandProfiles.workspaceId, draft.workspaceId));
  if ((profile?.revision ?? 0) !== draft.brandVersion)
    throw new SocialPostError(
      409,
      "BRAND_CHANGED",
      "The confirmed company context changed. Confirm the current Brand Kit before reuse.",
    );
  const snapshot = draft.context as {
    assertions?: Array<{ id: string; revision: string }>;
    rules?: Array<{ id: string; kind: string; text: string }>;
  };
  for (const fact of snapshot.assertions ?? [])
    if (fact.id.startsWith("product:")) {
      const id = fact.id.slice(8);
      const [product] = await tx
        .select({ revision: brandProducts.revision })
        .from(brandProducts)
        .where(
          and(
            eq(brandProducts.id, id),
            eq(brandProducts.workspaceId, draft.workspaceId),
            isNull(brandProducts.archivedAt),
          ),
        );
      if (!product || String(product.revision) !== fact.revision)
        throw new SocialPostError(
          409,
          "BRAND_ASSERTION_CHANGED",
          "A selected product changed. Confirm the current product details before reuse.",
        );
    }
  const current = (
    await tx
      .select({
        id: brandRules.id,
        kind: brandRules.kind,
        text: brandRules.text,
      })
      .from(brandRules)
      .where(eq(brandRules.workspaceId, draft.workspaceId))
      .orderBy(brandRules.ordinal)
  ).map((rule) => ({
    ...rule,
    text: `${rule.kind === "do" ? "DO" : "DO NOT"}: ${rule.text}`,
  }));
  const captured = (snapshot.rules ?? []).map((rule) => ({
    id: rule.id,
    kind: rule.kind,
    text: rule.text,
  }));
  if (hash(current) !== hash(captured))
    throw new SocialPostError(
      409,
      "BRAND_RULES_CHANGED",
      "Mandatory brand rules changed. Confirm the current rules before reuse.",
    );
}
