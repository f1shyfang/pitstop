import {
  getProvisioningHandlers,
  provisioningIdentityRoute,
} from "@/modules/provisioning/presentation/runtime";

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string; orderId: string }> },
) {
  const { workspaceId, orderId } = await context.params;
  return provisioningIdentityRoute((req) =>
    getProvisioningHandlers().assignOrder(req, workspaceId, orderId),
  )(request);
}
