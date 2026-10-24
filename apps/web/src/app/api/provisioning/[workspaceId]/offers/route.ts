import { unavailableProvisioningResponse } from "@/modules/provisioning/presentation/http-handlers";

export async function GET(
	_request: Request,
	context: { params: Promise<{ workspaceId: string }> },
) {
	// Fail closed until Identity's reviewed requireActor/requireWorkspace exports are integrated.
	await context.params;
	return unavailableProvisioningResponse();
}
