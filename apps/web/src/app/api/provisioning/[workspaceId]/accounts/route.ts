import { unavailableProvisioningResponse } from "@/modules/provisioning/presentation/http-handlers";

export async function GET(
	_request: Request,
	context: { params: Promise<{ workspaceId: string }> },
) {
	await context.params;
	return unavailableProvisioningResponse();
}
