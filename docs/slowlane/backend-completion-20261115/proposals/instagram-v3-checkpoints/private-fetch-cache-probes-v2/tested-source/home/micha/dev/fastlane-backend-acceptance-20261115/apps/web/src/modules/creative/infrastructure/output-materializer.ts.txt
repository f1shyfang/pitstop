import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { GeneratedOutputStoragePort } from "../application/generated-output-storage";
import {
  GeneratedOutputStorageUnknownError,
  GeneratedOutputStorageValidationError,
} from "../application/generated-output-storage";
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
  generatedOutputStorage?: GeneratedOutputStoragePort;
  probe: MediaProbePort;
  quota?: MediaQuotaPort;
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
      maxOutputBytes,
      deadlineAt,
      recordIntent,
      recordStored,
      recordQuotaState,
      terminalEvidence,
      existingIntents,
    }) {
      if (
        !/^[0-9a-f-]{36}$/i.test(workspaceId) ||
        !/^[0-9a-f-]{36}$/i.test(jobId)
      )
        throw new Error("OUTPUT_SCOPE_INVALID");
      if (!terminalEvidence && !input.quota)
        throw new Error("OUTPUT_QUOTA_UNAVAILABLE");
      if (outputUrls.length < 1 || outputUrls.length > MAX_OUTPUTS)
        throw new OutputVerificationError("OUTPUT_COUNT_INVALID");
      const download = (provider as ArtifactProvider).downloadArtifact;
      if (typeof download !== "function")
        throw new Error("OUTPUT_PROVIDER_UNSUPPORTED");
      const objects: Record<string, unknown>[] = [];
      let actualBytes = 0;
      if (terminalEvidence) {
        const storage = input.generatedOutputStorage;
        if (!storage) throw new Error("GENERATION_OUTPUT_STORAGE_UNAVAILABLE");
        if (outputUrls.length !== 1)
          throw new OutputVerificationError("OUTPUT_COUNT_INVALID");
        const prior = existingIntents?.["0"];
        if (prior && typeof prior.writeAttemptKey === "string") {
          if (
            typeof prior.objectKey !== "string" ||
            typeof prior.objectVersion !== "string" ||
            typeof prior.assetId !== "string" ||
            typeof prior.mime !== "string" ||
            typeof prior.checksumSha256 !== "string" ||
            typeof prior.byteSize !== "number"
          )
            throw new Error("OUTPUT_PUT_RECONCILIATION_REQUIRED");
          return {
            jobId,
            objects: [
              {
                assetId: prior.assetId,
                reservationId: outputQuotaReservationId,
                sourceJobId: jobId,
                objectKey: prior.objectKey,
                objectVersion: prior.objectVersion,
                mime: prior.mime,
                byteSize: prior.byteSize,
                checksumSha256: prior.checksumSha256,
                width: prior.width ?? null,
                height: prior.height ?? null,
                durationMs: prior.durationMs ?? null,
              },
            ],
          };
        }
        const url = outputUrls[0];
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
          artifact.bytes.byteLength > maxBytes ||
          (maxOutputBytes !== undefined &&
            artifact.bytes.byteLength > maxOutputBytes)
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
        const assetId = outputAssetId(jobId, 0);
        const writeAttemptKey = randomUUID();
        const objectKey = storage.keyForAttempt({
          workspaceId,
          jobId,
          writeAttemptKey,
        });
        const payload = {
          assetId,
          objectKey,
          writeAttemptKey,
          checksumSha256,
          byteSize: artifact.bytes.byteLength,
          mime: contentType,
          width: inspected.width ?? null,
          height: inspected.height ?? null,
          durationMs: inspected.durationMs ?? null,
          quotaState: "reserved",
        };
        const intent = await terminalEvidence.append({
          receiptType: "output_put_intent",
          attemptKey: writeAttemptKey,
          objectKey,
          payload,
        });
        await recordIntent(0, {
          ...payload,
          writeAttemptKey,
          putIntentReceiptId: intent.id,
        });
        let stored: Awaited<ReturnType<GeneratedOutputStoragePort["put"]>>;
        try {
          stored = await storage.put({
            workspaceId,
            jobId,
            bytes: artifact.bytes,
            mime: contentType as
              | "image/jpeg"
              | "image/png"
              | "image/webp"
              | "video/mp4"
              | "video/quicktime",
            checksumSha256,
            writeAttemptKey,
          });
        } catch (error) {
          if (error instanceof GeneratedOutputStorageValidationError) {
            await terminalEvidence.append({
              receiptType: "output_put_failed",
              attemptKey: writeAttemptKey,
              objectKey,
              intentReceiptId: intent.id,
              payload: {
                ...payload,
                intentReceiptId: intent.id,
                definitiveFailure: true,
                outcome: "failed",
              },
            });
            throw new OutputVerificationError("OUTPUT_STORAGE_REJECTED");
          } else {
            const requestId =
              error instanceof GeneratedOutputStorageUnknownError
                ? error.details.requestId
                : undefined;
            await terminalEvidence.append({
              receiptType: "output_put_unknown",
              attemptKey: writeAttemptKey,
              objectKey,
              intentReceiptId: intent.id,
              ...(requestId ? { providerRequestId: requestId } : {}),
              payload: {
                ...payload,
                intentReceiptId: intent.id,
                outcome: "unknown",
              },
            });
          }
          throw error;
        }
        if (
          stored.objectKey !== objectKey ||
          typeof stored.objectVersion !== "string" ||
          stored.objectVersion.length === 0 ||
          stored.byteSize !== artifact.bytes.byteLength ||
          stored.checksumSha256 !== checksumSha256
        ) {
          await terminalEvidence.append({
            receiptType: "output_put_unknown",
            attemptKey: writeAttemptKey,
            objectKey,
            intentReceiptId: intent.id,
            providerRequestId: stored.requestId,
            payload: {
              ...payload,
              intentReceiptId: intent.id,
              outcome: "unknown",
            },
          });
          throw new Error("GENERATION_OUTPUT_PUT_RECEIPT_MISMATCH");
        }
        await terminalEvidence.append({
          receiptType: "output_put_confirmed",
          attemptKey: writeAttemptKey,
          objectKey: stored.objectKey,
          objectVersion: stored.objectVersion,
          intentReceiptId: intent.id,
          providerRequestId: stored.requestId,
          payload: {
            ...payload,
            intentReceiptId: intent.id,
            objectKey: stored.objectKey,
            objectVersion: stored.objectVersion,
            byteSize: stored.byteSize,
            checksumSha256: stored.checksumSha256,
          },
        });
        await recordStored(0, stored.objectKey, stored.objectVersion);
        const item = {
          assetId,
          reservationId: outputQuotaReservationId,
          sourceJobId: jobId,
          objectKey: stored.objectKey,
          objectVersion: stored.objectVersion,
          mime: inspected.mime,
          byteSize: stored.byteSize,
          checksumSha256: stored.checksumSha256,
          width: inspected.width ?? null,
          height: inspected.height ?? null,
          durationMs: inspected.durationMs ?? null,
        };
        objects.push(item);
        return { jobId, objects };
      }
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
      const quota = await input.quota!.lookup({
        workspaceId,
        reservationId: outputQuotaReservationId,
        reservationKey: outputQuotaKey,
      });
      if (quota.state === "held")
        await input.quota!.commit(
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
      jobId,
      intents,
      outputQuotaReservationId,
      outputQuotaKey,
      outputQuotaState,
      recordIntent,
      recordQuotaState,
      terminalEvidence,
    }) {
      if (terminalEvidence) {
        const storage = input.generatedOutputStorage;
        if (!storage) throw new Error("GENERATION_OUTPUT_STORAGE_UNAVAILABLE");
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
            index !== 0 ||
            typeof value.writeAttemptKey !== "string" ||
            typeof value.objectKey !== "string" ||
            (value.objectVersion !== undefined &&
              typeof value.objectVersion !== "string")
          )
            throw new Error("OUTPUT_CLEANUP_IDENTITY_UNKNOWN");
          if (typeof value.objectVersion !== "string") continue;
          const writeAttemptKey = value.writeAttemptKey;
          const objectKey = value.objectKey;
          const objectVersion = value.objectVersion;
          const confirmedDeletion = await terminalEvidence.find({
            receiptType: "output_delete_confirmed",
            attemptKey: writeAttemptKey,
          });
          if (confirmedDeletion) {
            const deleteIntent = await terminalEvidence.find({
              receiptType: "output_delete_intent",
              attemptKey: writeAttemptKey,
            });
            if (
              !deleteIntent ||
              !confirmedDeletion.providerRequestId ||
              confirmedDeletion.objectKey !== objectKey ||
              confirmedDeletion.objectVersion !== objectVersion ||
              confirmedDeletion.payload.outcome !== "deleted" ||
              confirmedDeletion.payload.deleteIntentReceiptId !==
                deleteIntent.id ||
              deleteIntent.objectKey !== objectKey ||
              deleteIntent.objectVersion !== objectVersion ||
              deleteIntent.payload.outcome !== "pending"
            )
              throw new Error("OUTPUT_DELETE_RECEIPT_LINEAGE_INVALID");
            await recordIntent(index, {
              ...value,
              deleteIntentReceiptId: deleteIntent.id,
              cleanupState: "complete",
            });
            continue;
          }
          const priorIntent = await terminalEvidence.find({
            receiptType: "output_delete_intent",
            attemptKey: writeAttemptKey,
          });
          if (
            priorIntent &&
            (priorIntent.objectKey !== objectKey ||
              priorIntent.objectVersion !== objectVersion ||
              priorIntent.payload.outcome !== "pending")
          )
            throw new Error("OUTPUT_DELETE_INTENT_LINEAGE_INVALID");
          const deletion =
            priorIntent ??
            (await terminalEvidence.append({
              receiptType: "output_delete_intent",
              attemptKey: writeAttemptKey,
              objectKey,
              objectVersion,
              payload: { objectKey, objectVersion, outcome: "pending" },
            }));
          await recordIntent(index, {
            ...value,
            deleteIntentReceiptId: deletion.id,
            cleanupState: "pending",
          });
          const result = await storage.delete({
            workspaceId,
            jobId,
            writeAttemptKey,
            objectKey,
            objectVersion,
          });
          await terminalEvidence.append({
            receiptType: "output_delete_confirmed",
            attemptKey: writeAttemptKey,
            objectKey,
            objectVersion,
            deleteIntentReceiptId: deletion.id,
            providerRequestId: result.requestId,
            payload: { objectKey, objectVersion, outcome: "deleted" },
          });
          await recordIntent(index, { ...value, cleanupState: "complete" });
        }
        return;
      }
      if (!input.quota) throw new Error("OUTPUT_QUOTA_UNAVAILABLE");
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
