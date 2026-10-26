import { afterEach, describe, expect, it, vi } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { readProvisioningCaptureResultOnAppTx } from "./provisioning-capture-projection";

const claim = {
	outboxId: "10000000-0000-4000-8000-000000000001",
	operationId: "10000000-0000-4000-8000-000000000002",
	workspaceId: "10000000-0000-4000-8000-000000000003",
	orderId: "10000000-0000-4000-8000-000000000004",
	originalInitiatorId: "10000000-0000-4000-8000-000000000005",
	eventId: "10000000-0000-4000-8000-000000000006",
	leaseOwner: "capture-projection-test-worker",
	fenceVersion: 2,
} as const;

const previousEnvironment = {
	token: process.env.INTERNAL_JOB_TOKEN,
	scopes: process.env.INTERNAL_JOB_SCOPES,
};

afterEach(() => {
	if (previousEnvironment.token === undefined)
		delete process.env.INTERNAL_JOB_TOKEN;
	else process.env.INTERNAL_JOB_TOKEN = previousEnvironment.token;
	if (previousEnvironment.scopes === undefined)
		delete process.env.INTERNAL_JOB_SCOPES;
	else process.env.INTERNAL_JOB_SCOPES = previousEnvironment.scopes;
});

describe("readProvisioningCaptureResultOnAppTx", () => {
	it("requires an authentic enabled Provisioning capability before database reads", async () => {
		process.env.INTERNAL_JOB_TOKEN = "capture-projection-unit-test-token-0123456789";
		process.env.INTERNAL_JOB_SCOPES = "provisioning.jobs.run";
		const capability = serviceCapabilityForCli("provisioning.jobs.run");
		const execute = vi.fn(async () => []);
		const tx = { execute } as never;

		await expect(
			readProvisioningCaptureResultOnAppTx(tx, capability, claim),
		).resolves.toEqual({ state: "unresolved" });
		expect(execute).toHaveBeenCalledTimes(1);

		process.env.INTERNAL_JOB_SCOPES = "";
		await expect(
			readProvisioningCaptureResultOnAppTx(tx, capability, claim),
		).rejects.toThrow("Service purpose is disabled");
		expect(execute).toHaveBeenCalledTimes(1);
	});

	it("rejects caller-shaped capabilities before touching the supplied AppTx", async () => {
		const execute = vi.fn(async () => []);
		const tx = { execute } as never;
		process.env.INTERNAL_JOB_SCOPES = "provisioning.jobs.run";

		await expect(
			readProvisioningCaptureResultOnAppTx(
				tx,
				{ purpose: "provisioning.jobs.run" } as never,
				claim,
			),
		).rejects.toThrow("Service purpose is disabled");
		expect(execute).not.toHaveBeenCalled();
	});
});
