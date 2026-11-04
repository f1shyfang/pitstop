import "server-only";
import { createHash } from "node:crypto";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { GenerationUnavailableError } from "../application/generation-jobs";
import type {
  MediaProbePort,
  PrivateObjectStoragePort,
} from "../application/media-service";
import type {
  CreativeSql,
  CreativeSqlTransaction,
} from "./postgres-creative-repository";
import {
  MAX_BRAND_REFERENCE_IMAGE_BYTES,
  PINNED_BRAND_REFERENCE_MODEL_KEY,
  PINNED_BRAND_REFERENCE_MODEL_VERSION,
} from "./providers/brand-image-reference";
import type { ProviderReferenceImage } from "./providers/contracts";

type JobSource = {
  workspace_id: string;
  actor_id: string;
  input_hash: string;
  input_snapshot: Record<string, unknown>;
  operation: string;
  capability_version: string;
};
type Source = {
  assetId: string;
  version: string;
  mime: ProviderReferenceImage["mime"];
  bytes: number;
  checksum: string;
  objectKey: string;
  objectVersion: string;
  width: number;
  height: number;
  brandHash: string;
  inputHash: string;
};
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha256 = /^[0-9a-f]{64}$/;
function unavailable(): never {
  throw new GenerationUnavailableError(
    "The captured Brand reference image is unavailable for this provider.",
  );
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    unavailable();
  return value as Record<string, unknown>;
}

type Preparation = {
  workspaceId: string;
  operation: string;
  model: string;
  modeKey: string;
  capabilityVersion: string;
  sources: Record<string, unknown>;
};

function capturedImage(input: Preparation) {
  if (
    input.model !== PINNED_BRAND_REFERENCE_MODEL_KEY ||
    input.modeKey !== "ai:image" ||
    input.capabilityVersion !== PINNED_BRAND_REFERENCE_MODEL_VERSION ||
    !["image", "persona_base"].includes(input.operation)
  )
    unavailable();
  const references = input.sources;
  if (
    !Array.isArray(references.media) ||
    references.media.length ||
    !Array.isArray(references.sets) ||
    references.sets.length
  )
    unavailable();
  const brand = record(references.brand);
  if (
    brand.schemaVersion !== 2 ||
    brand.workspaceId !== input.workspaceId ||
    brand.timezone !== "UTC" ||
    typeof brand.contentHash !== "string" ||
    !sha256.test(brand.contentHash)
  )
    unavailable();
  if (brand.promotion !== null) {
    const promotion = record(brand.promotion);
    if (
      promotion.lastDay !== null &&
      (typeof promotion.lastDay !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(promotion.lastDay) ||
        new Date().toISOString().slice(0, 10) > promotion.lastDay)
    )
      unavailable();
  }
  const media = record(brand.media);
  if (
    media.completeness !== "complete" ||
    !Array.isArray(media.assets) ||
    media.assets.length !== 1
  )
    unavailable();
  const asset = record(media.assets[0]);
  if (
    typeof asset.assetId !== "string" ||
    !uuid.test(asset.assetId) ||
    typeof asset.version !== "string" ||
    !/^[1-9]\d*$/.test(asset.version) ||
    !["image/jpeg", "image/png", "image/webp"].includes(
      String(asset.mimeType),
    ) ||
    !Number.isSafeInteger(asset.measuredBytes) ||
    Number(asset.measuredBytes) < 1 ||
    Number(asset.measuredBytes) > MAX_BRAND_REFERENCE_IMAGE_BYTES
  )
    unavailable();
  return {
    assetId: asset.assetId,
    version: asset.version,
    mime: asset.mimeType as ProviderReferenceImage["mime"],
    bytes: Number(asset.measuredBytes),
    brandHash: brand.contentHash,
  };
}

/** Reads private bytes only for an exact persisted, currently authorized worker job. */
export function createBrandReferenceImageMaterializer(input: {
  sql: CreativeSql;
  storage: Pick<PrivateObjectStoragePort, "readImmutable">;
  probe: MediaProbePort;
}) {
  return {
    canPrepare(preparation: Preparation): boolean {
      try {
        capturedImage(preparation);
        return true;
      } catch {
        return false;
      }
    },
    async materialize(command: {
      jobId: string;
      leaseToken: string;
      capability: ServiceCapability;
    }): Promise<{
      referenceImage: ProviderReferenceImage;
      brandContentHash: string;
    }> {
      assertServiceCapability(command.capability, "creative.jobs.run");
      if (
        !uuid.test(command.jobId) ||
        !command.leaseToken ||
        !input.sql.withServiceWorkspace
      )
        unavailable();
      const withWorkspace = input.sql.withServiceWorkspace.bind(input.sql);
      const [scope] = await input.sql.unsafe<{
        workspace_id: string;
        actor_id: string;
      }>("SELECT workspace_id,actor_id FROM creative_jobs WHERE id=$1", [
        command.jobId,
      ]);
      if (!scope) unavailable();

      const inspect = () =>
        withWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
          const source = await lockedSource(tx, command, scope);
          // Evaluate the clock after row locks, which may have waited past the lease.
          const [fence] = await tx.unsafe<{ live: boolean }>(
            "SELECT lease_until>clock_timestamp() AS live FROM creative_jobs WHERE id=$1 AND workspace_id=$2 AND actor_id=$3 AND lease_token=$4",
            [
              command.jobId,
              scope.workspace_id,
              scope.actor_id,
              command.leaseToken,
            ],
          );
          if (fence?.live !== true) unavailable();
          return source;
        });

      const before = await inspect();
      // Network/decoder work does not retain Identity or media locks.
      const bytes = await input.storage
        .readImmutable({
          workspaceId: scope.workspace_id,
          objectKey: before.objectKey,
          objectVersion: before.objectVersion,
          maxBytes: MAX_BRAND_REFERENCE_IMAGE_BYTES,
        })
        .catch(() => unavailable());
      if (
        bytes.byteLength !== before.bytes ||
        bytes.byteLength < 1 ||
        bytes.byteLength > MAX_BRAND_REFERENCE_IMAGE_BYTES ||
        createHash("sha256").update(bytes).digest("hex") !== before.checksum
      )
        unavailable();
      const measured = await input.probe
        .inspect(bytes, before.mime)
        .catch(() => unavailable());
      if (
        measured.kind !== "image" ||
        measured.mime !== before.mime ||
        measured.width !== before.width ||
        measured.height !== before.height
      )
        unavailable();

      const after = await inspect();
      if (JSON.stringify(after) !== JSON.stringify(before)) unavailable();
      return {
        referenceImage: {
          assetId: before.assetId,
          version: before.version,
          mime: before.mime,
          dataUri: `data:${before.mime};base64,${Buffer.from(bytes).toString("base64")}`,
        },
        brandContentHash: before.brandHash,
      };
    },
  };
}

async function lockedSource(
  tx: CreativeSqlTransaction,
  command: { jobId: string; leaseToken: string },
  scope: { workspace_id: string; actor_id: string },
): Promise<Source> {
  const [job] = await tx.unsafe<JobSource>(
    `SELECT j.workspace_id,j.actor_id,j.input_hash,j.input_snapshot,j.operation,q.capability_version
       FROM creative_jobs j JOIN creative_quotes q
         ON q.workspace_id=j.workspace_id AND q.id=j.quote_id AND q.input_hash=j.input_hash
     WHERE j.id=$1 AND j.workspace_id=$2 AND j.actor_id=$3 AND j.lease_token=$4
       AND j.lease_until>clock_timestamp() AND j.execution_state='queued' AND j.settlement_state='reserved'
       AND j.output_quota_state='reserved' FOR UPDATE OF j`,
    [command.jobId, scope.workspace_id, scope.actor_id, command.leaseToken],
  );
  if (
    !job ||
    !sha256.test(job.input_hash) ||
    job.capability_version !== PINNED_BRAND_REFERENCE_MODEL_VERSION ||
    !["image", "persona_base"].includes(job.operation)
  )
    unavailable();
  const snapshot = record(job.input_snapshot);
  const source = capturedImage({
    workspaceId: scope.workspace_id,
    operation: job.operation,
    model: String(snapshot.model ?? ""),
    modeKey: String(snapshot.modeKey ?? ""),
    capabilityVersion: job.capability_version,
    sources: record(snapshot.references),
  });
  const [row] = await tx.unsafe<{
    version: number;
    mime: string;
    byte_size: number | string;
    checksum_sha256: string;
    object_key: string;
    storage_version: string;
    width: number;
    height: number;
  }>(
    `SELECT version,mime,byte_size,checksum_sha256,object_key,storage_version,width,height
       FROM creative_media WHERE workspace_id=$1 AND id=$2 AND status='ready'
        AND upload_state='complete' AND quota_state='committed' FOR SHARE`,
    [scope.workspace_id, source.assetId],
  );
  if (
    !row ||
    String(row.version) !== source.version ||
    row.mime !== source.mime ||
    Number(row.byte_size) !== source.bytes ||
    !sha256.test(row.checksum_sha256) ||
    !row.object_key ||
    !row.storage_version ||
    !Number.isSafeInteger(row.width) ||
    !Number.isSafeInteger(row.height) ||
    row.width < 1 ||
    row.height < 1 ||
    row.width > 4096 ||
    row.height > 4096 ||
    row.width * row.height > 16_777_216
  )
    unavailable();
  return {
    ...source,
    checksum: row.checksum_sha256,
    objectKey: row.object_key,
    objectVersion: row.storage_version,
    width: row.width,
    height: row.height,
    inputHash: job.input_hash,
  };
}
