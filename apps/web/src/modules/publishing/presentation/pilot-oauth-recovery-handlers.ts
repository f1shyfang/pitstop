import { IdentityError, notFound } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { requireServiceCapability } from "@/lib/jobs/service";
import {
  pilotOAuthExpiryRequestSchema,
  pilotOAuthRecoveryResumeSchema,
} from "../application/pilot-oauth-recovery-contract";
import { runDefaultPilotOAuthExpiryBatch } from "../infrastructure/pilot-oauth-expiry-runtime";
import { createDefaultPilotOAuthRecoveryService } from "../infrastructure/pilot-oauth-recovery-runtime";
import { withPublishingErrors } from "./errors";

/** Standalone handlers await App Router mounts after the binding lease. */
export const pilotOAuthRecoveryListHandler = identityRoute(
  withPublishingErrors(async (request) => {
    const url = new URL(request.url),
      match = url.pathname.match(/\/workspaces\/([^/]+)\/connection-flows$/u);
    if (!match?.[1]) throw notFound();
    const seen = new Set<string>();
    for (const [key] of url.searchParams) {
      if (!["limit", "cursor"].includes(key) || seen.has(key))
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Connection recovery query is invalid.",
        );
      seen.add(key);
    }
    const limit = url.searchParams.get("limit");
    if (limit !== null && !/^[1-9][0-9]*$/u.test(limit))
      throw new IdentityError(
        "VALIDATION_ERROR",
        "Connection recovery page limit is invalid.",
      );
    const cursor = url.searchParams.get("cursor");
    return createDefaultPilotOAuthRecoveryService().list(
      await requireActor(),
      decodeURIComponent(match[1]),
      {
        ...(limit === null ? {} : { limit: Number(limit) }),
        ...(cursor === null ? {} : { cursor }),
      },
    );
  }),
);
export const pilotOAuthRecoveryResumeHandler = identityRoute(
  withPublishingErrors(async (request) => {
    guardMutation(request);
    const match = new URL(request.url).pathname.match(
      /\/oauth\/([^/]+)\/([^/]+)\/resume$/u,
    );
    if (!match?.[1] || !match[2]) throw notFound();
    const input = await readJson(request, pilotOAuthRecoveryResumeSchema);
    return createDefaultPilotOAuthRecoveryService().resume(
      await requireActor(),
      decodeURIComponent(match[1]),
      decodeURIComponent(match[2]),
      input,
    );
  }),
);
export const pilotOAuthExpiryJobHandler = identityRoute(
  withPublishingErrors(async (request) => {
    const capability = requireServiceCapability(request, "publishing.jobs.run");
    const input = await readJson(request, pilotOAuthExpiryRequestSchema);
    return runDefaultPilotOAuthExpiryBatch(capability, input, {
      signal: request.signal,
    });
  }),
);
