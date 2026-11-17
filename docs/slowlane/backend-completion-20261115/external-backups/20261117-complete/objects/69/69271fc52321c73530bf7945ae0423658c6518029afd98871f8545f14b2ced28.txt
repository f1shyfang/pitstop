import "server-only";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { PilotPersistenceError } from "@/modules/billing/infrastructure/pilot-repository";
import {
  advertisingCapacityRequestKey,
  advertisingCapacityUserCommand,
} from "../application/campaign-capacity-contract";
import {
  advertisingHttpError,
  pathId,
  workspaceIdFrom,
} from "../application/http";
import { getAdvertisingPilotCapacityBinding } from "../infrastructure/pilot-capacity-composition";
import {
  createRemoteStopBudget,
  withRemoteStopTransaction,
} from "../infrastructure/remote-stop-budget";

function requestKey(request: Request) {
  const parsed = advertisingCapacityRequestKey.safeParse(
    request.headers.get("Idempotency-Key"),
  );
  if (!parsed.success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Retain an Idempotency-Key for this Advertising command.",
    );
  return parsed.data;
}
function commandClock(request: Request) {
  const original = createRemoteStopBudget();
  const signal = AbortSignal.any([original.signal, request.signal]);
  const remaining = () => {
    if (signal.aborted)
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "The campaign command window ended. Keep the original request identity and retry.",
      );
    return original.remaining();
  };
  return { signal, remaining, assert: () => void remaining() };
}
function commandError(error: unknown): never {
  if (
    error instanceof IdentityError &&
    error.message ===
      "The remote stop database or transport window ended. Read the recorded status before trying again."
  )
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "The campaign command window ended. Keep the original request identity and retry.",
    );
  if (error instanceof PilotPersistenceError)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "The original Advertising capacity could not be verified. Keep this request identity and retry after the dependency is restored.",
    );
  return advertisingHttpError(error);
}

/** Actual mounted creation path after migration/default-composition adoption;
 * neither handler accepts a grant, allocation, approval, Actor or success DTO. */
export const postAdvertisingCampaignWithPilot = identityRoute(
  async (request) => {
    guardMutation(request);
    const clock = commandClock(request);
    const key = requestKey(request);
    const input = await readJson(
      request,
      advertisingCapacityUserCommand.options[0].shape.input,
    );
    clock.assert();
    const workspaceId = workspaceIdFrom(request);
    try {
      return await withRemoteStopTransaction(getDb(), clock, async (tx) => {
        const actor = await requireActor({ tx });
        const current = await requireWorkspaceInTransaction(
          tx,
          actor,
          workspaceId,
          "owner",
        );
        return getAdvertisingPilotCapacityBinding().lifecycle.createInTransaction(
          tx,
          current,
          key,
          input,
        );
      });
    } catch (error) {
      return commandError(error);
    }
  },
);

export const archiveAdvertisingCampaignWithPilot = identityRoute(
  async (request) => {
    guardMutation(request);
    const clock = commandClock(request);
    const key = requestKey(request);
    const input = await readJson(
      request,
      z.strictObject({
        expectedRevision: z
          .number()
          .int()
          .positive()
          .max(8_999_999_999_999_999),
        expectedIntentGeneration: z
          .number()
          .int()
          .positive()
          .max(8_999_999_999_999_999),
      }),
    );
    clock.assert();
    const workspaceId = workspaceIdFrom(request);
    const campaignId = pathId(request, "campaigns");
    try {
      return await withRemoteStopTransaction(getDb(), clock, async (tx) => {
        const actor = await requireActor({ tx });
        const current = await requireWorkspaceInTransaction(
          tx,
          actor,
          workspaceId,
          "owner",
        );
        return getAdvertisingPilotCapacityBinding().lifecycle.archiveInTransaction(
          tx,
          current,
          key,
          { operation: "advertising.campaign.archive", campaignId, ...input },
        );
      });
    } catch (error) {
      return commandError(error);
    }
  },
);
