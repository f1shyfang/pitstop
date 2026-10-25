import "server-only";
import { runAdvertisingOperations, type RunnerInput } from "./runner";

/** Thin CLI/scheduler entry point. Production dependencies are injected by the server composition root. */
export async function runAdvertisingOperationsCli(input: RunnerInput) {
  if (!input.workerId || input.workerId.length > 128)
    throw new Error("A bounded trusted worker identity is required.");
  return runAdvertisingOperations({
    ...input,
    maxOperations: Math.min(input.maxOperations ?? 25, 25),
    maxDurationMs: Math.min(input.maxDurationMs ?? 30_000, 30_000),
  });
}
