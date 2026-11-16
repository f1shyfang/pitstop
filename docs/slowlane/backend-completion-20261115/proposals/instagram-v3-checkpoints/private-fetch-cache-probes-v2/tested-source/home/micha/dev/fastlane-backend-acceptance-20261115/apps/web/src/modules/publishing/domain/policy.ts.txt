import { PublishingError } from "./errors";

export function validateDailyLimit(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 10)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Daily automation limit must be an integer from 1 to 10.",
    );
  return value;
}

export function canAutomationExecute(input: {
  enabled: boolean;
  approvedDigest: string | null;
  snapshotDigest: string;
  allowanceAvailable: boolean;
}): boolean {
  return (
    input.enabled &&
    input.allowanceAvailable &&
    input.approvedDigest !== null &&
    input.approvedDigest === input.snapshotDigest
  );
}
