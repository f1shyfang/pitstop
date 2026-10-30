import { randomUUID } from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import {
  getPilotSummary,
  pilotSummaryError,
} from "@/modules/billing/presentation/pilot-summary";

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
    const result = await getPilotSummary(workspaceId);
    return Response.json(
      { data: result.summary, meta: { requestId } },
      {
        headers: { "cache-control": "private, no-store" },
      },
    );
  } catch (error) {
    return pilotSummaryError(error, requestId);
  }
}
