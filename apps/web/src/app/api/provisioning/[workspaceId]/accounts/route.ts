import {
  getProvisioningHandlers,
  provisioningIdentityRoute,
} from "@/modules/provisioning/presentation/runtime";

export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  const { workspaceId } = await context.params;
  return provisioningIdentityRoute((req) =>
    getProvisioningHandlers().assignments(req, workspaceId),
  )(request);
}
