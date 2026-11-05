import { randomUUID } from "node:crypto";
import { rename, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export type CheckpointRetryReceipt = Readonly<{
  code: "ENOSPC";
  attempt: number;
  delayMs: 5000;
}>;

export type CheckpointFileSystem = Readonly<{
  writeFile(
    path: string,
    data: string | Uint8Array,
    options: { flag: "wx"; mode: number },
  ): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
  unlink(path: string): Promise<void>;
}>;

type CheckpointWriteOptions = Readonly<{
  fileSystem?: CheckpointFileSystem;
  wait?: (milliseconds: number) => Promise<void>;
  maxAttempts?: number;
  onRetry?: (receipt: CheckpointRetryReceipt) => void;
}>;

const fileSystem: CheckpointFileSystem = { writeFile, rename, unlink };
const wait = (milliseconds: number) =>
  new Promise<void>((resolveWait) => setTimeout(resolveWait, milliseconds));
const isEnospc = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ENOSPC";
const hasCode = (error: unknown, code: string) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code;

async function removeTemporaryFile(io: CheckpointFileSystem, path: string) {
  try {
    await io.unlink(path);
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
  }
}

/** Atomically replaces one checkpoint while preserving the last complete artifact on failure. */
export async function writeAtomicCheckpoint(
  path: string,
  data: string | Uint8Array,
  options: CheckpointWriteOptions = {},
): Promise<void> {
  const io = options.fileSystem ?? fileSystem;
  const waitBeforeRetry = options.wait ?? wait;
  const maxAttempts = options.maxAttempts ?? 61;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 61)
    throw new RangeError("Checkpoint write attempts must be between 1 and 61.");

  const absolute = resolve(path);
  const payload = typeof data === "string" ? data : new Uint8Array(data);
  const retryNoSpace = async (attempt: number) => {
    const receipt: CheckpointRetryReceipt = {
      code: "ENOSPC",
      attempt,
      delayMs: 5000,
    };
    console.warn("outbound_checkpoint_retry", JSON.stringify(receipt));
    options.onRetry?.(receipt);
    await waitBeforeRetry(receipt.delayMs);
  };
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const temporary = `${absolute}.${randomUUID()}.tmp`;
    try {
      await io.writeFile(temporary, payload, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (hasCode(error, "EEXIST")) throw error;
      await removeTemporaryFile(io, temporary);
      if (!isEnospc(error) || attempt === maxAttempts) throw error;
      await retryNoSpace(attempt);
      continue;
    }

    try {
      await io.rename(temporary, absolute);
      return;
    } catch (error) {
      await removeTemporaryFile(io, temporary);
      if (isEnospc(error) && attempt < maxAttempts) {
        await retryNoSpace(attempt);
        continue;
      }
      throw error;
    }
  }
}
