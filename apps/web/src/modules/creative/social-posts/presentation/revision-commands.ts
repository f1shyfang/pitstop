import "server-only";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import { BillingError } from "@/modules/billing/domain/contracts";
import {
  executeRevision,
  type RevisionAction,
  type RevisionOwners,
  revisionInput,
} from "../application/revisions";
import { SocialPostError } from "../domain/contracts";

// Lazy imports keep storage-only cleanup independent of deployment readiness.
const owners: RevisionOwners = {
  async authorize(tx, access, context, revisionId) {
    const { socialRuntime } = await import("../infrastructure/runtime");
    const { authorizeSocialContext } = await import(
      "../application/source-authorization"
    );
    const { policy } = socialRuntime(access, context.brief.platform);
    const live = await authorizeSocialContext(
      tx,
      access,
      context,
      Date.now(),
      false,
      policy,
      revisionId,
    );
    return { live, currentManifestVersion: policy.manifest.version };
  },
  async quote(tx, access, revision, input) {
    const { socialRuntime, quoteSocialWork } = await import(
      "../infrastructure/runtime"
    );
    const { operationId, expectedSelectionVersion } = input;
    if (input.action === "validationQuote") {
      return quoteSocialWork(tx, access, operationId, revision.context, {
        purpose: "validate",
        expectedSelectionVersion,
        revisionId: revision.id,
        text: revision.body,
        processing: input.processing,
      });
    }
    const { buildRecoveryPreparation } = await import(
      "../application/preparation"
    );
    const { policy } = socialRuntime(access, revision.context.brief.platform);
    const { context, work } = await buildRecoveryPreparation(
      tx,
      access,
      {
        revisionId: revision.id,
        operationId,
        expectedSelectionVersion,
        briefProcessing: input.processing,
      },
      policy,
    );
    return quoteSocialWork(tx, access, operationId, context, work);
  },
  async enqueue(tx, access, operationId, quoteId) {
    const { enqueueSocialWork } = await import("../infrastructure/runtime");
    const { phase, version, purpose, checks } = await enqueueSocialWork(
      tx,
      access,
      operationId,
      quoteId,
    );
    return { operationId, phase, version, purpose, checks };
  },
};

const maxBytes = 128 * 1024;
async function payload(request: Request, action: RevisionAction) {
  const params = new URL(request.url).searchParams;
  if (action === "read") {
    if (request.method !== "GET" || params.size !== 1)
      throw new SocialPostError("VALIDATION_ERROR", 400);
    return Object.fromEntries(params);
  }
  if (params.size || request.method !== (action === "edit" ? "PATCH" : "POST"))
    throw new SocialPostError("VALIDATION_ERROR", 400);
  guardMutation(request, { maxBytes });
  const reader = request.body?.getReader();
  if (!reader) throw new SocialPostError("VALIDATION_ERROR", 400);
  const decoder = new TextDecoder();
  let text = "",
    bytes = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > maxBytes) {
      await reader.cancel();
      throw new SocialPostError("VALIDATION_ERROR", 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    throw new SocialPostError("VALIDATION_ERROR", 400);
  }
}
function reply(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
export function revisionCommand(action: RevisionAction) {
  return async (
    request: Request,
    context: { params: Promise<{ id: string }> },
  ) => {
    try {
      const input = revisionInput(action, await payload(request, action));
      const pathId = z
        .string()
        .min(1)
        .max(200)
        .parse((await context.params).id);
      const result = await getDb().transaction(async (tx) => {
        const actor = await requireActor({ tx });
        return executeRevision(
          tx,
          { workspaceId: input.workspaceId, actor },
          pathId,
          input,
          owners,
        );
      });
      return reply(result);
    } catch (error) {
      if (error instanceof IdentityError || error instanceof SocialPostError)
        return reply({ error: { code: error.code } }, error.status);
      if (error instanceof BillingError)
        return reply(
          { error: { code: error.code } },
          error.code === "FORBIDDEN" ? 403 : 409,
        );
      if (error instanceof z.ZodError)
        return reply({ error: { code: "VALIDATION_ERROR" } }, 400);
      return reply({ error: { code: "FOUNDATION_UNAVAILABLE" } }, 503);
    }
  };
}
