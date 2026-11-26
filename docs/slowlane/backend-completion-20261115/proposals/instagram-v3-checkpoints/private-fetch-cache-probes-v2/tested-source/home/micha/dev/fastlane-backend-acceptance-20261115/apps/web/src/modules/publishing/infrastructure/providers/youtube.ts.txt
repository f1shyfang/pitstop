import "server-only";
import { z } from "zod";
import {
  assertSuccess,
  ProviderRequestUnknownError,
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
    containsSyntheticMedia?: boolean;
    hasPaidProductPlacement?: boolean;
    requiredDisclosures?: readonly string[];
    madeForKids?: boolean;
    notifySubscribers?: boolean;
  },
) {
  const disclosureFields: Readonly<Record<string, "synthetic" | "paid">> = {
    synthetic_media: "synthetic",
    paid_product_placement: "paid",
  };
  if (
    input.requiredDisclosures?.some((disclosure) => {
      const field = disclosureFields[disclosure];
      return (
        !field ||
        (field === "synthetic" && input.containsSyntheticMedia === undefined) ||
        (field === "paid" && input.hasPaidProductPlacement === undefined)
      );
    })
  )
    throw new Error("YouTube cannot represent an approved disclosure.");
  const response = await transport.request("youtube", {
    url: `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status,paidProductPlacementDetails${input.notifySubscribers === undefined ? "" : `&notifySubscribers=${input.notifySubscribers}`}`,
    method: "POST",
    token: input.token,
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(input.videoSize),
      "X-Upload-Content-Type": "video/mp4",
    },
    body: JSON.stringify({
      snippet: { title: input.title, description: input.description },
      status: {
        privacyStatus: "public",
        ...(input.madeForKids === undefined
          ? {}
          : { selfDeclaredMadeForKids: input.madeForKids }),
        ...(input.containsSyntheticMedia === undefined
          ? {}
          : { containsSyntheticMedia: input.containsSyntheticMedia }),
      },
      ...(input.hasPaidProductPlacement === undefined
        ? {}
        : {
            paidProductPlacementDetails: {
              hasPaidProductPlacement: input.hasPaidProductPlacement,
            },
          }),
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
    token: string;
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
    token: input.token,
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
    const parsed = range?.match(/^bytes=0-(\d+)$/);
    const acknowledged = parsed ? Number(parsed[1]) : -1;
    if (
      range &&
      (!parsed ||
        !Number.isSafeInteger(acknowledged) ||
        acknowledged < input.chunk.start ||
        acknowledged > input.chunk.endInclusive)
    )
      throw new ProviderRequestUnknownError();
    return {
      complete: false,
      nextStart: range ? acknowledged + 1 : 0,
      videoId: null,
    };
  }
  if (response.status !== 200 && response.status !== 201) {
    if (response.status >= 200 && response.status < 300)
      throw new ProviderRequestUnknownError();
    await assertSuccess(response);
    throw new ProviderRequestUnknownError();
  }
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

export async function youtubeProbeUpload(
  transport: ProviderTransport,
  input: { uploadUrl: string; token: string; totalBytes: number },
) {
  if (!Number.isSafeInteger(input.totalBytes) || input.totalBytes < 1)
    throw new RangeError("YouTube resume probe size is invalid.");
  const response = await transport.request("youtube", {
    url: input.uploadUrl,
    method: "PUT",
    token: input.token,
    headers: {
      "Content-Length": "0",
      "Content-Range": `bytes */${input.totalBytes}`,
    },
  });
  if (response.status === 308) {
    const range = response.headers.get("range");
    const parsed = range?.match(/^bytes=0-(\d+)$/);
    const acknowledged = parsed ? Number(parsed[1]) : -1;
    if (
      range &&
      (!parsed ||
        !Number.isSafeInteger(acknowledged) ||
        acknowledged < 0 ||
        acknowledged >= input.totalBytes)
    )
      throw new ProviderRequestUnknownError();
    return {
      complete: false,
      nextStart: range ? acknowledged + 1 : 0,
      videoId: null,
    };
  }
  if (response.status === 200 || response.status === 201) {
    const result = z
      .object({ id: z.string().min(1) })
      .safeParse(await responseJson(response));
    if (!result.success) throw new ProviderRequestUnknownError();
    return {
      complete: true,
      nextStart: input.totalBytes,
      videoId: result.data.id,
    };
  }
  throw new ProviderRequestUnknownError();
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
          status: z.object({
            privacyStatus: z.string(),
            uploadStatus: z.string(),
          }),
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
  if (
    item.status.uploadStatus === "failed" ||
    item.status.uploadStatus === "rejected"
  )
    return {
      kind: "failed",
      externalId: item.id,
      public: false,
      reason: "youtube_upload_failed",
    };
  if (
    item.status.uploadStatus !== "processed" &&
    item.status.uploadStatus !== "uploaded"
  )
    return {
      kind: "unknown",
      externalId: item.id,
      public: false,
      reason: "youtube_upload_status_unrecognized",
    };
  if (
    item.processingDetails?.processingStatus === "failed" ||
    item.processingDetails?.processingStatus === "terminated"
  )
    return {
      kind: "failed",
      externalId: item.id,
      public: false,
      reason: "youtube_processing_failed",
    };
  if (item.processingDetails?.processingStatus !== "succeeded")
    return {
      kind: "processing",
      externalId: item.id,
      public: false,
      reason: null,
    };
  if (item.status.privacyStatus !== "public")
    return {
      kind: "failed",
      externalId: item.id,
      public: false,
      reason: "youtube_video_not_public",
    };
  return { kind: "public", externalId: item.id, public: true, reason: null };
}
