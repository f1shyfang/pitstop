import {
  getProvisioningHandlers,
  provisioningIdentityRoute,
} from "@/modules/provisioning/presentation/runtime";

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; assignmentId: string }> },
) {
  const { workspaceId, assignmentId } = await context.params;
  return provisioningIdentityRoute((req) =>
    getProvisioningHandlers().releaseAssignment(req, workspaceId, assignmentId),
  )(request);
}
