import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { S3Client } from "@aws-sdk/client-s3";
import { vi } from "vitest";
import { hashCreativeInput } from "@/modules/creative/application/creative-service";
import type { ResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

/** Preexisting verified Creative source facts, matching the retained native
 * provenance fixture. No new generation/provider/delivery receipt is invented.
 * The actual Publishing media port revalidates all joins and retains the asset. */
export async function seedPublicationCreative(
  h: ResearchFixture,
  f: { workspaceId: string; actor: { userId: string } },
  objects: Map<string, { workspaceId: string; bytes: Buffer; sha: string }>,
) {
  const creativeId = randomUUID(),
    variantId = randomUUID(),
    mediaId = randomUUID(),
    annotationId = randomUUID(),
    quoteId = randomUUID(),
    jobId = randomUUID();
  const bytes = Buffer.from("owned-preverified-video-fixture"),
    sha = createHash("sha256").update(bytes).digest("hex"),
    key = `creative/private/${f.workspaceId}/${mediaId}`;
  const version = Buffer.from(
    JSON.stringify({ purpose: "object", workspaceId: f.workspaceId, key }),
  ).toString("base64url");
  const snapshot = {
      variantId,
      creativeId,
      annotationRevisionId: annotationId,
      variantVersion: 1,
      variantInputHash: "a".repeat(64),
    },
    digest = hashCreativeInput(snapshot);
  const manifest = {
    objects: [
      {
        assetId: mediaId,
        objectKey: key,
        objectVersion: version,
        mime: "video/mp4",
        byteSize: bytes.byteLength,
        checksumSha256: sha,
      },
    ],
  };
  await h.client.begin(async (tx) => {
    await tx`INSERT INTO creative_creatives(workspace_id,id,created_by,updated_by,title,format_key,mode_key) VALUES(${f.workspaceId},${creativeId},${f.actor.userId},${f.actor.userId},'Controlled existing video','video','video')`;
    await tx`INSERT INTO creative_variants(workspace_id,id,creative_id,created_by,draft_input_hash) VALUES(${f.workspaceId},${variantId},${creativeId},${f.actor.userId},${"a".repeat(64)})`;
    await tx`INSERT INTO creative_annotation_revisions(workspace_id,id,variant_id,revision,caption,edited_by) VALUES(${f.workspaceId},${annotationId},${variantId},1,'Approved title',${f.actor.userId})`;
    await tx`INSERT INTO creative_annotation_heads(workspace_id,variant_id,revision_id) VALUES(${f.workspaceId},${variantId},${annotationId})`;
    await tx`INSERT INTO creative_quotes(workspace_id,id,actor_id,operation,input_snapshot,input_hash,billing_quote_id,expires_at,approved_at) VALUES(${f.workspaceId},${quoteId},${f.actor.userId},'video',${JSON.stringify(snapshot)}::jsonb,${digest},${`existing-source:${quoteId}`},clock_timestamp()+interval '1 day',clock_timestamp())`;
    await tx`INSERT INTO creative_jobs(workspace_id,id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,provider_client_ref,execution_state,settlement_state,result_manifest) VALUES(${f.workspaceId},${jobId},${f.actor.userId},${quoteId},'video',${JSON.stringify(snapshot)}::jsonb,${digest},${jobId},${digest},${`existing:${jobId}`},'output_verified','captured',${JSON.stringify(manifest)}::jsonb)`;
    await tx`UPDATE creative_quotes SET consumed_by_job_id=${jobId} WHERE workspace_id=${f.workspaceId} AND id=${quoteId}`;
    await tx`INSERT INTO creative_media(workspace_id,id,created_by,object_key,storage_version,source_job_id,reservation_id,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,duration_ms,multipart_state,status,upload_state,quota_state,expires_at) VALUES(${f.workspaceId},${mediaId},${f.actor.userId},${key},${version},${jobId},${`existing-source:${jobId}`},'generated_output',${bytes.byteLength},${bytes.byteLength},'video/mp4',${sha},720,1280,1000,'complete','ready','complete','committed',clock_timestamp()+interval '1 day')`;
  });
  objects.set(key, { workspaceId: f.workspaceId, bytes, sha });
  return { variantId, mediaId, sha, bytes };
}
export function controlPublicationStorageTransport(
  objects: Map<string, { workspaceId: string; bytes: Buffer; sha: string }>,
) {
  return vi
    .spyOn(S3Client.prototype, "send")
    .mockImplementation(async (command: any) => {
      const input = command.input as { Key: string; Range?: string },
        object = objects.get(input.Key);
      if (!object) throw new Error("unowned_storage_request");
      const headers = {
        ContentLength: object.bytes.byteLength,
        ContentType: "video/mp4",
        Metadata: { workspace: object.workspaceId, sha256: object.sha },
        ETag: '"owned-etag"',
        $metadata: {
          httpStatusCode: 200,
          requestId: "controlled-storage-transport",
        },
      };
      if (command.constructor.name === "HeadObjectCommand") return headers;
      if (command.constructor.name !== "GetObjectCommand")
        throw new Error("storage_write_forbidden");
      const range = input.Range?.match(/^bytes=(\d+)-(\d+)$/u),
        start = range ? Number(range[1]) : 0,
        end = range ? Number(range[2]) : object.bytes.byteLength - 1;
      return {
        ...headers,
        ContentLength: end - start + 1,
        ContentRange: `bytes ${start}-${end}/${object.bytes.byteLength}`,
        Body: Readable.from([object.bytes.subarray(start, end + 1)]),
      };
    });
}
