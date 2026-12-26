import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { purgeSocialPartials } from "./social-cleanup";

afterEach(() => vi.unstubAllEnvs());
it("requires configured Creative worker authority for partial cleanup and caps each batch", async () => {
  const execute = vi.fn();
  const tx = { execute } as unknown as AppTx;
  await expect(
    purgeSocialPartials(tx, {
      purpose: "creative.jobs.run",
    } as ServiceCapability),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
  vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
  for (const limit of [501, 0, -1, NaN, 1.5])
    await expect(
      purgeSocialPartials(
        tx,
        serviceCapabilityForCli("creative.jobs.run"),
        limit,
      ),
    ).rejects.toThrow("INVALID_LIMIT");
  expect(execute).not.toHaveBeenCalled();
});
