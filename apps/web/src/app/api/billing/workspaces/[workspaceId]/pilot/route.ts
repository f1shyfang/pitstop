import { randomUUID } from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import { getPilotSummary } from "@/modules/billing/presentation/pilot-summary";
import {
  enrollWorkspaceOwnerInFreePilot,
  parsePilotEnrollmentRequest,
  pilotEnrollmentError,
} from "@/modules/identity/infrastructure/pilot-enrollment";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  const requestId = randomUUID();
  try {
    const { workspaceId } = await context.params;
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        workspaceId,
      )
    )
      throw new IdentityError("VALIDATION_ERROR", "Workspace id is invalid.");
    const { pilot } = getPilotStorageComposition();
    const result = await getPilotSummary(workspaceId, pilot);
    return Response.json(
      { data: result.summary, meta: { requestId } },
      {
        headers: { "cache-control": "private, no-store" },
      },
    );
  } catch (error) {
    return pilotEnrollmentError(error, requestId, "read");
  }
}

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
    const { operationId } = parsePilotEnrollmentRequest(body);
    const result = await enrollWorkspaceOwnerInFreePilot(
      actor,
      workspaceId,
      operationId,
    );
    return Response.json(
      { data: result, meta: { requestId } },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return pilotEnrollmentError(error, requestId, "enroll");
  }
}
