import { z } from "zod";
import {
  BrandError,
  conflictError,
} from "../../../../../../modules/brand/domain/errors";
import {
  idempotencyKey,
  readJson,
  runBrandRoute,
} from "../../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";

const suggestionSchema = z
  .object({
    id: z.string().uuid(),
    field: z.enum(["name", "whatYouDo"]),
    value: z.string(),
    sourceUrl: z.string().url(),
    retrievedAt: z.string().datetime(),
  })
  .strict();

export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string; jobId: string }> },
) {
  const { workspaceId, jobId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "read",
    async ({ workspaceId: authorizedId }, transaction, { extraction }) => {
      if (!extraction)
        throw new BrandError(
          "dependency_unavailable",
          "Refresh jobs are unavailable until the extraction runner is configured.",
          503,
        );
      const job = await extraction.get(authorizedId, jobId, transaction!);
      return {
        id: job.id,
        status: job.status,
        jobRevision: job.jobRevision,
        baseKnowledgeRevision: job.baseKnowledgeRevision,
        suggestions: job.suggestions,
        errorCode: job.errorCode,
      };
    },
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; jobId: string }> },
) {
  const { workspaceId, jobId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "write",
    async (
      { workspaceId: authorizedId, actor },
      transaction,
      { service, extraction },
    ) => {
      if (!extraction)
        throw new BrandError(
          "dependency_unavailable",
          "Refresh jobs are unavailable until the extraction runner is configured.",
          503,
        );
      const body = await readJson(request);
      const parsed = z
        .object({
          expectedRevision: z.number().int().nonnegative(),
          jobRevision: z.number().int().positive(),
          selectedSuggestionIds: z.array(z.string().uuid()).max(2),
        })
        .strict()
        .safeParse(body);
      if (
        !parsed.success ||
        new Set(parsed.data.selectedSuggestionIds).size !==
          parsed.data.selectedSuggestionIds.length
      )
        throw new BrandError(
          "validation",
          "Expected revision, job revision and unique selected suggestion IDs are required.",
          400,
        );
      const key = idempotencyKey(request);
      const payload = {
        jobId,
        jobRevision: parsed.data.jobRevision,
        selectedSuggestionIds: parsed.data.selectedSuggestionIds,
      };
      const replay = await extraction.findReceipt(transaction!, {
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: key,
        operation: "refresh.apply",
        expectedRevision: parsed.data.expectedRevision,
        payload,
      });
      if (replay)
        return { ...(replay as Record<string, unknown>), replayed: true };
      const job = await extraction.get(authorizedId, jobId, transaction!);
      if (
        job.status !== "succeeded" ||
        job.jobRevision !== parsed.data.jobRevision
      )
        throw conflictError(
          "Refresh result changed. Reload it before applying.",
        );
      const profile = await service.getProfile(authorizedId, transaction);
      if (
        profile.revision !== job.baseKnowledgeRevision ||
        profile.revision !== parsed.data.expectedRevision ||
        profile.website?.value !== job.websiteSnapshot
      )
        throw conflictError(
          "Brand knowledge or saved website changed. Refresh again before applying.",
        );
      const suggestions = z.array(suggestionSchema).safeParse(job.suggestions);
      if (!suggestions.success)
        throw new BrandError(
          "dependency_unavailable",
          "Stored refresh suggestions could not be validated.",
          503,
        );
      // Both receipt lookup and storage must bind the submitted order, even
      // when the member selected fields in a different order from the page.
      const selected = parsed.data.selectedSuggestionIds.map((id) => {
        const matches = suggestions.data.filter((item) => item.id === id);
        if (matches.length !== 1)
          throw new BrandError(
            "validation",
            "Selected suggestions do not belong to this refresh result.",
            400,
          );
        return matches[0];
      });
      const result = await service.applyExtraction({
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: key,
        expectedRevision: parsed.data.expectedRevision,
        jobId,
        jobRevision: job.jobRevision,
        selectedSuggestions: selected,
        transaction,
      });
      if (!result.replayed)
        await extraction.markApplied(transaction!, {
          workspaceId: authorizedId,
          jobId,
          jobRevision: job.jobRevision,
        });
      return result;
    },
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ workspaceId: string; jobId: string }> },
) {
  const { workspaceId, jobId } = await context.params;
  return runBrandRoute(
    request,
    workspaceId,
    "write",
    async (
      { workspaceId: authorizedId, actor },
      transaction,
      { service, extraction },
    ) => {
      if (!extraction)
        throw new BrandError(
          "dependency_unavailable",
          "Refresh jobs are unavailable until the extraction runner is configured.",
          503,
        );
      const body = await readJson(request);
      const parsed = z
        .object({
          expectedRevision: z.number().int().nonnegative(),
          jobRevision: z.number().int().positive(),
        })
        .strict()
        .safeParse(body);
      if (!parsed.success)
        throw new BrandError(
          "validation",
          "expectedRevision and jobRevision are required.",
          400,
        );
      const key = idempotencyKey(request);
      const payload = { jobId, jobRevision: parsed.data.jobRevision };
      const replay = await extraction.findReceipt(transaction!, {
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: key,
        operation: "refresh.dismiss",
        expectedRevision: parsed.data.expectedRevision,
        payload,
      });
      if (replay)
        return { ...(replay as Record<string, unknown>), replayed: true };
      const job = await extraction.get(authorizedId, jobId, transaction!);
      if (job.jobRevision !== parsed.data.jobRevision)
        throw conflictError(
          "Refresh job changed. Reload it before dismissing.",
        );
      if (job.status === "applied" || job.status === "dismissed")
        throw conflictError("Refresh job is already terminal.");
      const profile = await service.getProfile(authorizedId, transaction);
      if (profile.revision !== parsed.data.expectedRevision)
        throw conflictError(
          "Brand knowledge changed. Reload before dismissing.",
        );
      await extraction.dismiss(transaction!, {
        workspaceId: authorizedId,
        jobId,
        jobRevision: job.jobRevision,
      });
      const response = {
        jobId,
        status: "dismissed",
        jobRevision: job.jobRevision + 1,
        replayed: false,
      };
      await extraction.storeReceipt(transaction!, {
        workspaceId: authorizedId,
        actorId: actor.userId,
        idempotencyKey: key,
        operation: "refresh.dismiss",
        expectedRevision: parsed.data.expectedRevision,
        payload,
        response,
      });
      return response;
    },
  );
}
