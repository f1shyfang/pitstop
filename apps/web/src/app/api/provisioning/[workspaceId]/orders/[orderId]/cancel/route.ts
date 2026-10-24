import { unavailableProvisioningResponse } from "@/modules/provisioning/presentation/http-handlers";

export async function POST(
	_request: Request,
	context: { params: Promise<{ workspaceId: string; orderId: string }> },
) {
	await context.params;
	return unavailableProvisioningResponse();
}
