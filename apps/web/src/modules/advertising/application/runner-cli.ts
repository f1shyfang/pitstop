import "server-only";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { runAdvertisingJobBatch } from "./server-composition";

/** Trusted scheduler/CLI entry point. Tenant and actor IDs always come from persisted jobs. */
export async function runAdvertisingOperationsCli(
  options: { limit?: number; budgetMs?: number } = {},
) {
  const capability = serviceCapabilityForCli("advertising.jobs.run");
  return runAdvertisingJobBatch(capability, {
    limit: Math.max(1, Math.min(25, Math.floor(options.limit ?? 10))),
    budgetMs: Math.max(
      1_000,
      Math.min(30_000, Math.floor(options.budgetMs ?? 25_000)),
    ),
  });
}
