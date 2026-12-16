import "server-only";
import { createHash } from "node:crypto";
import type { AppDb } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import type { PrivateObjectStoragePort } from "@/modules/creative/application/media-service";
import { DistributionReadDeniedError } from "@/modules/creative/infrastructure/distribution-media";
import { createR2PrivateMediaStorageFromEnv } from "@/modules/creative/infrastructure/media/r2-private-storage";
import {
  type InstagramCopyBudget,
  withInstagramCopyTransaction,
} from "./instagram-copy-budget";
import { loadInstagramOriginalFetchCopyInTransaction } from "./instagram-derived-distribution";
import { assertInstagramFetchUseStillCurrent } from "./instagram-provider-fetch-authorization";
import {
  type InstagramProviderFetchAuthority,
  readInstagramProviderFetchAuthority,
} from "./instagram-provider-fetch-token";

type Facts = Awaited<
  ReturnType<typeof loadInstagramOriginalFetchCopyInTransaction>
>;
function sameBinding(left: Facts, right: Facts) {
  return (
    left.workspaceId === right.workspaceId &&
    left.objectKey === right.objectKey &&
    left.objectVersion === right.objectVersion &&
    left.checksumSha256 === right.checksumSha256 &&
    left.byteSize === right.byteSize &&
    left.reviewedUseCanonical === right.reviewedUseCanonical
  );
}
export function createInstagramProviderMediaReader(
  db: AppDb,
  storageFactory?: (
    budget: InstagramCopyBudget,
  ) => Pick<PrivateObjectStoragePort, "readImmutable">,
) {
  let request:
    | { handle: InstagramProviderFetchAuthority; budget: InstagramCopyBudget }
    | undefined;
  let verified: { facts: Facts; bytes: Uint8Array } | undefined;
  let closed = false;
  function bind(
    handle: InstagramProviderFetchAuthority,
    budget: InstagramCopyBudget,
  ) {
    if (
      closed ||
      (request && (request.handle !== handle || request.budget !== budget))
    )
      throw new DistributionReadDeniedError();
    request ??= { handle, budget };
  }
  function close(handle: InstagramProviderFetchAuthority) {
    if (request && request.handle !== handle) return;
    closed = true;
    verified?.bytes.fill(0);
    verified = undefined;
    request = undefined;
  }
  async function authorize(
    cap: ServiceCapability,
    handle: InstagramProviderFetchAuthority,
    budget: InstagramCopyBudget,
  ) {
    budget.remaining();
    readInstagramProviderFetchAuthority(handle);
    bind(handle, budget);
    const facts = await withInstagramCopyTransaction(db, budget, (tx) =>
      loadInstagramOriginalFetchCopyInTransaction(tx, cap, handle),
    );
    budget.remaining();
    readInstagramProviderFetchAuthority(handle);
    bind(handle, budget);
    assertInstagramFetchUseStillCurrent(facts.reviewedUseCanonical);
    return facts;
  }
  return {
    authorize,
    close,
    async read(
      cap: ServiceCapability,
      handle: InstagramProviderFetchAuthority,
      start: number,
      endExclusive: number,
      budget: InstagramCopyBudget,
    ) {
      let owned: Uint8Array | undefined;
      try {
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(endExclusive) ||
          start < 0 ||
          endExclusive <= start ||
          endExclusive - start > 8 * 1024 * 1024
        )
          throw new DistributionReadDeniedError();
        const before = await authorize(cap, handle, budget);
        if (before.byteSize > 52_428_800 || endExclusive > before.byteSize)
          throw new DistributionReadDeniedError();
        if (verified && !sameBinding(verified.facts, before))
          throw new DistributionReadDeniedError();
        if (!verified) {
          const storage =
            storageFactory?.(budget) ??
            createR2PrivateMediaStorageFromEnv(process.env, {
              deadlineAtMs: Date.now() + budget.remaining(),
              signal: budget.signal,
            });
          if (!storage) throw new DistributionReadDeniedError();
          const fetched = await storage.readImmutable({
            workspaceId: before.workspaceId,
            objectKey: before.objectKey,
            objectVersion: before.objectVersion,
            maxBytes: before.byteSize,
          });
          budget.remaining();
          readInstagramProviderFetchAuthority(handle);
          bind(handle, budget);
          owned = Uint8Array.from(fetched);
          budget.remaining();
          if (
            owned.byteLength !== before.byteSize ||
            createHash("sha256").update(owned).digest("hex") !==
              before.checksumSha256
          )
            throw new DistributionReadDeniedError();
        }
        const after = await authorize(cap, handle, budget);
        if (!sameBinding(before, after))
          throw new DistributionReadDeniedError();
        if (!verified) {
          if (!owned) throw new DistributionReadDeniedError();
          verified = { facts: before, bytes: owned };
          owned = undefined;
        }
        // Only bytes are retained. Authority is reloaded before and after every
        // delivered copy; a Buffer view can never retain or expose this parent.
        const bytes = Uint8Array.from(
          verified.bytes.subarray(start, endExclusive),
        );
        readInstagramProviderFetchAuthority(handle);
        budget.remaining();
        return bytes;
      } catch (error) {
        owned?.fill(0);
        close(handle);
        throw error;
      }
    },
  };
}
