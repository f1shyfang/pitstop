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
    getProvisioningHandlers().orders(req, workspaceId),
  )(request);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  const { workspaceId } = await context.params;
  return provisioningIdentityRoute((req) =>
    getProvisioningHandlers().createOrder(req, workspaceId),
  )(request);
}
