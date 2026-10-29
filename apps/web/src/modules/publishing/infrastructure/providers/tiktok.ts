import "server-only";
import { z } from "zod";
import {
  assertSuccess,
  ProviderRequestUnknownError,
  type ProviderTransport,
  responseJson,
  responseText,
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
  const fullChunks = Math.floor(size / TIKTOK_CHUNK_BYTES);
  const tail = size % TIKTOK_CHUNK_BYTES;
  if (tail > 0 && fullChunks === 0) return [chunkRange(0, size, size)];
  const count = fullChunks;
  const chunks = [];
  let start = 0;
  for (let index = 0; index < count; index += 1) {
    const length =
      TIKTOK_CHUNK_BYTES + (tail > 0 && index === count - 1 ? tail : 0);
    if (length > TIKTOK_MAX_MERGED_TAIL_BYTES)
      throw new RangeError(
        "TikTok merged upload tail is outside the supported range.",
      );
    chunks.push(chunkRange(start, length, size));
    start += length;
  }
  return chunks;
}

const initResponse = z.object({
  error: z.object({ code: z.string() }),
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
    disclosures?: Readonly<{
      isAigc?: boolean;
      brandContentToggle?: boolean;
      brandOrganicToggle?: boolean;
    }>;
    requiredDisclosures?: readonly string[];
  },
) {
  const disclosureFields: Readonly<
    Record<string, keyof NonNullable<typeof input.disclosures>>
  > = {
    synthetic_media: "isAigc",
    brand_content: "brandContentToggle",
    brand_organic: "brandOrganicToggle",
  };
  if (
    input.requiredDisclosures?.some(
      (disclosure) =>
        input.mode !== "direct" ||
        !disclosureFields[disclosure] ||
        input.disclosures?.[disclosureFields[disclosure]!] === undefined,
    )
  )
    throw new Error("TikTok cannot represent an approved disclosure.");
  const chunks = tiktokUploadChunks(input.videoSize);
  const endpoint = input.mode === "inbox" ? "inbox/video/" : "video/";
  const response = await transport.request("tiktok", {
    url: `https://open.tiktokapis.com/v2/post/publish/${endpoint}init/`,
    method: "POST",
    token: input.token,
    headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({
      ...(input.mode === "direct"
        ? {
            post_info: {
              title: input.title,
              privacy_level: input.privacyLevel,
              ...(input.disclosures?.isAigc === undefined
                ? {}
                : { is_aigc: input.disclosures.isAigc }),
              ...(input.disclosures?.brandContentToggle === undefined
                ? {}
                : {
                    brand_content_toggle: input.disclosures.brandContentToggle,
                  }),
              ...(input.disclosures?.brandOrganicToggle === undefined
                ? {}
                : {
                    brand_organic_toggle: input.disclosures.brandOrganicToggle,
                  }),
            },
          }
        : {}),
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
  if (!result.success || result.data.error.code !== "ok")
    throw new Error(
      "TikTok initialization response omitted the publish identifier.",
    );
  const uploadUrl = result.data.data.upload_url;
  if (uploadUrl) new URL(uploadUrl); // Transport enforces allowed provider hosts at transfer time.
  return { publishId: result.data.data.publish_id, uploadUrl, chunks };
}

function publicTikTokIds(raw: string): string[] | null {
  const match = raw.match(/"publicaly_available_post_id"\s*:\s*\[([^\]]*)\]/);
  if (!match) return null;
  const source = match[1]?.trim() ?? "";
  if (!source) return [];
  const ids: string[] = [];
  let remaining = source;
  while (remaining) {
    const item = remaining.match(
      /^\s*(?:"([^"\\]{1,128})"|([0-9]{1,20}))\s*(,|$)/,
    );
    if (!item) return null;
    const id = item[1] ?? item[2];
    if (!id) return null;
    ids.push(id);
    if (ids.length > 100) return null;
    remaining = item[3] === "," ? remaining.slice(item[0].length) : "";
  }
  return ids;
}

export async function tiktokFetchPostStatus(
  transport: ProviderTransport,
  input: { token: string; publishId: string },
): Promise<ProviderEvidence & { publicIds: readonly string[] }> {
  const response = await transport.request("tiktok", {
    url: "https://open.tiktokapis.com/v2/post/publish/status/fetch/",
    method: "POST",
    token: input.token,
    headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({ publish_id: input.publishId }),
  });
  await assertSuccess(response);
  const body = await responseText(response);
  let value: unknown;
  try {
    value = JSON.parse(body) as unknown;
  } catch {
    return {
      kind: "unknown",
      externalId: null,
      public: false,
      reason: "tiktok_status_malformed",
      publicIds: [],
    };
  }
  const parsed = z
    .object({
      error: z.object({ code: z.string() }),
      data: z.object({
        publish_id: z.string().optional(),
        status: z.string(),
      }),
    })
    .safeParse(value);
  if (
    !parsed.success ||
    parsed.data.error.code !== "ok" ||
    (parsed.data.data.publish_id !== undefined &&
      parsed.data.data.publish_id !== input.publishId)
  )
    return {
      kind: "unknown",
      externalId: null,
      public: false,
      reason: "tiktok_status_unverified",
      publicIds: [],
    };
  const publicIds = publicTikTokIds(body);
  if (publicIds === null)
    return {
      kind: "unknown",
      externalId: null,
      public: false,
      reason: "tiktok_public_ids_malformed",
      publicIds: [],
    };
  const evidence = tiktokEvidence({
    status: parsed.data.data.status,
    publicPostId: publicIds[0],
    inboxHandoff: parsed.data.data.status === "SEND_TO_USER_INBOX",
  });
  return { ...evidence, publicIds };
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
  const expectedStatus = input.chunk.final ? 201 : 206;
  if (response.status !== expectedStatus) {
    if (response.status >= 200 && response.status < 300)
      throw new ProviderRequestUnknownError();
    await assertSuccess(response);
    throw new ProviderRequestUnknownError();
  }
  const acknowledged =
    response.headers.get("content-range") ?? response.headers.get("range");
  if (!input.chunk.final) {
    const parsed = acknowledged?.match(
      /^(?:bytes[= ]?)?(\d+)-(\d+)(?:\/(\d+|\*))?$/i,
    );
    if (
      !parsed ||
      Number(parsed[1]) !== 0 ||
      Number(parsed[2]) !== input.chunk.endInclusive ||
      parsed[3] !== String(input.chunk.total)
    )
      throw new ProviderRequestUnknownError();
  }
  return {
    complete: input.chunk.final,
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
