import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { ZodError, z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { requireActor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  withWorkspaceMutationInDb,
} from "@/lib/auth/workspace";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import {
  assertDraftBrandCurrent,
  authorizeDatasetSource,
  authorizeDraftReference,
  checkDraftText,
  confirmedDraftContext,
  contextForPersistedDraft,
  cpLength,
  draftValidationReceipt,
  SocialPostError,
  sqlRows,
} from "@/lib/social-post-composition";
import {
  brandProducts,
  brandProfiles,
  brandRules,
} from "@/modules/brand/infrastructure/schema";
import { resolveDatasetBindingInTransaction } from "@/modules/identity/application/dataset-bindings";
import { SocialPostError as DomainSocialPostError } from "../domain/contracts";
import { postFormatting } from "../domain/validation";
import { type ModelManifest, validationHeadroom } from "../infrastructure/ai";
import type { SocialPostConfig } from "../infrastructure/config";
import { socialPostConfig } from "../infrastructure/config";
import {
  socialPostDraftCommands,
  socialPostDraftJobs,
  socialPostDraftRevisions,
  socialPostDraftSlots,
  socialPostDrafts,
} from "../infrastructure/schema";
import {
  acceptDraftRequest,
  createDraftRequest,
  editSlotRequest,
  exportDraftRequest,
  generateDraftRequest,
  refineDraftRequest,
  slotNumber,
  validateDraftRequest,
} from "./contracts";

const uuid = z.uuid();
const PRIVATE = {
  "Cache-Control": "private, no-store",
  Vary: "Cookie, Authorization",
  "Content-Type": "application/json",
};
const json = (data: unknown, status = 200) =>
  Response.json(
    { schemaVersion: 1, ...(data as Record<string, unknown>) },
    { status, headers: PRIVATE },
  );
async function body(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return {};
  let size = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 64 * 1024) {
      await reader.cancel();
      throw new SocialPostError(
        413,
        "BODY_TOO_LARGE",
        "Request body exceeds 64 KiB.",
      );
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new SocialPostError(
      400,
      "INVALID_JSON",
      "Expected a JSON request body.",
    );
  }
}
function fail(error: unknown) {
  if (error instanceof ZodError)
    return json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request fields are invalid.",
          issues: error.issues.map((x) => ({
            path: x.path,
            message: x.message,
          })),
        },
      },
      422,
    );
  if (error instanceof IdentityError)
    return json(
      { error: { code: error.code, message: error.message } },
      error.status,
    );
  if (error instanceof SocialPostError)
    return json(
      {
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
      },
      error.status,
    );
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "NOT_FOUND"
  )
    return json(
      { error: { code: "NOT_FOUND", message: "Resource not found." } },
      404,
    );
  return json(
    { error: { code: "INTERNAL", message: "Request could not be completed." } },
    500,
  );
}
function structureFor(
  payload: {
    sections: Array<{
      id: string;
      role: string;
      format: string;
      purpose: string;
      quote: string;
    }>;
  },
  roles?: string[],
) {
  const uniqueRoles = roles ? new Set(roles) : undefined;
  const seen = new Set<string>();
  const available = uniqueRoles
    ? payload.sections
        .filter((section) => {
          if (!uniqueRoles.has(section.role) || seen.has(section.role))
            return false;
          seen.add(section.role);
          return true;
        })
        .slice(0, 7)
    : payload.sections.slice(0, 7);
  return available.map((s) => ({
    id: s.id,
    role: s.role,
    format: s.format,
    purpose: s.purpose,
    quote: s.quote,
  }));
}
function simplify(
  draft: typeof socialPostDrafts.$inferSelect,
  slots: (typeof socialPostDraftSlots.$inferSelect)[],
) {
  const reference = draft.reference as {
    body: string;
    createdAt: string;
    sections: unknown[];
    revoked?: boolean;
  };
  return {
    id: draft.id,
    workspaceId: draft.workspaceId,
    sourcePostId: draft.sourcePostId,
    sourceRevisionId: draft.sourceRevisionId,
    sourceAnalysisId: draft.sourceAnalysisId,
    sourceAnalysisVersion: draft.sourceAnalysisVersion,
    bindingVersion: draft.bindingVersion,
    brandVersion: draft.brandVersion,
    mode: draft.mode,
    state: draft.state,
    sourceStatus: reference.revoked ? "revoked" : "available",
    reference,
    context: draft.context,
    brief: draft.brief,
    voice: draft.voice,
    structure: draft.structure,
    slots: slots.map((s) => ({
      slot: s.slot,
      text: s.text,
      revision: s.revision,
      validation: s.validation,
      acceptedAt: s.acceptedAt?.toISOString() ?? null,
    })),
    createdAt: draft.createdAt.toISOString(),
    updatedAt: draft.updatedAt.toISOString(),
  };
}
async function reserveValidationDispatch(
  db: AppDb,
  actor: Actor,
  workspaceId: string,
  draftId: string,
  slot: number,
  revision: number,
  config: SocialPostConfig,
) {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM identity_workspaces WHERE id=${workspaceId} FOR UPDATE`,
    );
    await requireWorkspaceInTransaction(tx, actor, workspaceId, "member");
    const [draft] = await tx
      .select()
      .from(socialPostDrafts)
      .where(
        and(
          eq(socialPostDrafts.id, draftId),
          eq(socialPostDrafts.workspaceId, workspaceId),
        ),
      );
    if (!draft) throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
    await assertDraftBrandCurrent(tx, draft);
    await authorizeDraftReference(tx, actor, workspaceId, draft);
    const [current] = await tx
      .select()
      .from(socialPostDraftSlots)
      .where(
        and(
          eq(socialPostDraftSlots.draftId, draftId),
          eq(socialPostDraftSlots.slot, slot),
        ),
      );
    if (!current || current.revision !== revision)
      throw new SocialPostError(
        409,
        "SLOT_CHANGED",
        "The slot changed before validation started.",
      );
    await tx.execute(
      sql`INSERT INTO social_post_draft_allowance(workspace_id,used,call_limit) VALUES(${workspaceId},0,${config.maxCalls}) ON CONFLICT(workspace_id) DO UPDATE SET call_limit=excluded.call_limit`,
    );
    const used = await tx.execute(
      sql`UPDATE social_post_draft_allowance SET used=used+1 WHERE workspace_id=${workspaceId} AND used<call_limit RETURNING used`,
    );
    if (!sqlRows(used).length)
      throw new SocialPostError(
        429,
        "DRAFT_CALL_ALLOWANCE_EXHAUSTED",
        "The dedicated draft call allowance is exhausted.",
      );
  });
}
async function activeDraftJob(tx: AppTx, draftId: string) {
  const [job] = await tx
    .select()
    .from(socialPostDraftJobs)
    .where(
      and(
        eq(socialPostDraftJobs.draftId, draftId),
        or(
          eq(socialPostDraftJobs.state, "pending"),
          eq(socialPostDraftJobs.state, "running"),
        ),
      ),
    )
    .orderBy(desc(socialPostDraftJobs.createdAt))
    .limit(1);
  return job ?? null;
}
async function safeDraft(
  tx: import("@/lib/db").AppTx,
  actor: Actor,
  draft: typeof socialPostDrafts.$inferSelect,
  slots: (typeof socialPostDraftSlots.$inferSelect)[],
) {
  let revoked = false;
  try {
    const source = await authorizeDatasetSource(
      tx,
      actor,
      draft.workspaceId,
      draft.sourcePostId,
    );
    revoked =
      source.binding.datasetWorkspaceId !== draft.datasetWorkspaceId ||
      source.binding.bindingVersion !== draft.bindingVersion ||
      source.row.current_revision_id !== draft.sourceRevisionId ||
      source.row.analysis_id !== draft.sourceAnalysisId ||
      Number(source.row.analysis_version) !== draft.sourceAnalysisVersion ||
      (draft.reference as { permissionVersion?: string })?.permissionVersion !==
        source.permissionVersion;
  } catch (error) {
    if (error instanceof SocialPostError || error instanceof IdentityError)
      revoked = true;
    else throw error;
  }
  const value = simplify(draft, slots);
  if (revoked) {
    value.sourceStatus = "revoked";
    value.state = "draft";
    value.reference = { ...value.reference, body: "", sections: [] };
    value.structure = [];
    value.slots = value.slots.map((slot) => ({
      ...slot,
      validation: null,
      acceptedAt: null,
    }));
  } else {
    try {
      await assertDraftBrandCurrent(tx, draft);
    } catch (error) {
      if (!(error instanceof SocialPostError)) throw error;
      value.state = "draft";
      value.slots = value.slots.map((slot) => ({
        ...slot,
        validation: null,
        acceptedAt: null,
      }));
    }
  }
  return value;
}

/** Receipts retain resource identities, never copies of reference content. Replays reload and authorize current resources. */
function receiptResponse(result: Record<string, unknown>, path: string[]) {
  if (path[0] === "context") return {};
  if (result.error) {
    const { code, message } = result.error as { code: string; message: string };
    return { error: { code, message } };
  }
  if (result.draft)
    return { draft: { id: (result.draft as { id: string }).id } };
  return result;
}

export function createSocialPostHandler(deps: {
  actor: () => Promise<Actor>;
  db: AppDb;
  config?: SocialPostConfig;
  validateText?: typeof checkDraftText;
  modelReady?: () => boolean;
}) {
  const config = deps.config ?? socialPostConfig();
  const validateText = deps.validateText ?? checkDraftText;
  const modelReady =
    deps.modelReady ??
    (() =>
      Boolean(
        process.env.OPENAI_API_KEY &&
          config.generatorModel &&
          config.checkerModel &&
          config.embeddingModel &&
          config.modelVersion &&
          Number.isSafeInteger(config.contextWindow) &&
          config.contextWindow > 0 &&
          Number.isSafeInteger(config.framingTokenReserve) &&
          config.framingTokenReserve > 0 &&
          Number.isSafeInteger(config.dimensions) &&
          config.dimensions > 0,
      ));
  const mutate = <T>(
    actor: Actor,
    workspaceId: string,
    required: "member" | "owner",
    run: (
      tx: import("@/lib/db").AppTx,
      context: import("@/lib/auth/workspace").WorkspaceContext,
    ) => Promise<T>,
  ) => withWorkspaceMutationInDb(deps.db, actor, workspaceId, required, run);
  const execute = async function handleSocialPostRequest(
    request: Request,
    path: string[],
  ) {
    try {
      const actor = await deps.actor();
      const db = deps.db;
      const [kind, id, action, slotParam] = path;
      if (!["GET", "HEAD"].includes(request.method)) {
        const origin = request.headers.get("origin");
        if (!origin || origin !== new URL(request.url).origin)
          throw new SocialPostError(
            403,
            "INVALID_ORIGIN",
            "Mutation origin must match this application.",
          );
        if (!z.uuid().safeParse(request.headers.get("idempotency-key")).success)
          throw new SocialPostError(
            400,
            "IDEMPOTENCY_KEY_REQUIRED",
            "Send a UUID Idempotency-Key for this mutation.",
          );
      }
      if (
        (request.method === "GET" || request.method === "POST") &&
        kind === "context"
      ) {
        const url = new URL(request.url);
        const contextInput =
          request.method === "POST"
            ? z
                .strictObject({
                  workspaceId: z.uuid(),
                  sourcePostId: z.uuid().optional(),
                })
                .parse(await body(request))
            : null;
        const workspaceId =
          contextInput?.workspaceId ??
          uuid.parse(url.searchParams.get("workspaceId"));
        const sourcePostId =
          contextInput?.sourcePostId ?? url.searchParams.get("sourcePostId");
        const result = await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${workspaceId} FOR SHARE`,
          );
          const binding = await resolveDatasetBindingInTransaction(
            tx,
            actor,
            workspaceId,
          );
          const profileRows = await tx.execute(
            sql`SELECT revision,fields,selling_mode,service_description FROM brand_profiles WHERE workspace_id=${workspaceId}`,
          );
          const profile = sqlRows(profileRows)[0];
          const fields = (profile?.fields ?? {}) as Record<
            string,
            { value?: unknown } | undefined
          >;
          const value = (input: unknown) =>
            typeof input === "string" ? input.trim() : "";
          const companyName = value(fields.name?.value);
          const businessSummary = value(
            profile?.selling_mode === "service"
              ? (profile.service_description as { value?: unknown } | null)
                  ?.value
              : fields.whatYouDo?.value,
          );
          const assertions = [
            ...(companyName ? [{ id: "companyName", text: companyName }] : []),
            ...(businessSummary
              ? [{ id: "businessSummary", text: businessSummary }]
              : []),
          ];
          const products = await tx
            .select({
              id: brandProducts.id,
              name: brandProducts.name,
              description: brandProducts.description,
              priceDisplay: brandProducts.priceDisplay,
            })
            .from(brandProducts)
            .where(
              and(
                eq(brandProducts.workspaceId, workspaceId),
                isNull(brandProducts.archivedAt),
              ),
            )
            .orderBy(brandProducts.createdAt);
          const rules = await tx
            .select({
              id: brandRules.id,
              kind: brandRules.kind,
              text: brandRules.text,
            })
            .from(brandRules)
            .where(eq(brandRules.workspaceId, workspaceId))
            .orderBy(brandRules.ordinal);
          const source = sourcePostId
            ? await authorizeDatasetSource(
                tx,
                actor,
                workspaceId,
                uuid.parse(sourcePostId),
              )
            : null;
          const needsCondensation =
            !!source &&
            (Array.from(source.body).length > 280 ||
              source.analysis.sections.length > 7);
          const proposedStructure = source
            ? structureFor(
                source.analysis,
                needsCondensation
                  ? Array.from(
                      new Set(
                        source.analysis.sections.map((section) => section.role),
                      ),
                    )
                  : undefined,
              )
            : [];
          const voice = value(fields.voice?.value);
          const audience = value(fields.whoBuys?.value);
          const productsAndServices =
            profile?.selling_mode === "service" && businessSummary
              ? [
                  {
                    id: "service:business",
                    text: businessSummary,
                    source: "Service profile",
                  },
                ]
              : products.map((product) => ({
                  id: `product:${product.id}`,
                  text: [
                    product.name,
                    product.description,
                    product.priceDisplay,
                  ]
                    .filter(Boolean)
                    .join(" — "),
                  source: "Active product",
                }));
          return {
            brandKit: {
              version: Number(profile?.revision ?? 0),
              assertions: [
                ...assertions.map((assertion) => ({
                  ...assertion,
                  source:
                    assertion.id === "companyName"
                      ? "Company name"
                      : "Business summary",
                })),
                ...productsAndServices,
              ],
              voice,
              audience,
              rules: rules.map((rule) => rule.text),
            },
            confirmationRequired: true,
            reference: source
              ? {
                  postId: sourcePostId,
                  revisionId: source.row.current_revision_id,
                  analysisId: source.row.analysis_id,
                  analysisVersion: source.row.analysis_version,
                  body: source.body,
                  proposedStructure,
                  needsCondensation,
                }
              : null,
            bindingVersion: binding.bindingVersion,
          };
        });
        return json({
          ...result,
          allowance: await draftingAllowance(db, workspaceId, config),
        });
      }
      if (request.method === "GET" && kind === "capabilities") {
        const workspaceId = uuid.parse(
          new URL(request.url).searchParams.get("workspaceId"),
        );
        const hasCompanyContext = await db.transaction(async (tx) => {
          await resolveDatasetBindingInTransaction(tx, actor, workspaceId);
          const [profile] = await tx
            .select()
            .from(brandProfiles)
            .where(eq(brandProfiles.workspaceId, workspaceId));
          const fields = (profile?.fields ?? {}) as Record<
            string,
            { value?: unknown } | undefined
          >;
          const summary =
            profile?.sellingMode === "service"
              ? (profile.serviceDescription as { value?: unknown } | null)
                  ?.value
              : fields.whatYouDo?.value;
          return (
            typeof fields.name?.value === "string" &&
            !!fields.name.value.trim() &&
            typeof summary === "string" &&
            !!summary.trim()
          );
        });
        const allowance = await draftingAllowance(db, workspaceId, config);
        const missing = [
          ...(!config.enabled ? ["pilot_disabled_or_no_call_allowance"] : []),
          ...(!config.workspaceAllowlist.includes(workspaceId)
            ? ["workspace_not_allowlisted"]
            : []),
          ...(!modelReady() ? ["model_unavailable_or_manifest_invalid"] : []),
          ...(!hasCompanyContext
            ? ["company_context_requires_manual_confirmation"]
            : []),
          ...(allowance.used >= allowance.limit
            ? ["pilot_allowance_exhausted"]
            : []),
        ];
        return json({ available: missing.length === 0, missing, allowance });
      }
      if (request.method === "GET" && kind === "drafts" && !id) {
        const workspaceId = uuid.parse(
          new URL(request.url).searchParams.get("workspaceId"),
        );
        const items = await db.transaction(async (tx) => {
          await requireWorkspaceInTransaction(tx, actor, workspaceId, "member");
          const drafts = await tx
            .select()
            .from(socialPostDrafts)
            .where(eq(socialPostDrafts.workspaceId, workspaceId))
            .orderBy(desc(socialPostDrafts.updatedAt))
            .limit(50);
          return Promise.all(
            drafts.map(async (d) =>
              safeDraft(
                tx,
                actor,
                d,
                await tx
                  .select()
                  .from(socialPostDraftSlots)
                  .where(eq(socialPostDraftSlots.draftId, d.id)),
              ),
            ),
          );
        });
        return json({ items, nextCursor: null });
      }
      if (request.method === "POST" && kind === "drafts" && !id) {
        const input = createDraftRequest.parse(await body(request));
        if (
          !config.enabled ||
          !config.workspaceAllowlist.includes(input.workspaceId) ||
          !modelReady()
        )
          throw new SocialPostError(
            503,
            "DRAFTING_UNAVAILABLE",
            "Drafting is not enabled for this workspace.",
          );
        const draft = await mutate(
          actor,
          input.workspaceId,
          "member",
          async (tx) => {
            const source = await authorizeDatasetSource(
              tx,
              actor,
              input.workspaceId,
              input.sourcePostId,
            );
            if (
              source.row.current_revision_id !== input.expectedSourceRevision ||
              source.row.analysis_id !== input.expectedAnalysisId
            )
              throw new SocialPostError(
                409,
                "SOURCE_CHANGED",
                "The reference changed. Review its current analysis.",
              );
            const [profile] = await tx
              .select({
                revision: brandProfiles.revision,
                fields: brandProfiles.fields,
                sellingMode: brandProfiles.sellingMode,
                serviceDescription: brandProfiles.serviceDescription,
              })
              .from(brandProfiles)
              .where(eq(brandProfiles.workspaceId, input.workspaceId));
            if ((profile?.revision ?? 0) !== input.expectedBrandVersion)
              throw new SocialPostError(
                409,
                "BRAND_CHANGED",
                "Brand context changed. Review the updated prefill.",
              );
            const fields = (profile?.fields ?? {}) as Record<
              string,
              { value?: unknown } | undefined
            >;
            const value = (item: unknown) =>
              typeof item === "string" ? item.trim() : "";
            const brandCompanyName = value(fields.name?.value),
              manualCompanyName =
                input.supportingContext.companyName?.trim() ?? "";
            const brandBusinessSummary = value(
                profile?.sellingMode === "service"
                  ? (profile.serviceDescription as { value?: unknown } | null)
                      ?.value
                  : fields.whatYouDo?.value,
              ),
              manualBusinessSummary =
                input.supportingContext.businessSummary?.trim() ?? "";
            const companyName = manualCompanyName || brandCompanyName,
              businessSummary = manualBusinessSummary || brandBusinessSummary;
            const built = [
              ...(companyName
                ? [
                    {
                      id: "companyName",
                      text: companyName,
                      origin: manualCompanyName ? "user" : "brand_kit",
                      confirmed: true as const,
                      revision: String(profile?.revision ?? 0),
                      permissionVersion: manualCompanyName
                        ? "confirmed-by-actor"
                        : `brand:${profile?.revision ?? 0}`,
                      kind: "identity" as const,
                      confirmedBy: actor.userId,
                    },
                  ]
                : []),
              ...(businessSummary
                ? [
                    {
                      id: "businessSummary",
                      text: businessSummary,
                      origin: manualBusinessSummary ? "user" : "brand_kit",
                      confirmed: true as const,
                      revision: String(profile?.revision ?? 0),
                      permissionVersion: manualBusinessSummary
                        ? "confirmed-by-actor"
                        : `brand:${profile?.revision ?? 0}`,
                      kind: "business_summary" as const,
                      confirmedBy: actor.userId,
                    },
                  ]
                : []),
            ];
            for (const assertion of built)
              if (!input.confirmedAssertions.includes(assertion.id))
                throw new SocialPostError(
                  422,
                  "CONTEXT_CONFIRMATION_REQUIRED",
                  "Confirm the company name and business summary or add them manually.",
                );
            const selectedIds = input.confirmedAssertions.filter(
              (id) => id.startsWith("product:") || id.startsWith("service:"),
            );
            if (
              selectedIds.filter((id) => id.startsWith("product:")).length > 1
            )
              throw new SocialPostError(
                422,
                "SELECT_ONE_PRODUCT",
                "Select one product per draft so its claims stay scoped to that product.",
              );
            const selectedProducts =
              profile?.sellingMode === "service"
                ? []
                : await tx
                    .select({
                      id: brandProducts.id,
                      name: brandProducts.name,
                      description: brandProducts.description,
                      priceDisplay: brandProducts.priceDisplay,
                      revision: brandProducts.revision,
                    })
                    .from(brandProducts)
                    .where(
                      and(
                        eq(brandProducts.workspaceId, input.workspaceId),
                        isNull(brandProducts.archivedAt),
                      ),
                    );
            const supportedIds = new Set([
              "companyName",
              "businessSummary",
              ...selectedProducts.map((product) => `product:${product.id}`),
              ...(profile?.sellingMode === "service"
                ? ["service:business"]
                : []),
            ]);
            if (input.confirmedAssertions.some((id) => !supportedIds.has(id)))
              throw new SocialPostError(
                422,
                "UNKNOWN_ASSERTION",
                "One or more selected company assertions are unavailable.",
              );
            const chosen = selectedIds.map((id) => {
              const key = id.slice(id.indexOf(":") + 1);
              if (
                id.startsWith("service:") &&
                profile?.sellingMode === "service"
              )
                return {
                  id,
                  text: businessSummary,
                  origin: "brand_kit",
                  confirmed: true as const,
                  revision: String(profile.revision),
                  permissionVersion: `brand:${profile.revision}`,
                  kind: "support" as const,
                  confirmedBy: actor.userId,
                  productId: null,
                };
              const product = selectedProducts.find((p) => p.id === key);
              if (!product)
                throw new SocialPostError(
                  409,
                  "BRAND_ASSERTION_CHANGED",
                  "A selected product is no longer available.",
                );
              return {
                id,
                text: [product.name, product.description, product.priceDisplay]
                  .filter(Boolean)
                  .join(" — "),
                origin: "brand_kit",
                confirmed: true as const,
                revision: String(product.revision),
                permissionVersion: `brand:${profile?.revision ?? 0}`,
                kind: "support" as const,
                confirmedBy: actor.userId,
                productId: product.id,
              };
            });
            const extra = input.additionalAssertions.map((text, i) => ({
              id: `user-${i + 1}`,
              text,
              origin: "user",
              confirmed: true as const,
              revision: "user-confirmed",
              permissionVersion: "confirmed-by-actor",
              kind: "support" as const,
              confirmedBy: actor.userId,
            }));
            if (!companyName || !businessSummary)
              throw new SocialPostError(
                422,
                "CONTEXT_REQUIRED",
                "Confirm or supply both the company name and business summary.",
              );
            const needsCondensation =
              cpLength(source.body) > 280 ||
              source.analysis.sections.length > 7;
            const structure = structureFor(
              source.analysis,
              needsCondensation ? input.condensedRoles : undefined,
            );
            if (
              !input.structureConfirmed ||
              (needsCondensation && !input.condensedRoles?.length)
            )
              throw new SocialPostError(
                422,
                "STRUCTURE_CONFIRMATION_REQUIRED",
                "Confirm the proposed condensed structure before drafting.",
                { proposedStructure: structure },
              );
            if (
              needsCondensation &&
              input.condensedRoles &&
              JSON.stringify(structure.map((section) => section.role)) !==
                JSON.stringify(input.condensedRoles)
            )
              throw new SocialPostError(
                422,
                "STRUCTURE_CONFIRMATION_REQUIRED",
                "Use the proposed roles in their source order.",
              );
            if (!structure.length)
              throw new SocialPostError(
                422,
                "STRUCTURE_REQUIRED",
                "The analyzed reference has no usable structure.",
              );
            const reference = {
              formatting: postFormatting(
                needsCondensation
                  ? structure.map((section) => section.quote).join("\n")
                  : source.body,
              ),
              body: source.body,
              createdAt: String(source.row.created_at ?? ""),
              sections: structure,
              permissionVersion: source.permissionVersion,
              permissionSnapshot: source.permissionSnapshot,
            };
            const rules = (
              await tx
                .select({
                  id: brandRules.id,
                  kind: brandRules.kind,
                  text: brandRules.text,
                })
                .from(brandRules)
                .where(eq(brandRules.workspaceId, input.workspaceId))
                .orderBy(brandRules.ordinal)
            ).map((rule) => ({
              ...rule,
              kind: rule.kind as "do" | "dont",
              text: `${rule.kind === "do" ? "DO" : "DO NOT"}: ${rule.text}`,
              revision: String(input.expectedBrandVersion),
            }));
            if (cpLength(source.body) > Math.min(5000, config.maxSourceChars))
              throw new SocialPostError(
                422,
                "REFERENCE_TOO_LONG",
                "This reference is too long for the drafting checker. Choose a shorter source.",
              );
            const draftId = randomUUID(),
              confirmedAt = new Date(),
              modelManifest: ModelManifest = {
                version: config.modelVersion,
                inputBudgetVersion: "utf8-bytes-v1",
                generationId: config.generatorModel,
                checkerId: config.checkerModel,
                embeddingId: config.embeddingModel,
                dimensions: config.dimensions,
                contextWindow: config.contextWindow,
                framingTokenReserve: config.framingTokenReserve,
              };
            const composition = confirmedDraftContext({
              draftId,
              workspaceId: input.workspaceId,
              actorId: actor.userId,
              brandVersion: input.expectedBrandVersion,
              bindingVersion: source.binding.bindingVersion,
              productId:
                chosen.find((item) => item.productId)?.productId ?? null,
              modelVersion: config.modelVersion,
              brief: input.brief,
              voice: input.voice,
              assertions: [...built, ...chosen, ...extra],
              rules,
              supportingContext: input.supportingContext,
              sourcePostId: input.sourcePostId,
              sourceRevisionId: input.expectedSourceRevision,
              sourceAnalysisId: String(source.row.analysis_id),
              sourceAnalysisVersion: Number(source.row.analysis_version),
              sourcePermissionVersion: `${source.binding.bindingVersion}:${source.permissionVersion}`,
              sourceBody: source.body,
              sourceFormatting: reference.formatting,
              sourceAuthor:
                String(
                  (source.row.observed as Record<string, unknown>).author ?? "",
                ) || null,
              sourceStructure: structure.map(({ role, format, purpose }) => ({
                role: role as
                  | "hook"
                  | "setup"
                  | "problem"
                  | "insight"
                  | "evidence"
                  | "takeaway"
                  | "cta",
                format: format as "paragraph" | "list" | "line",
                purpose,
              })),
              confirmedAt,
            });
            try {
              validationHeadroom(composition, modelManifest);
            } catch (error) {
              if (error instanceof DomainSocialPostError)
                throw new SocialPostError(
                  error.status ?? 422,
                  error.code,
                  "The confirmed context is too large for safe validation. Shorten the reference or context and try again.",
                );
              throw error;
            }
            const context = {
              assertions: [...built, ...chosen, ...extra],
              supportingContext: input.supportingContext,
              rules,
              productId:
                chosen.find((item) => item.productId)?.productId ?? null,
              confirmation: {
                confirmedAt: confirmedAt.toISOString(),
                modelVersion: config.modelVersion,
              },
            };
            const [saved] = await tx
              .insert(socialPostDrafts)
              .values({
                id: draftId,
                workspaceId: input.workspaceId,
                createdBy: actor.userId,
                sourcePostId: input.sourcePostId,
                sourceRevisionId: input.expectedSourceRevision,
                sourceAnalysisId: String(source.row.analysis_id),
                sourceAnalysisVersion: Number(source.row.analysis_version),
                datasetWorkspaceId: source.binding.datasetWorkspaceId,
                bindingVersion: source.binding.bindingVersion,
                brandVersion: input.expectedBrandVersion,
                mode: "reference_adaptation",
                state: "draft",
                reference,
                context,
                brief: input.brief,
                voice: input.voice,
                structure,
              })
              .returning();
            await tx.insert(socialPostDraftSlots).values(
              [1, 2, 3].map((slot) => ({
                draftId: saved.id,
                slot,
                text: "",
                revision: 1,
              })),
            );
            const slots = await tx
              .select()
              .from(socialPostDraftSlots)
              .where(eq(socialPostDraftSlots.draftId, saved.id));
            return simplify(saved, slots);
          },
        );
        return json({ draft }, 201);
      }
      if (request.method === "GET" && kind === "drafts" && id && !action) {
        const workspaceId = uuid.parse(
          new URL(request.url).searchParams.get("workspaceId"),
        );
        const result = await db.transaction(async (tx) => {
          await requireWorkspaceInTransaction(tx, actor, workspaceId, "member");
          const [d] = await tx
            .select()
            .from(socialPostDrafts)
            .where(
              and(
                eq(socialPostDrafts.id, uuid.parse(id)),
                eq(socialPostDrafts.workspaceId, workspaceId),
              ),
            );
          if (!d)
            throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
          const draft = await safeDraft(
            tx,
            actor,
            d,
            await tx
              .select()
              .from(socialPostDraftSlots)
              .where(eq(socialPostDraftSlots.draftId, d.id)),
          );
          const [latestJob] = await tx
            .select()
            .from(socialPostDraftJobs)
            .where(eq(socialPostDraftJobs.draftId, d.id))
            .orderBy(desc(socialPostDraftJobs.createdAt))
            .limit(1);
          return {
            draft,
            latestJob: latestJob ?? null,
            allowance: await draftingAllowance(tx, workspaceId, config),
          };
        });
        return json(result);
      }
      if (
        request.method === "POST" &&
        kind === "drafts" &&
        id &&
        action === "generate"
      ) {
        const input = generateDraftRequest.parse(await body(request));
        const job = await mutate(
          actor,
          input.workspaceId,
          "member",
          async (tx) => {
            const [d] = await tx
              .select()
              .from(socialPostDrafts)
              .where(
                and(
                  eq(socialPostDrafts.id, uuid.parse(id)),
                  eq(socialPostDrafts.workspaceId, input.workspaceId),
                ),
              );
            if (!d)
              throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
            const active = await activeDraftJob(tx, d.id);
            if (active) {
              if (active.operation === "generate") return active;
              throw new SocialPostError(
                409,
                "JOB_IN_PROGRESS",
                "A different draft operation is already running.",
              );
            }
            const source = await authorizeDraftReference(
              tx,
              actor,
              input.workspaceId,
              d,
            );
            const details = (d.context ?? {}) as {
              supportingContext?: {
                personalExperience?: string;
                customerResult?: string;
                metric?: string;
              };
            };
            const support = details.supportingContext ?? {};
            const missing = source.analysis.requires.filter((requirement) =>
              requirement === "personal_experience"
                ? !support.personalExperience?.trim()
                : requirement === "customer_result"
                  ? !support.customerResult?.trim()
                  : !support.metric?.trim(),
            );
            if (missing.length)
              throw new SocialPostError(
                422,
                "SUPPORTING_CONTEXT_REQUIRED",
                "Add the missing factual context before generation.",
                {
                  missing: missing.map((requirement) => ({
                    requirement,
                    prompt:
                      requirement === "personal_experience"
                        ? "What first-hand experience should this draw on?"
                        : requirement === "customer_result"
                          ? "What verified customer result may be stated?"
                          : "What verified metric, units and timeframe may be stated?",
                  })),
                },
              );
            if (
              !config.enabled ||
              !modelReady() ||
              !config.workspaceAllowlist.includes(input.workspaceId)
            )
              throw new SocialPostError(
                503,
                "DRAFTING_UNAVAILABLE",
                "Drafting is not enabled for this workspace.",
              );
            const [j] = await tx
              .insert(socialPostDraftJobs)
              .values({
                draftId: d.id,
                workspaceId: input.workspaceId,
                createdBy: actor.userId,
                operation: "generate",
              })
              .returning();
            return j;
          },
        );
        return json({ job }, 202);
      }
      if (
        request.method === "POST" &&
        kind === "drafts" &&
        id &&
        action === "refine"
      ) {
        const input = refineDraftRequest.parse(await body(request));
        const job = await mutate(
          actor,
          input.workspaceId,
          "member",
          async (tx) => {
            const [d] = await tx
              .select()
              .from(socialPostDrafts)
              .where(
                and(
                  eq(socialPostDrafts.id, uuid.parse(id)),
                  eq(socialPostDrafts.workspaceId, input.workspaceId),
                ),
              );
            if (!d)
              throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
            const active = await activeDraftJob(tx, d.id);
            if (active) {
              if (
                active.operation === "refine" &&
                active.slot === input.slot &&
                active.instructions === input.instructions
              )
                return active;
              throw new SocialPostError(
                409,
                "JOB_IN_PROGRESS",
                "A different draft operation is already running.",
              );
            }
            const [s] = await tx
              .select()
              .from(socialPostDraftSlots)
              .where(
                and(
                  eq(socialPostDraftSlots.draftId, d.id),
                  eq(socialPostDraftSlots.slot, input.slot),
                ),
              );
            if (!s?.text)
              throw new SocialPostError(
                409,
                "SLOT_EMPTY",
                "Generate a draft before refining it.",
              );
            const source = await authorizeDraftReference(
              tx,
              actor,
              input.workspaceId,
              d,
            );
            const details = d.context as {
              supportingContext?: {
                personalExperience?: string;
                customerResult?: string;
                metric?: string;
              };
            };
            const support = details.supportingContext ?? {};
            const missing = source.analysis.requires.filter((requirement) =>
              requirement === "personal_experience"
                ? !support.personalExperience?.trim()
                : requirement === "customer_result"
                  ? !support.customerResult?.trim()
                  : !support.metric?.trim(),
            );
            if (missing.length)
              throw new SocialPostError(
                422,
                "SUPPORTING_CONTEXT_REQUIRED",
                "Add the missing factual context before refining.",
                { missing },
              );
            if (
              !config.enabled ||
              !modelReady() ||
              !config.workspaceAllowlist.includes(input.workspaceId)
            )
              throw new SocialPostError(
                503,
                "DRAFTING_UNAVAILABLE",
                "Drafting is not enabled for this workspace.",
              );
            const [j] = await tx
              .insert(socialPostDraftJobs)
              .values({
                draftId: d.id,
                workspaceId: input.workspaceId,
                createdBy: actor.userId,
                operation: "refine",
                slot: input.slot,
                instructions: input.instructions,
              })
              .returning();
            return j;
          },
        );
        return json({ job }, 202);
      }
      if (request.method === "GET" && kind === "jobs" && id) {
        const workspaceId = uuid.parse(
          new URL(request.url).searchParams.get("workspaceId"),
        );
        await mutate(actor, workspaceId, "member", async () => {});
        const [job] = await db
          .select()
          .from(socialPostDraftJobs)
          .where(
            and(
              eq(socialPostDraftJobs.id, uuid.parse(id)),
              eq(socialPostDraftJobs.workspaceId, workspaceId),
            ),
          );
        if (!job) throw new SocialPostError(404, "NOT_FOUND", "Job not found.");
        return json({ job });
      }
      if (
        request.method === "PATCH" &&
        kind === "drafts" &&
        id &&
        action === "slots" &&
        slotParam
      ) {
        const slot = slotNumber.parse(Number(slotParam)),
          input = editSlotRequest.parse(await body(request));
        const result = await mutate(
          actor,
          input.workspaceId,
          "member",
          async (tx) => {
            const [d] = await tx
              .select()
              .from(socialPostDrafts)
              .where(
                and(
                  eq(socialPostDrafts.id, uuid.parse(id)),
                  eq(socialPostDrafts.workspaceId, input.workspaceId),
                ),
              );
            if (!d)
              throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
            await authorizeDraftReference(tx, actor, input.workspaceId, d);
            await tx.execute(
              sql`SELECT draft_id FROM social_post_draft_slots WHERE draft_id=${d.id} AND slot=${slot} FOR UPDATE`,
            );
            const [s] = await tx
              .select()
              .from(socialPostDraftSlots)
              .where(
                and(
                  eq(socialPostDraftSlots.draftId, d.id),
                  eq(socialPostDraftSlots.slot, slot),
                ),
              );
            if (!s || s.revision !== input.expectedRevision)
              throw new SocialPostError(
                409,
                "REVISION_CONFLICT",
                "This draft changed. Reload before saving.",
              );
            const revision = s.revision + 1;
            await tx.insert(socialPostDraftRevisions).values({
              draftId: d.id,
              slot,
              revision,
              text: input.text,
              actorId: actor.userId,
            });
            await tx
              .update(socialPostDraftSlots)
              .set({
                text: input.text,
                revision,
                validation: null,
                acceptedAt: null,
              })
              .where(
                and(
                  eq(socialPostDraftSlots.draftId, d.id),
                  eq(socialPostDraftSlots.slot, slot),
                ),
              );
            await tx
              .update(socialPostDrafts)
              .set({ state: "draft", updatedAt: new Date() })
              .where(eq(socialPostDrafts.id, d.id));
            const slots = await tx
              .select()
              .from(socialPostDraftSlots)
              .where(eq(socialPostDraftSlots.draftId, d.id));
            return simplify(d, slots);
          },
        );
        return json({ draft: result });
      }
      if (
        request.method === "POST" &&
        kind === "drafts" &&
        id &&
        action === "validate"
      ) {
        const input = validateDraftRequest.parse(await body(request));
        if (
          !config.enabled ||
          !config.workspaceAllowlist.includes(input.workspaceId) ||
          !modelReady()
        )
          throw new SocialPostError(
            503,
            "DRAFTING_UNAVAILABLE",
            "Draft validation is not enabled for this workspace.",
          );
        const snapshot = await mutate(
          actor,
          input.workspaceId,
          "member",
          async (tx) => {
            const [d] = await tx
              .select()
              .from(socialPostDrafts)
              .where(
                and(
                  eq(socialPostDrafts.id, uuid.parse(id)),
                  eq(socialPostDrafts.workspaceId, input.workspaceId),
                ),
              );
            if (!d)
              throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
            await assertDraftBrandCurrent(tx, d);
            const source = await authorizeDraftReference(
              tx,
              actor,
              input.workspaceId,
              d,
            );
            const slots = await tx
              .select()
              .from(socialPostDraftSlots)
              .where(eq(socialPostDraftSlots.draftId, d.id));
            return { draft: d, source, slots };
          },
        );
        const nonempty = snapshot.slots.filter((slot) => slot.text.length > 0);
        if (input.slot === undefined && nonempty.length !== 1)
          throw new SocialPostError(
            422,
            "SLOT_REQUIRED",
            "Validate one slot per request; include its slot number.",
          );
        if (
          input.slot !== undefined &&
          !nonempty.some((slot) => slot.slot === input.slot)
        )
          throw new SocialPostError(
            409,
            "SLOT_EMPTY",
            "The selected slot has no text to validate.",
          );
        const context = contextForPersistedDraft(
          snapshot.draft,
          snapshot.source,
          config.modelVersion,
        );
        const validation: Array<{
          slot: number;
          revision: number;
          passed: boolean;
          checkedAt: string;
          receipt: string;
          factualSupport: unknown;
          rules: unknown;
          copyFidelity: unknown;
          structureFidelity: unknown;
        }> = [];
        for (const slot of snapshot.slots) {
          if (
            (input.slot !== undefined && slot.slot !== input.slot) ||
            !slot.text
          )
            continue;
          await reserveValidationDispatch(
            db,
            actor,
            input.workspaceId,
            snapshot.draft.id,
            slot.slot,
            slot.revision,
            config,
          );
          const result = await validateText(context, slot.text);
          validation.push({
            slot: slot.slot,
            revision: slot.revision,
            ...result,
            receipt: draftValidationReceipt(context, slot.text, config),
          });
        }
        const saved = await mutate(
          actor,
          input.workspaceId,
          "member",
          async (tx) => {
            const [d] = await tx
              .select()
              .from(socialPostDrafts)
              .where(
                and(
                  eq(socialPostDrafts.id, uuid.parse(id)),
                  eq(socialPostDrafts.workspaceId, input.workspaceId),
                ),
              );
            if (!d)
              throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
            await assertDraftBrandCurrent(tx, d);
            await authorizeDraftReference(tx, actor, input.workspaceId, d);
            for (const item of validation) {
              const [current] = await tx
                .select()
                .from(socialPostDraftSlots)
                .where(
                  and(
                    eq(socialPostDraftSlots.draftId, d.id),
                    eq(socialPostDraftSlots.slot, item.slot),
                  ),
                );
              if (!current || current.revision !== item.revision)
                throw new SocialPostError(
                  409,
                  "SLOT_CHANGED",
                  "A draft changed during validation. Validate again.",
                );
              await tx
                .update(socialPostDraftSlots)
                .set({ validation: item, acceptedAt: null })
                .where(
                  and(
                    eq(socialPostDraftSlots.draftId, d.id),
                    eq(socialPostDraftSlots.slot, item.slot),
                    eq(socialPostDraftSlots.revision, item.revision),
                  ),
                );
            }
            return validation;
          },
        );
        return json({ validation: saved });
      }
      if (
        request.method === "POST" &&
        kind === "drafts" &&
        id &&
        action === "accept"
      ) {
        const input = acceptDraftRequest.parse(await body(request));
        const result = await mutate(
          actor,
          input.workspaceId,
          "member",
          async (tx) => {
            const [d] = await tx
              .select()
              .from(socialPostDrafts)
              .where(
                and(
                  eq(socialPostDrafts.id, uuid.parse(id)),
                  eq(socialPostDrafts.workspaceId, input.workspaceId),
                ),
              );
            if (!d)
              throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
            const source = await authorizeDraftReference(
              tx,
              actor,
              input.workspaceId,
              d,
            );
            await assertDraftBrandCurrent(tx, d);
            const currentContext = contextForPersistedDraft(
              d,
              source,
              config.modelVersion,
            );
            await tx.execute(
              sql`SELECT draft_id FROM social_post_draft_slots WHERE draft_id=${d.id} AND slot=${input.slot} FOR UPDATE`,
            );
            const [s] = await tx
              .select()
              .from(socialPostDraftSlots)
              .where(
                and(
                  eq(socialPostDraftSlots.draftId, d.id),
                  eq(socialPostDraftSlots.slot, input.slot),
                ),
              );
            if (
              !s ||
              s.revision !== input.expectedRevision ||
              !s.validation ||
              (s.validation as { passed?: boolean }).passed !== true ||
              (s.validation as { receipt?: string }).receipt !==
                draftValidationReceipt(currentContext, s.text, config) ||
              cpLength(s.text) > 280
            )
              throw new SocialPostError(
                409,
                "VALIDATION_REQUIRED",
                "Save and validate this slot before accepting it.",
              );
            const acceptedAt = new Date();
            await tx
              .update(socialPostDraftSlots)
              .set({ acceptedAt })
              .where(
                and(
                  eq(socialPostDraftSlots.draftId, d.id),
                  eq(socialPostDraftSlots.slot, input.slot),
                ),
              );
            await tx
              .update(socialPostDrafts)
              .set({ state: "accepted", updatedAt: acceptedAt })
              .where(eq(socialPostDrafts.id, d.id));
            return {
              draftId: d.id,
              slot: s.slot,
              revision: s.revision,
              text: s.text,
              acceptedAt: acceptedAt.toISOString(),
            };
          },
        );
        return json({ acceptance: result });
      }
      if (
        request.method === "POST" &&
        kind === "drafts" &&
        id &&
        action === "export"
      ) {
        const input = exportDraftRequest.parse(await body(request));
        const result = await mutate(
          actor,
          input.workspaceId,
          "member",
          async (tx) => {
            const [d] = await tx
              .select()
              .from(socialPostDrafts)
              .where(
                and(
                  eq(socialPostDrafts.id, uuid.parse(id)),
                  eq(socialPostDrafts.workspaceId, input.workspaceId),
                ),
              );
            if (!d)
              throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
            const source = await authorizeDraftReference(
              tx,
              actor,
              input.workspaceId,
              d,
            );
            await assertDraftBrandCurrent(tx, d);
            const currentContext = contextForPersistedDraft(
              d,
              source,
              config.modelVersion,
            );
            await tx.execute(
              sql`SELECT draft_id FROM social_post_draft_slots WHERE draft_id=${d.id} AND slot=${input.slot} FOR UPDATE`,
            );
            const [s] = await tx
              .select()
              .from(socialPostDraftSlots)
              .where(
                and(
                  eq(socialPostDraftSlots.draftId, d.id),
                  eq(socialPostDraftSlots.slot, input.slot),
                ),
              );
            if (
              !s?.acceptedAt ||
              !s.validation ||
              (s.validation as { passed?: boolean }).passed !== true ||
              (s.validation as { receipt?: string }).receipt !==
                draftValidationReceipt(currentContext, s.text, config) ||
              cpLength(s.text) > 280
            )
              throw new SocialPostError(
                409,
                "ACCEPTANCE_REQUIRED",
                "Accept a validated slot before export.",
              );
            return {
              text: s.text,
              sourceReference: {
                postId: d.sourcePostId,
                revisionId: d.sourceRevisionId,
                analysisId: d.sourceAnalysisId,
              },
              acceptedAt: s.acceptedAt.toISOString(),
            };
          },
        );
        return json(result);
      }
      return json(
        { error: { code: "NOT_FOUND", message: "Endpoint not found." } },
        404,
      );
    } catch (error) {
      return fail(error);
    }
  };
  const idempotentSocialPostRequest = async (
    request: Request,
    path: string[],
  ) => {
    if (["GET", "HEAD"].includes(request.method)) return execute(request, path);
    try {
      const actor = await deps.actor();
      const origin = request.headers.get("origin");
      if (!origin || origin !== new URL(request.url).origin)
        throw new SocialPostError(
          403,
          "INVALID_ORIGIN",
          "Mutation origin must match this application.",
        );
      const key = z.uuid().parse(request.headers.get("idempotency-key"));
      const raw = await request.clone().text();
      if (new TextEncoder().encode(raw).byteLength > 64 * 1024)
        throw new SocialPostError(
          413,
          "BODY_TOO_LARGE",
          "Request body exceeds 64 KiB.",
        );
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new SocialPostError(
          400,
          "INVALID_JSON",
          "Expected a JSON request body.",
        );
      }
      const workspaceId = z
        .uuid()
        .parse((payload as { workspaceId?: unknown })?.workspaceId);
      const bodyHash = createHash("sha256")
        .update(`${request.method}\n${path.join("/")}\n${raw}`)
        .digest("hex");
      const disposition = await deps.db.transaction(async (tx) => {
        await requireWorkspaceInTransaction(tx, actor, workspaceId, "member");
        const [inserted] = await tx
          .insert(socialPostDraftCommands)
          .values({ workspaceId, actorId: actor.userId, key, bodyHash })
          .onConflictDoNothing()
          .returning();
        if (inserted) return { created: true as const };
        const [old] = await tx
          .select()
          .from(socialPostDraftCommands)
          .where(
            and(
              eq(socialPostDraftCommands.workspaceId, workspaceId),
              eq(socialPostDraftCommands.actorId, actor.userId),
              eq(socialPostDraftCommands.key, key),
            ),
          );
        if (!old || old.bodyHash !== bodyHash)
          throw new SocialPostError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "This Idempotency-Key was already used with a different request.",
          );
        if (old.responseStatus === null || old.response === null)
          throw new SocialPostError(
            409,
            "REQUEST_IN_PROGRESS",
            "This request is already processing. Check its job before retrying.",
          );
        return {
          created: false as const,
          status: old.responseStatus,
          response: old.response,
        };
      });
      if (!disposition.created) {
        if (disposition.status >= 400)
          return json(disposition.response, disposition.status);
        if (path[0] === "context") return execute(request, path);
        const cached = disposition.response as Record<string, unknown>;
        if (path[0] === "drafts") {
          const draftId =
            path[1] ?? (cached.draft as { id?: string } | undefined)?.id;
          const replay = await deps.db.transaction(async (tx) => {
            await requireWorkspaceInTransaction(
              tx,
              actor,
              workspaceId,
              "member",
            );
            if (!draftId)
              throw new SocialPostError(
                409,
                "REPLAY_STALE",
                "The saved draft no longer exists.",
              );
            const [draft] = await tx
              .select()
              .from(socialPostDrafts)
              .where(
                and(
                  eq(socialPostDrafts.id, draftId),
                  eq(socialPostDrafts.workspaceId, workspaceId),
                ),
              );
            if (!draft)
              throw new SocialPostError(
                409,
                "REPLAY_STALE",
                "The saved draft no longer exists.",
              );
            const source = await authorizeDraftReference(
              tx,
              actor,
              workspaceId,
              draft,
            );
            await assertDraftBrandCurrent(tx, draft);
            const slots = await tx
              .select()
              .from(socialPostDraftSlots)
              .where(eq(socialPostDraftSlots.draftId, draft.id));
            const action = path[2],
              input = payload as Record<string, unknown>;
            if (action === "export") {
              const [slot] = await tx
                .select()
                .from(socialPostDraftSlots)
                .where(
                  and(
                    eq(socialPostDraftSlots.draftId, draft.id),
                    eq(socialPostDraftSlots.slot, Number(input.slot)),
                  ),
                );
              const context = contextForPersistedDraft(
                draft,
                source,
                config.modelVersion,
              );
              if (
                !slot?.acceptedAt ||
                !slot.validation ||
                (slot.validation as { passed?: boolean }).passed !== true ||
                (slot.validation as { receipt?: string }).receipt !==
                  draftValidationReceipt(context, slot.text, config)
              )
                throw new SocialPostError(
                  409,
                  "REPLAY_STALE",
                  "The accepted text or its validation changed.",
                );
              return {
                status: 200,
                response: {
                  text: slot.text,
                  sourceReference: {
                    postId: draft.sourcePostId,
                    revisionId: draft.sourceRevisionId,
                    analysisId: draft.sourceAnalysisId,
                  },
                  acceptedAt: slot.acceptedAt.toISOString(),
                },
              };
            }
            if (action === "accept") {
              const acceptance = cached.acceptance as
                | { slot?: number; revision?: number; text?: string }
                | undefined;
              const slot = acceptance
                ? slots.find((s) => s.slot === acceptance.slot)
                : undefined;
              const context = contextForPersistedDraft(
                draft,
                source,
                config.modelVersion,
              );
              if (
                !slot ||
                slot.revision !== acceptance?.revision ||
                slot.text !== acceptance?.text ||
                !slot.acceptedAt ||
                !slot.validation ||
                (slot.validation as { receipt?: string }).receipt !==
                  draftValidationReceipt(context, slot.text, config)
              )
                throw new SocialPostError(
                  409,
                  "REPLAY_STALE",
                  "The accepted text or its validation changed after this request.",
                );
            }
            if (action === "slots") {
              const slotNumber = Number(path[3]);
              const slot = slots.find((s) => s.slot === slotNumber);
              if (
                !slot ||
                slot.revision !== Number(input.expectedRevision) + 1 ||
                slot.text !== input.text
              )
                throw new SocialPostError(
                  409,
                  "REPLAY_STALE",
                  "The draft changed after this save.",
                );
              return {
                status: disposition.status,
                response: { draft: await safeDraft(tx, actor, draft, slots) },
              };
            }
            if (action === "validate") {
              const validations =
                (cached.validation as
                  | Array<{ slot: number; revision: number; receipt?: string }>
                  | undefined) ?? [];
              const context = contextForPersistedDraft(
                draft,
                source,
                config.modelVersion,
              );
              for (const validation of validations) {
                const slot = slots.find((s) => s.slot === validation.slot);
                if (
                  !slot ||
                  slot.revision !== validation.revision ||
                  !slot.validation ||
                  (slot.validation as { receipt?: string }).receipt !==
                    draftValidationReceipt(context, slot.text, config)
                )
                  throw new SocialPostError(
                    409,
                    "REPLAY_STALE",
                    "The validated text or policy changed.",
                  );
              }
            }
            if (action === "generate" || action === "refine") {
              const original = (cached.job as { id?: string } | undefined)?.id;
              const [job] = original
                ? await tx
                    .select()
                    .from(socialPostDraftJobs)
                    .where(
                      and(
                        eq(socialPostDraftJobs.id, original),
                        eq(socialPostDraftJobs.workspaceId, workspaceId),
                      ),
                    )
                : [];
              if (!job)
                throw new SocialPostError(
                  409,
                  "REPLAY_STALE",
                  "The saved job no longer exists.",
                );
              return { status: disposition.status, response: { job } };
            }
            return {
              status: disposition.status,
              response: {
                ...cached,
                draft: await safeDraft(tx, actor, draft, slots),
              },
            };
          });
          return json(replay.response, replay.status);
        }
        return json(disposition.response, disposition.status);
      }
      const response = await execute(request, path);
      const result = await response
        .clone()
        .json()
        .catch(() => ({ error: { code: "INVALID_RESPONSE" } }));
      await deps.db
        .update(socialPostDraftCommands)
        .set({
          responseStatus: response.status,
          response: receiptResponse(result, path),
        })
        .where(
          and(
            eq(socialPostDraftCommands.workspaceId, workspaceId),
            eq(socialPostDraftCommands.actorId, actor.userId),
            eq(socialPostDraftCommands.key, key),
          ),
        );
      return response;
    } catch (error) {
      return fail(error);
    }
  };
  return async (request: Request, path: string[]) => {
    const started = Date.now();
    const response = await idempotentSocialPostRequest(request, path);
    console.info(
      JSON.stringify({
        event: "social_post_operation",
        operation: path[2] ?? path[0],
        method: request.method,
        status: response.status,
        latencyMs: Date.now() - started,
      }),
    );
    return response;
  };
}
export const handleSocialPostRequest = (request: Request, path: string[]) =>
  createSocialPostHandler({ actor: requireActor, db: getDb() })(request, path);

async function draftingAllowance(
  db: Pick<AppDb, "execute">,
  workspaceId: string,
  config = socialPostConfig(),
) {
  const rows = sqlRows(
    await db.execute(
      sql`SELECT used,call_limit AS "limit" FROM social_post_draft_allowance WHERE workspace_id=${workspaceId}`,
    ),
  ) as Array<{ used: number; limit: number }>;
  const row = rows[0];
  return {
    used: Number(row?.used ?? 0),
    limit: config.maxCalls,
  };
}
