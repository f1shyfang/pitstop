import { randomUUID } from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import {
  parsePilotCompetitorRecoveryRequest,
  pilotCompetitorRecoveryError,
  recoverPilotCompetitorCapacity,
} from "@/modules/identity/infrastructure/pilot-recovery";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  const requestId = randomUUID();
  try {
    guardMutation(request);
    const { workspaceId } = await context.params;
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        workspaceId,
      )
    )
      throw new IdentityError("VALIDATION_ERROR", "Workspace id is invalid.");
    const actor = await requireActor();
    const body = await request.json().catch(() => null);
    const { operationId } = parsePilotCompetitorRecoveryRequest(body);
    const result = await recoverPilotCompetitorCapacity(
      actor,
      workspaceId,
      operationId,
    );
    return Response.json(
      { data: result, meta: { requestId } },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return pilotCompetitorRecoveryError(error, requestId);
  }
}
