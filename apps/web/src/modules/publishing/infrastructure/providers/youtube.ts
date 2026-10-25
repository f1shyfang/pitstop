import "server-only";
import { z } from "zod";
import {
  assertSuccess,
  type ProviderTransport,
  responseJson,
} from "../transport";
import { chunkRange, type ProviderEvidence } from "./contracts";

export const YOUTUBE_CHUNK_ALIGNMENT = 256 * 1024;
export const YOUTUBE_DEFAULT_CHUNK = 8 * 1024 * 1024;

export function youtubeChunks(size: number, chunkSize = YOUTUBE_DEFAULT_CHUNK) {
  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    !Number.isSafeInteger(chunkSize) ||
    chunkSize < YOUTUBE_CHUNK_ALIGNMENT ||
    chunkSize % YOUTUBE_CHUNK_ALIGNMENT !== 0
  )
    throw new RangeError("YouTube upload size or chunk alignment is invalid.");
  const chunks = [];
  for (let start = 0; start < size; start += chunkSize)
    chunks.push(chunkRange(start, Math.min(chunkSize, size - start), size));
  return chunks;
}

export async function youtubeStartUpload(
  transport: ProviderTransport,
  input: {
    token: string;
    title: string;
    description: string;
    videoSize: number;
  },
) {
  const response = await transport.request("youtube", {
    url: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    method: "POST",
    token: input.token,
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(input.videoSize),
      "X-Upload-Content-Type": "video/mp4",
    },
    body: JSON.stringify({
      snippet: { title: input.title, description: input.description },
      status: { privacyStatus: "public" },
    }),
  });
  await assertSuccess(response);
  const location = response.headers.get("location");
  if (!location)
    throw new Error("YouTube resumable session did not return a session URL.");
  const uploadUrl = new URL(location);
  if (
    uploadUrl.protocol !== "https:" ||
    !["www.googleapis.com", "upload.youtube.com"].includes(uploadUrl.hostname)
  )
    throw new Error("YouTube returned an unexpected resumable session host.");
  return {
    uploadUrl: uploadUrl.toString(),
    chunks: youtubeChunks(input.videoSize),
  };
}

export async function youtubeUploadChunk(
  transport: ProviderTransport,
  input: {
    uploadUrl: string;
    chunk: ReturnType<typeof chunkRange>;
    bytes: Uint8Array;
  },
) {
  if (
    input.bytes.byteLength !== input.chunk.length ||
    (!input.chunk.final && input.chunk.length % YOUTUBE_CHUNK_ALIGNMENT !== 0)
  )
    throw new RangeError(
      "YouTube chunk is not aligned to the resumable upload protocol.",
    );
  const response = await transport.request("youtube", {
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
  if (response.status === 308) {
    const range = response.headers.get("range");
    return {
      complete: false,
      nextStart: range ? Number(range.match(/-(\d+)$/)?.[1] ?? -1) + 1 : 0,
      videoId: null,
    };
  }
  if (response.status !== 200 && response.status !== 201)
    await assertSuccess(response);
  const result = z
    .object({
      id: z.string().min(1),
      status: z.object({ privacyStatus: z.string() }).optional(),
    })
    .safeParse(await responseJson(response));
  if (!result.success)
    throw new Error(
      "YouTube final upload response omitted the video identifier.",
    );
  return {
    complete: true,
    nextStart: input.chunk.total,
    videoId: result.data.id,
  };
}

export async function youtubeVideoEvidence(
  transport: ProviderTransport,
  input: { token: string; videoId: string },
): Promise<ProviderEvidence> {
  const url = new URL("https://www.googleapis.com/youtube/v3/videos");
  url.searchParams.set("part", "status,processingDetails");
  url.searchParams.set("id", input.videoId);
  const response = await transport.request("youtube", {
    url: url.toString(),
    token: input.token,
  });
  await assertSuccess(response);
  const parsed = z
    .object({
      items: z.array(
        z.object({
          id: z.string(),
          status: z.object({ privacyStatus: z.string() }),
          processingDetails: z
            .object({ processingStatus: z.string() })
            .optional(),
        }),
      ),
    })
    .safeParse(await responseJson(response));
  const item = parsed.success
    ? parsed.data.items.find((entry) => entry.id === input.videoId)
    : undefined;
  if (!item)
    return {
      kind: "unknown",
      externalId: null,
      public: false,
      reason: "youtube_video_missing",
    };
  if (item.status.privacyStatus !== "public")
    return {
      kind: "failed",
      externalId: item.id,
      public: false,
      reason: "youtube_video_not_public",
    };
  if (item.processingDetails?.processingStatus !== "succeeded")
    return {
      kind: "processing",
      externalId: item.id,
      public: false,
      reason: null,
    };
  return { kind: "public", externalId: item.id, public: true, reason: null };
}
