import "server-only";
import { z } from "zod";
import {
  assertSuccess,
  type ProviderTransport,
  responseJson,
} from "../transport";
import { chunkRange, type ProviderEvidence } from "./contracts";

export const TIKTOK_CHUNK_BYTES = 5_000_000;
export const TIKTOK_MAX_MERGED_TAIL_BYTES = 10_000_000;

export function tiktokUploadChunks(
  size: number,
): readonly ReturnType<typeof chunkRange>[] {
  if (!Number.isSafeInteger(size) || size < 1)
    throw new RangeError("Video size is invalid.");
  if (size < TIKTOK_CHUNK_BYTES) return [chunkRange(0, size, size)];
  const count = Math.floor(size / TIKTOK_CHUNK_BYTES);
  const nominalBytes = Math.floor(size / count);
  if (nominalBytes > TIKTOK_MAX_MERGED_TAIL_BYTES)
    throw new RangeError(
      "TikTok merged upload tail is outside the supported range.",
    );
  const chunks = [];
  let start = 0;
  while (start < size) {
    const length = Math.min(nominalBytes, size - start);
    chunks.push(chunkRange(start, length, size));
    start += length;
  }
  return chunks;
}

const initResponse = z.object({
  data: z.object({
    publish_id: z.string().min(1),
    upload_url: z.string().url().optional(),
  }),
});

export async function tiktokInitialize(
  transport: ProviderTransport,
  input: {
    token: string;
    videoSize: number;
    title: string;
    privacyLevel: "PUBLIC_TO_EVERYONE";
    mode: "direct" | "inbox";
  },
) {
  const chunks = tiktokUploadChunks(input.videoSize);
  const endpoint = input.mode === "inbox" ? "video/inbox/" : "video/";
  const response = await transport.request("tiktok", {
    url: `https://open.tiktokapis.com/v2/post/publish/${endpoint}init/`,
    method: "POST",
    token: input.token,
    headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({
      post_info: { title: input.title, privacy_level: input.privacyLevel },
      source_info: {
        source: "FILE_UPLOAD",
        video_size: input.videoSize,
        chunk_size: chunks[0]?.length,
        total_chunk_count: chunks.length,
      },
    }),
  });
  await assertSuccess(response);
  const result = initResponse.safeParse(await responseJson(response));
  if (!result.success)
    throw new Error(
      "TikTok initialization response omitted the publish identifier.",
    );
  const uploadUrl = result.data.data.upload_url;
  if (uploadUrl) new URL(uploadUrl); // Transport enforces allowed provider hosts at transfer time.
  return { publishId: result.data.data.publish_id, uploadUrl, chunks };
}

export async function tiktokUploadChunk(
  transport: ProviderTransport,
  input: {
    uploadUrl: string;
    chunk: ReturnType<typeof chunkRange>;
    bytes: Uint8Array;
  },
) {
  if (input.bytes.byteLength !== input.chunk.length)
    throw new RangeError(
      "TikTok chunk bytes do not match the requested range.",
    );
  const response = await transport.request("tiktok", {
    url: input.uploadUrl,
    method: "PUT",
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(input.chunk.length),
      "Content-Range": `bytes ${input.chunk.start}-${input.chunk.endInclusive}/${input.chunk.total}`,
    },
    body: new Blob(
      [
        input.bytes.buffer.slice(
          input.bytes.byteOffset,
          input.bytes.byteOffset + input.bytes.byteLength,
        ) as ArrayBuffer,
      ],
      { type: "video/mp4" },
    ),
  });
  if (
    response.status !== 206 &&
    response.status !== 201 &&
    response.status !== 200
  )
    await assertSuccess(response);
  const acknowledged =
    response.headers.get("content-range") ?? response.headers.get("range");
  if (acknowledged && !acknowledged.includes(String(input.chunk.endInclusive)))
    throw new Error("TikTok acknowledged an unexpected upload range.");
  return {
    complete: response.status === 201 || response.status === 200,
    acknowledgedRange: acknowledged,
  };
}

export function tiktokEvidence(input: {
  status: string;
  publicPostId?: string;
  inboxHandoff?: boolean;
}): ProviderEvidence {
  if (input.status === "PUBLISH_COMPLETE" && input.publicPostId)
    return {
      kind: "public",
      externalId: input.publicPostId,
      public: true,
      reason: null,
    };
  if (input.status === "SEND_TO_USER_INBOX" && input.inboxHandoff)
    return {
      kind: "inbox_handoff",
      externalId: input.publicPostId ?? null,
      public: false,
      reason: null,
    };
  if (
    input.status === "PROCESSING_UPLOAD" ||
    input.status === "PROCESSING_DOWNLOAD"
  )
    return {
      kind: "processing",
      externalId: null,
      public: false,
      reason: null,
    };
  if (input.status === "FAILED")
    return {
      kind: "failed",
      externalId: null,
      public: false,
      reason: "provider_failed",
    };
  return {
    kind: "unknown",
    externalId: null,
    public: false,
    reason: "unrecognized_provider_status",
  };
}
