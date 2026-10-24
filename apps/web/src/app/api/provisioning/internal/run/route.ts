import { unavailableProvisioningResponse } from "@/modules/provisioning/presentation/http-handlers";

export async function POST(_request: Request) {
	// The internal runner remains disabled until Identity's provisioning.jobs.run capability is available.
	return unavailableProvisioningResponse();
}
