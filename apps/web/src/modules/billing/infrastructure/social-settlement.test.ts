import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { createSocialSettlement } from "./social-settlement";

afterEach(() => vi.unstubAllEnvs());

it.each(["dispatch", "settle"])(
  "rejects a forged worker capability before %s",
  async (action) => {
    const receipts = { lockEvidence: vi.fn(), resolveEvidence: vi.fn() };
    const service = createSocialSettlement(receipts);
    const capability = { purpose: "creative.jobs.run" } as ServiceCapability;
    const execute = vi.fn();
    const tx = { execute } as unknown as AppTx;
    const id = {
      workspaceId: randomUUID(),
      actorId: randomUUID(),
      operationId: randomUUID(),
    };
    await expect(
      action === "dispatch"
        ? service.lookup(tx, capability, id)
        : service.finish(tx, capability, {
            ...id,
            reservationId: randomUUID(),
            evidenceId: randomUUID(),
          }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(execute).not.toHaveBeenCalled();
    expect(receipts.lockEvidence).not.toHaveBeenCalled();
    expect(receipts.resolveEvidence).not.toHaveBeenCalled();
  },
);

it("requires an exact existing effect before reading settlement proof", async () => {
  vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
  vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
  const service = serviceCapabilityForCli("creative.jobs.run");
  const receipts = { lockEvidence: vi.fn(), resolveEvidence: vi.fn() };
  const tx = {
    execute: vi
      .fn()
      .mockResolvedValueOnce([{ id: randomUUID() }])
      .mockResolvedValueOnce([]),
  } as unknown as AppTx;
  await expect(
    createSocialSettlement(receipts).finish(tx, service, {
      workspaceId: randomUUID(),
      actorId: randomUUID(),
      operationId: randomUUID(),
      reservationId: randomUUID(),
      evidenceId: randomUUID(),
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(receipts.lockEvidence).not.toHaveBeenCalled();
  expect(receipts.resolveEvidence).not.toHaveBeenCalled();
});
