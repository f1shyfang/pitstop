import type { ServiceCapability } from "@/lib/jobs/service";
import type { CaptureProjectionClaim } from "../infrastructure/capture-lookup-proof";

export type CaptureProjectionStoreResult =
  | { disposition: "lease_lost" }
  | { disposition: "retry" }
  | {
      disposition: "completed";
      outcome: "paid" | "capture_with_hold";
    };

export interface CaptureProjectionRunnerStore {
  claimCaptureLookup(input: {
    workerId: string;
    leaseMilliseconds: number;
  }): Promise<CaptureProjectionClaim | null>;
  projectCaptureLookup(
    capability: ServiceCapability,
    claim: CaptureProjectionClaim,
  ): Promise<CaptureProjectionStoreResult>;
}

export async function runCaptureProjectionBatch(input: {
  store: CaptureProjectionRunnerStore;
  capability: ServiceCapability;
  workerId: string;
  maxJobs?: number;
  leaseMilliseconds?: number;
}): Promise<{
  claimed: number;
  completed: number;
  unknown: number;
  failed: number;
}> {
  const maxJobs = boundedInteger(input.maxJobs ?? 5, 1, 50);
  const leaseMilliseconds = boundedInteger(
    input.leaseMilliseconds ?? 30_000,
    5_000,
    300_000,
  );
  let claimed = 0;
  let completed = 0;
  let unknown = 0;
  let failed = 0;
  while (claimed < maxJobs) {
    const claim = await input.store.claimCaptureLookup({
      workerId: input.workerId,
      leaseMilliseconds,
    });
    if (!claim) break;
    claimed += 1;
    try {
      const result = await input.store.projectCaptureLookup(
        input.capability,
        claim,
      );
      if (result.disposition === "completed") completed += 1;
      else if (result.disposition === "retry") unknown += 1;
    } catch {
      failed += 1;
    }
  }
  return { claimed, completed, unknown, failed };
}

function boundedInteger(value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new RangeError(`Value must be an integer from ${min} to ${max}`);
  return value;
}
