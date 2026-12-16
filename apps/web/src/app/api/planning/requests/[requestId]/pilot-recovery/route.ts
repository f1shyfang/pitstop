import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspace } from "@/lib/auth/workspace";
import { requireConfiguredServiceCapability } from "@/lib/jobs/service";
import {
  createPilotPlanningRelayExecutor,
  pilotRelayOwnerRecoveryRequestSchema,
} from "@/modules/planning/infrastructure/pilot-relay-executor";

export async function POST(
  request: Request,
  context: { params: Promise<{ requestId: string }> },
) {
  return identityRoute(async (currentRequest) => {
    guardMutation(currentRequest);
    const workspaceId = new URL(currentRequest.url).searchParams.get(
      "workspaceId",
    );
    const { requestId } = await context.params;
    const ids = z
      .object({ workspaceId: z.uuid(), requestId: z.uuid() })
      .safeParse({ workspaceId, requestId });
    if (!ids.success)
      throw new IdentityError(
        "VALIDATION_ERROR",
        "Request or workspace id is invalid.",
      );
    const actor = await requireActor();
    await requireWorkspace(actor, ids.data.workspaceId, "owner");
    const body = await readJson(
      currentRequest,
      pilotRelayOwnerRecoveryRequestSchema,
    );
    const executor = createPilotPlanningRelayExecutor(
      requireConfiguredServiceCapability("planning.jobs.run"),
    );
    const result = await executor.reconcileOriginalAsCurrentOwner({
      ...ids.data,
      ...body,
    });
    return { kind: result.kind };
  })(request);
}
