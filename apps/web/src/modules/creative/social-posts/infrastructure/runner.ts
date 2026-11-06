import { and, eq, sql } from "drizzle-orm";
import type { AppDb, AppTx } from "@/lib/db";
import {
  assertDraftBrandCurrent,
  authorizeWorkerDraftReference,
  contextForPersistedDraft,
  cpLength,
  draftValidationReceipt,
  SocialPostError,
  socialTextModel,
  sqlRows,
} from "@/lib/social-post-composition";
import {
  brandProducts,
  brandProfiles,
} from "@/modules/brand/infrastructure/schema";
import {
  localChecks,
  modelFindings,
} from "@/modules/creative/social-posts/domain/validation";
import { socialPostConfig } from "@/modules/creative/social-posts/infrastructure/config";
import {
  socialPostDraftJobs,
  socialPostDraftRevisions,
  socialPostDraftSlots,
  socialPostDrafts,
} from "@/modules/creative/social-posts/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";
import type { Context } from "../domain/contracts";

export function createSocialPostJobRunner(deps: {
  db: AppDb;
  config?: ReturnType<typeof socialPostConfig>;
  modelFactory?: typeof socialTextModel;
}) {
  const db = deps.db;
  const config = deps.config ?? socialPostConfig();
  const modelFactory = deps.modelFactory ?? socialTextModel;
  async function reserveDispatch(
    tx: AppTx,
    job: Record<string, unknown>,
    loaded: {
      draft: typeof socialPostDrafts.$inferSelect;
      expectedRevisions: Record<number, number>;
      context: Context;
    },
  ) {
    const workspaceId = String(job.workspace_id),
      jobId = String(job.id),
      lease = String(job.lease_token);
    if (!config.enabled || !config.workspaceAllowlist.includes(workspaceId))
      throw new SocialPostError(
        503,
        "DRAFTING_UNAVAILABLE",
        "Drafting is disabled for this workspace.",
      );
    const admissionUntil = loaded.context.generationAdmissionUntil
      ? Date.parse(loaded.context.generationAdmissionUntil)
      : Number.NaN;
    if (!Number.isFinite(admissionUntil) || admissionUntil <= Date.now())
      throw new SocialPostError(
        409,
        "CONFIRMATION_EXPIRED",
        "Confirm the company context again before generating drafts.",
      );
    await tx.execute(
      sql`SELECT id FROM identity_workspaces WHERE id=${workspaceId} FOR UPDATE`,
    );
    const draft = loaded.draft;
    await assertDraftBrandCurrent(tx, draft);
    await authorizeWorkerDraftReference(tx, {
      workspaceId,
      createdBy: String(job.created_by),
      sourcePostId: draft.sourcePostId,
      sourceRevisionId: draft.sourceRevisionId,
      sourceAnalysisId: draft.sourceAnalysisId,
      sourceAnalysisVersion: draft.sourceAnalysisVersion,
      datasetWorkspaceId: draft.datasetWorkspaceId,
      bindingVersion: draft.bindingVersion,
      reference: draft.reference,
    });
    const [brand] = await tx
      .select({ revision: brandProfiles.revision })
      .from(brandProfiles)
      .where(eq(brandProfiles.workspaceId, workspaceId));
    if ((brand?.revision ?? 0) !== draft.brandVersion)
      throw new SocialPostError(
        409,
        "BRAND_CHANGED",
        "Confirmed company context changed before a provider call.",
      );
    const expectedSlots = Object.entries(loaded.expectedRevisions);
    for (const [slotId, revision] of expectedSlots) {
      const [current] = await tx
        .select()
        .from(socialPostDraftSlots)
        .where(
          sql`${socialPostDraftSlots.draftId}=${draft.id} AND ${socialPostDraftSlots.slot}=${Number(slotId)}`,
        );
      if (!current || current.revision !== revision)
        throw new SocialPostError(
          409,
          "SLOT_CHANGED",
          "The selected slot changed before a provider call.",
        );
    }
    const snapshot = draft.context as {
      assertions?: Array<{ id: string; revision: string }>;
    };
    for (const fact of snapshot.assertions ?? [])
      if (fact.id.startsWith("product:")) {
        const productId = fact.id.slice("product:".length);
        const [product] = await tx
          .select({ revision: brandProducts.revision })
          .from(brandProducts)
          .where(
            and(
              eq(brandProducts.id, productId),
              eq(brandProducts.workspaceId, workspaceId),
            ),
          );
        if (!product || String(product.revision) !== fact.revision)
          throw new SocialPostError(
            409,
            "BRAND_CHANGED",
            "The selected product changed before a provider call.",
          );
      }
    const jobs = await tx.execute(
      sql`SELECT id FROM social_post_draft_jobs WHERE id=${jobId} AND lease_token=${lease} AND state='running' AND lease_expires_at>clock_timestamp() FOR UPDATE`,
    );
    if (!sqlRows(jobs).length)
      throw new SocialPostError(
        409,
        "LEASE_LOST",
        "Worker lease is no longer current.",
      );
    await tx.execute(
      sql`INSERT INTO social_post_draft_allowance(workspace_id,used,call_limit) VALUES(${workspaceId},0,${config.maxCalls}) ON CONFLICT(workspace_id) DO UPDATE SET call_limit=excluded.call_limit`,
    );
    const allowance = await tx.execute(
      sql`UPDATE social_post_draft_allowance SET used=used+1 WHERE workspace_id=${workspaceId} AND used<call_limit RETURNING used`,
    );
    if (!sqlRows(allowance).length)
      throw new SocialPostError(
        429,
        "DRAFT_CALL_ALLOWANCE_EXHAUSTED",
        "The dedicated draft call allowance is exhausted.",
      );
  }
  async function claim() {
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`UPDATE social_post_draft_jobs SET state='unknown',error='worker lease expired; provider outcome cannot be safely retried',updated_at=clock_timestamp() WHERE state='running' AND lease_expires_at<clock_timestamp()`,
      );
      const rows = await tx.execute(
        sql`UPDATE social_post_draft_jobs SET state='running',attempt=attempt+1,lease_token=gen_random_uuid(),lease_expires_at=clock_timestamp()+interval '10 minutes',updated_at=clock_timestamp() WHERE id=(SELECT id FROM social_post_draft_jobs WHERE state='pending' ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,
      );
      return sqlRows(rows)[0] ?? null;
    });
  }
  async function finish(
    job: Record<string, unknown>,
    state: "succeeded" | "failed" | "unknown",
    error: string | null,
    result?: unknown,
  ) {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT id FROM identity_workspaces WHERE id=${String(job.workspace_id)} FOR UPDATE`,
      );
      await tx
        .update(socialPostDraftJobs)
        .set({
          state,
          error,
          result: result as never,
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(socialPostDraftJobs.id, String(job.id)),
            eq(socialPostDraftJobs.leaseToken, String(job.lease_token)),
            eq(socialPostDraftJobs.state, "running"),
            sql`${socialPostDraftJobs.leaseExpiresAt}>clock_timestamp()`,
          ),
        );
    });
  }
  async function run(job: Record<string, unknown>) {
    const started = Date.now();
    const draftId = String(job.draft_id),
      workspaceId = String(job.workspace_id),
      jobId = String(job.id),
      lease = String(job.lease_token);
    try {
      const loaded = await db.transaction(async (tx) => {
        const [draft] = await tx
          .select()
          .from(socialPostDrafts)
          .where(eq(socialPostDrafts.id, draftId));
        if (!draft)
          throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
        const [user] = await tx
          .select()
          .from(users)
          .where(eq(users.id, String(job.created_by)));
        if (!user?.clerkUserId)
          throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
        const source = await authorizeWorkerDraftReference(tx, {
          workspaceId,
          createdBy: String(job.created_by),
          sourcePostId: draft.sourcePostId,
          sourceRevisionId: draft.sourceRevisionId,
          sourceAnalysisId: draft.sourceAnalysisId,
          sourceAnalysisVersion: draft.sourceAnalysisVersion,
          datasetWorkspaceId: draft.datasetWorkspaceId,
          bindingVersion: draft.bindingVersion,
          reference: draft.reference,
        });
        const context = contextForPersistedDraft(
          draft,
          source,
          config.modelVersion,
        );
        const slots = await tx
          .select()
          .from(socialPostDraftSlots)
          .where(eq(socialPostDraftSlots.draftId, draftId));
        const slot = job.slot === null ? null : Number(job.slot);
        const current =
          slot === null ? null : slots.find((s) => s.slot === slot);
        if (slot !== null && !current?.text)
          throw new SocialPostError(
            409,
            "SLOT_EMPTY",
            "The selected slot is empty.",
          );
        return {
          draft,
          source,
          context,
          slot,
          current,
          expectedRevisions: Object.fromEntries(
            slots.map((s) => [s.slot, s.revision]),
          ),
        };
      });
      const model = modelFactory();
      await db.transaction((tx) => reserveDispatch(tx, job, loaded));
      const generated = await model.generate(
        loaded.context,
        loaded.slot
          ? {
              slot: loaded.slot,
              parentText: loaded.current?.text ?? "",
              instruction: String(job.instructions ?? ""),
              processing: "allowed",
            }
          : undefined,
      );
      if (generated.status === "provider_unknown") {
        await finish(
          job,
          "unknown",
          "generator provider outcome unknown; this attempt will not be retried",
        );
        return;
      }
      if (generated.status === "invalid_response") {
        await finish(
          job,
          "failed",
          `generator returned invalid output: ${generated.reason ?? "INVALID_RESPONSE"}`,
          {
            observations: [
              { operation: "generation", ...generated.observation },
            ],
          },
        );
        return;
      }
      const candidates = generated.value.variants;
      if (
        (loaded.slot ? candidates.length !== 1 : candidates.length !== 3) ||
        new Set(candidates.map((v) => v.text.normalize("NFC").trim())).size !==
          candidates.length ||
        candidates.some((v) => cpLength(v.text) > 280)
      ) {
        await finish(
          job,
          "failed",
          "generation must return unique X text within 280 code points",
        );
        return;
      }
      const observations = [
        { operation: "generation", ...generated.observation },
      ];
      const publications: Array<{
        slot: number;
        text: string;
        validation: Record<string, unknown>;
      }> = [];
      for (const candidate of candidates) {
        const slot = loaded.slot ?? candidate.slot;
        await db.transaction((tx) => reserveDispatch(tx, job, loaded));
        const checked = await model.validate(
          loaded.context,
          candidate.text,
          "allowed",
        );
        if (checked.status === "provider_unknown") {
          await finish(
            job,
            "unknown",
            "checker provider outcome unknown; this attempt will not be retried",
            { slot, observations },
          );
          return;
        }
        if (checked.status === "invalid_response") {
          await finish(
            job,
            "failed",
            `checker returned invalid output: ${checked.reason ?? "INVALID_RESPONSE"}`,
            {
              slot,
              observations: [
                ...observations,
                { operation: "validation", ...checked.observation },
              ],
            },
          );
          return;
        }
        observations.push({ operation: "validation", ...checked.observation });
        const findings = [
          ...modelFindings(loaded.context, candidate.text, checked.value),
          ...localChecks(loaded.context, candidate.text),
        ];
        const structureMappingPassed = !findings.some(
          (f) => f.code === "STRUCTURE_MAPPING_FAILED",
        );
        const validation = {
          passed: findings.length === 0,
          checkedAt: new Date().toISOString(),
          receipt: draftValidationReceipt(
            loaded.context,
            candidate.text,
            config,
          ),
          factualSupport: {
            passed: !findings.some(
              (f) => f.code.includes("CLAIM") || f.code.includes("UNSUPPORTED"),
            ),
            unsupported: findings.filter(
              (f) => f.code.includes("CLAIM") || f.code.includes("UNSUPPORTED"),
            ),
          },
          rules: {
            passed: !findings.some((f) => f.code.includes("RULE")),
            violations: findings.filter((f) => f.code.includes("RULE")),
          },
          copyFidelity: {
            passed: !findings.some((f) => f.code.includes("COPY")),
            score: findings.some((f) => f.code.includes("COPY")) ? 0 : 1,
            notes: findings.filter((f) => f.code.includes("COPY")),
          },
          structureFidelity: {
            passed:
              checked.value.structure.score >= 0.8 && structureMappingPassed,
            score: checked.value.structure.score,
            notes: [
              ...checked.value.structure.notes,
              ...(findings.some((f) => f.code === "STRUCTURE_FORMATTING_FAILED")
                ? [
                    "Preserve the confirmed line breaks, blank paragraphs and list markers.",
                  ]
                : []),
              ...(!structureMappingPassed
                ? [
                    "Draft role mapping is missing, reordered or has invalid spans.",
                  ]
                : []),
            ],
            sections: checked.value.structure.sections ?? [],
          },
        };
        publications.push({ slot, text: candidate.text, validation });
      }
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT id FROM identity_workspaces WHERE id=${workspaceId} FOR UPDATE`,
        );
        const [current] = await tx
          .select()
          .from(socialPostDrafts)
          .where(eq(socialPostDrafts.id, draftId));
        if (!current)
          throw new SocialPostError(404, "NOT_FOUND", "Draft not found.");
        await assertDraftBrandCurrent(tx, current);
        await authorizeWorkerDraftReference(tx, {
          workspaceId,
          createdBy: String(job.created_by),
          sourcePostId: current.sourcePostId,
          sourceRevisionId: current.sourceRevisionId,
          sourceAnalysisId: current.sourceAnalysisId,
          sourceAnalysisVersion: current.sourceAnalysisVersion,
          datasetWorkspaceId: current.datasetWorkspaceId,
          bindingVersion: current.bindingVersion,
          reference: current.reference,
        });
        const jobRows = await tx.execute(
          sql`SELECT id FROM social_post_draft_jobs WHERE id=${jobId} AND lease_token=${lease} AND state='running' AND lease_expires_at>clock_timestamp() FOR UPDATE`,
        );
        if (!sqlRows(jobRows).length)
          throw new SocialPostError(
            409,
            "LEASE_LOST",
            "Worker lease is no longer current.",
          );
        for (const publication of publications) {
          const old = loaded.expectedRevisions[publication.slot];
          const [slotRow] = await tx
            .select()
            .from(socialPostDraftSlots)
            .where(
              sql`${socialPostDraftSlots.draftId}=${draftId} AND ${socialPostDraftSlots.slot}=${publication.slot} FOR UPDATE`,
            );
          if (!slotRow || slotRow.revision !== old)
            throw new SocialPostError(
              409,
              "SLOT_CHANGED",
              "Draft was edited while generation was running.",
            );
          const revision = slotRow.revision + 1;
          await tx.insert(socialPostDraftRevisions).values({
            draftId,
            slot: publication.slot,
            revision,
            text: publication.text,
            actorId: String(job.created_by),
          });
          await tx
            .update(socialPostDraftSlots)
            .set({
              text: publication.text,
              revision,
              validation: publication.validation,
              acceptedAt: null,
            })
            .where(
              and(
                eq(socialPostDraftSlots.draftId, draftId),
                eq(socialPostDraftSlots.slot, publication.slot),
                eq(socialPostDraftSlots.revision, slotRow.revision),
              ),
            );
        }
        await tx
          .update(socialPostDrafts)
          .set({ state: "draft", updatedAt: new Date() })
          .where(eq(socialPostDrafts.id, draftId));
        const [finished] = await tx
          .update(socialPostDraftJobs)
          .set({
            state: "succeeded",
            error: null,
            result: {
              generatorModel: generated.observation.modelId,
              sourceRevision: current.sourceRevisionId,
              latencyMs: Date.now() - started,
              observations,
            },
            leaseToken: null,
            leaseExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(socialPostDraftJobs.id, jobId),
              eq(socialPostDraftJobs.leaseToken, lease),
              eq(socialPostDraftJobs.state, "running"),
              sql`${socialPostDraftJobs.leaseExpiresAt}>clock_timestamp()`,
            ),
          )
          .returning({ id: socialPostDraftJobs.id });
        if (!finished)
          throw new SocialPostError(
            409,
            "LEASE_LOST",
            "Worker lease expired before publication completed.",
          );
      });
    } catch (error) {
      const known = error instanceof SocialPostError;
      await finish(
        job,
        known ? "failed" : "unknown",
        known
          ? error.message
          : "worker failed after an uncertain provider boundary; no automatic retry",
      );
    }
  }
  return {
    runOnce: async () => {
      const job = await claim();
      if (job) await run(job);
      return job ? String(job.id) : null;
    },
  };
}
