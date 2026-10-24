import { unavailableProvisioningResponse } from "@/modules/provisioning/presentation/http-handlers";

export async function GET(
	_request: Request,
	context: { params: Promise<{ workspaceId: string }> },
) {
	await context.params;
	return unavailableProvisioningResponse();
}

export async function POST(
	_request: Request,
	context: { params: Promise<{ workspaceId: string }> },
) {
	await context.params;
	// No order can be created until the shared owner and Purchase Payment ports are wired.
	return unavailableProvisioningResponse();
}
