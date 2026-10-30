import "server-only";
import { createHash } from "node:crypto";
import type { OutputMaterializer } from "../application/generation-jobs";
import { OutputVerificationError } from "../application/generation-jobs";
import type {
  MediaProbePort,
  MediaQuotaPort,
  PrivateObjectStoragePort,
} from "../application/media-service";
import type { GenerationProvider } from "./providers/contracts";

const MAX_OUTPUTS = 10;
const MAX_IMAGE_OUTPUT_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_OUTPUT_BYTES = 50 * 1024 * 1024;
const acceptedMime = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/quicktime",
]);

type ArtifactProvider = GenerationProvider & {
  downloadArtifact?: (
    url: string,
    timeoutMs?: number,
  ) => Promise<{ bytes: Uint8Array; contentType?: string }>;
};

export function createPrivateOutputMaterializer(input: {
  storage: PrivateObjectStoragePort;
  probe: MediaProbePort;
  quota: MediaQuotaPort;
}): OutputMaterializer {
  return {
    async verifyAndStore({
      workspaceId,
      jobId,
      operation,
      provider,
      outputUrls,
      outputQuotaReservationId,
      outputQuotaKey,
      deadlineAt,
      recordIntent,
      recordStored,
      recordQuotaState,
    }) {
      if (
        !/^[0-9a-f-]{36}$/i.test(workspaceId) ||
        !/^[0-9a-f-]{36}$/i.test(jobId)
      )
        throw new Error("OUTPUT_SCOPE_INVALID");
      if (outputUrls.length < 1 || outputUrls.length > MAX_OUTPUTS)
        throw new OutputVerificationError("OUTPUT_COUNT_INVALID");
      const download = (provider as ArtifactProvider).downloadArtifact;
      if (typeof download !== "function")
        throw new Error("OUTPUT_PROVIDER_UNSUPPORTED");
      const objects: Record<string, unknown>[] = [];
      let actualBytes = 0;
      for (let index = 0; index < outputUrls.length; index += 1) {
        const url = outputUrls[index];
        const remaining =
          deadlineAt === undefined ? 20_000 : deadlineAt - Date.now() - 2_000;
        if (remaining < 1_000) throw new Error("RUNNER_DEADLINE");
        const artifact = await download.call(
          provider,
          url,
          Math.min(20_000, remaining),
        );
        const maxBytes =
          operation === "image"
            ? MAX_IMAGE_OUTPUT_BYTES
            : MAX_VIDEO_OUTPUT_BYTES;
        if (
          artifact.bytes.byteLength < 1 ||
          artifact.bytes.byteLength > maxBytes
        )
          throw new OutputVerificationError("OUTPUT_TOO_LARGE");
        const contentType = artifact.contentType?.toLowerCase();
        const kindMatches =
          operation === "image"
            ? contentType?.startsWith("image/")
            : contentType?.startsWith("video/");
        if (!contentType || !acceptedMime.has(contentType) || !kindMatches)
          throw new OutputVerificationError("OUTPUT_MIME_UNSUPPORTED");
        const inspected = await input.probe.inspect(
          artifact.bytes,
          contentType as Parameters<MediaProbePort["inspect"]>[1],
        );
        if (inspected.mime !== contentType || inspected.kind !== operation)
          throw new OutputVerificationError("OUTPUT_VERIFICATION_FAILED");
        if (
          !Number.isSafeInteger(inspected.width) ||
          !Number.isSafeInteger(inspected.height) ||
          inspected.width! < 1 ||
          inspected.height! < 1 ||
          inspected.width! > 4096 ||
          inspected.height! > 4096 ||
          inspected.width! * inspected.height! > 40_000_000
        )
          throw new OutputVerificationError("OUTPUT_DIMENSIONS_INVALID");
        if (
          operation === "video" &&
          (!Number.isSafeInteger(inspected.durationMs) ||
            inspected.durationMs! < 1 ||
            inspected.durationMs! > 600_000)
        )
          throw new OutputVerificationError("OUTPUT_DURATION_INVALID");
        const checksumSha256 = createHash("sha256")
          .update(artifact.bytes)
          .digest("hex");
        const assetId = outputAssetId(jobId, index);
        const idempotencyKey = `creative:${jobId}:output:${index}`;
        const objectKey = input.storage.immutableKey({
          workspaceId,
          idempotencyKey,
        });
        const intent = {
          assetId,
          idempotencyKey,
          reservationKey: outputQuotaKey,
          objectKey,
          checksumSha256,
          byteSize: artifact.bytes.byteLength,
          mime: contentType,
          reservationId: outputQuotaReservationId,
          quotaState: "reserved",
        };
        await recordIntent(index, intent);
        const stored = await input.storage.putImmutable({
          workspaceId,
          bytes: artifact.bytes,
          contentType,
          idempotencyKey,
        });
        await recordStored(index, stored.objectKey, stored.objectVersion);
        await recordIntent(index, {
          ...intent,
          objectKey: stored.objectKey,
          objectVersion: stored.objectVersion,
        });
        actualBytes += artifact.bytes.byteLength;
        objects.push({
          assetId,
          reservationId: outputQuotaReservationId,
          sourceJobId: jobId,
          objectKey: stored.objectKey,
          objectVersion: stored.objectVersion,
          mime: inspected.mime,
          byteSize: artifact.bytes.byteLength,
          checksumSha256,
          width: inspected.width ?? null,
          height: inspected.height ?? null,
          durationMs: inspected.durationMs ?? null,
        });
      }
      await recordQuotaState("commit_pending");
      const quota = await input.quota.lookup({
        workspaceId,
        reservationId: outputQuotaReservationId,
        reservationKey: outputQuotaKey,
      });
      if (quota.state === "held")
        await input.quota.commit(
          quota.reservationId ?? outputQuotaReservationId,
          actualBytes,
        );
      else if (quota.state !== "committed")
        throw new Error("OUTPUT_QUOTA_OUTCOME_UNKNOWN");
      await recordQuotaState("committed");
      return { jobId, objects };
    },
    async cleanup({
      workspaceId,
      intents,
      outputQuotaReservationId,
      outputQuotaKey,
      outputQuotaState,
      recordIntent,
      recordQuotaState,
    }) {
      const cleanupIntents: Array<{
        index: number;
        value: Record<string, unknown>;
        objectKey: string;
        objectVersion: string;
      }> = [];
      for (const [indexText, value] of Object.entries(intents)) {
        if (
          !value ||
          (value.cleanupState !== "pending" &&
            value.cleanupState !== "complete")
        )
          continue;
        const index = Number(indexText);
        if (
          !Number.isSafeInteger(index) ||
          String(index) !== indexText ||
          index < 0 ||
          index >= MAX_OUTPUTS ||
          typeof value.objectKey !== "string" ||
          value.objectKey.trim().length === 0 ||
          typeof value.objectVersion !== "string" ||
          value.objectVersion.trim().length === 0
        ) {
          throw new Error("OUTPUT_CLEANUP_IDENTITY_UNKNOWN");
        }
        cleanupIntents.push({
          index,
          value,
          objectKey: value.objectKey,
          objectVersion: value.objectVersion,
        });
      }
      for (const { index, value, objectKey, objectVersion } of cleanupIntents) {
        // Delete every exact object before releasing its shared byte reservation.
        await input.storage.remove({ workspaceId, objectKey, objectVersion });
        await recordIntent(index, { ...value, cleanupState: "complete" });
      }
      if (!outputQuotaKey || ["none", "released"].includes(outputQuotaState))
        return;
      await recordQuotaState("release_pending");
      const outcome = await input.quota.lookup({
        workspaceId,
        reservationId: outputQuotaReservationId,
        reservationKey: outputQuotaKey,
      });
      const reservationId = outcome.reservationId ?? outputQuotaReservationId;
      if (outcome.state === "held" || outcome.state === "committed") {
        if (!reservationId) throw new Error("OUTPUT_QUOTA_CLEANUP_UNKNOWN");
        await input.quota.release(reservationId);
      } else if (outcome.state !== "released" && outcome.state !== "absent")
        throw new Error("OUTPUT_QUOTA_CLEANUP_UNKNOWN");
      await recordQuotaState("released");
    },
    async issueRead({ workspaceId, manifest, ttlSeconds }) {
      const objects = manifest.objects;
      if (!Array.isArray(objects) || objects.length > MAX_OUTPUTS)
        throw new Error("OUTPUT_MANIFEST_INVALID");
      return Promise.all(
        objects.map(async (value) => {
          if (!value || typeof value !== "object")
            throw new Error("OUTPUT_MANIFEST_INVALID");
          const item = value as Record<string, unknown>;
          if (
            typeof item.objectKey !== "string" ||
            typeof item.objectVersion !== "string" ||
            typeof item.mime !== "string" ||
            !acceptedMime.has(item.mime)
          )
            throw new Error("OUTPUT_MANIFEST_INVALID");
          const url = await input.storage.issueRead({
            workspaceId,
            objectKey: item.objectKey,
            objectVersion: item.objectVersion,
            ttlSeconds,
          });
          return {
            mediaId: item.assetId,
            url,
            mime: item.mime,
            byteSize: item.byteSize,
            checksumSha256: item.checksumSha256,
            width: item.width,
            height: item.height,
            durationMs: item.durationMs,
            expiresInSeconds: ttlSeconds,
          };
        }),
      );
    },
  };
}

function outputAssetId(jobId: string, index: number) {
  const bytes = createHash("sha256")
    .update(`${jobId}:output:${index}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const value = bytes.toString("hex");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}
