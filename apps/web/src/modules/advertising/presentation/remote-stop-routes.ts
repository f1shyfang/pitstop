import "server-only";
import { z } from "zod";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { pathId, workspaceIdFrom } from "../application/http";
import {
  remoteAdvertisingPauseConfirmationSchema,
  remoteAdvertisingPauseReviewSchema,
} from "../application/remote-stopping";
import { configuredRemoteAdvertisingStopRuntime } from "../infrastructure/remote-stop-runtime";

export const postRemoteAdvertisingStopReview = identityRoute(
  async (request) => {
    guardMutation(request);
    const command = await readJson(request, remoteAdvertisingPauseReviewSchema),
      actor = await requireActor();
    return configuredRemoteAdvertisingStopRuntime().review(
      actor,
      workspaceIdFrom(request),
      pathId(request, "campaigns"),
      command,
    );
  },
);
export const postRemoteAdvertisingStopConfirmation = identityRoute(
  async (request) => {
    guardMutation(request);
    const command = await readJson(
        request,
        remoteAdvertisingPauseConfirmationSchema,
      ),
      actor = await requireActor();
    return configuredRemoteAdvertisingStopRuntime().confirm(
      actor,
      workspaceIdFrom(request),
      pathId(request, "campaigns"),
      command,
    );
  },
);
export const getRemoteAdvertisingStopStatus = identityRoute(async (request) => {
  const actor = await requireActor();
  return configuredRemoteAdvertisingStopRuntime().status(
    actor,
    workspaceIdFrom(request),
    pathId(request, "campaigns"),
  );
});

export const postRemoteAdvertisingStopReconciliation = identityRoute(
  async (request) => {
    guardMutation(request);
    await readJson(request, z.strictObject({}));
    const actor = await requireActor();
    return configuredRemoteAdvertisingStopRuntime().reconcile(
      actor,
      workspaceIdFrom(request),
      pathId(request, "campaigns"),
    );
  },
);
