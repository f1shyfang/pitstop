import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { recoverPilotPlanningCapacityInTransaction } from "@/modules/billing/infrastructure/pilot-repository";

const recoveryRequest = z.strictObject({ operationId: z.uuid() });

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  return identityRoute(async (currentRequest) => {
    guardMutation(currentRequest);
    const { workspaceId } = await context.params;
    if (!z.uuid().safeParse(workspaceId).success)
      throw new IdentityError("VALIDATION_ERROR", "Workspace id is invalid.");
    const actor = await requireActor();
    const { operationId } = await readJson(currentRequest, recoveryRequest);
    return withWorkspaceMutation(actor, workspaceId, "owner", (tx, owner) =>
      recoverPilotPlanningCapacityInTransaction(
        tx,
        owner,
        operationId.toLowerCase(),
      ),
    );
  })(request);
}
