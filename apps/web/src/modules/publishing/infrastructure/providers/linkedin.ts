import "server-only";
import { z } from "zod";
import {
  assertSuccess,
  type ProviderTransport,
  responseJson,
} from "../transport";
import type { ProviderEvidence } from "./contracts";

const initSchema = z.object({
  value: z.object({
    video: z.string().startsWith("urn:li:video:"),
    uploadToken: z.string().max(2048),
    uploadInstructions: z
      .array(
        z.object({
          firstByte: z.number().int().nonnegative(),
          lastByte: z.number().int().nonnegative(),
          uploadUrl: z.string().url(),
        }),
      )
      .min(1)
      .max(100),
  }),
});

function version(value: string): string {
  if (!/^20\d{4}$/.test(value))
    throw new Error("LinkedIn API version is not configured correctly.");
  return value;
}

function headers(apiVersion: string, token: string) {
  return {
    Authorization: `Bearer ${token}`,
    "Linkedin-Version": version(apiVersion),
    "X-Restli-Protocol-Version": "2.0.0",
    "Content-Type": "application/json",
  };
}

function validUploadedPartId(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 2048 &&
    ![...value].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 32 || code === 127;
    })
  );
}

export async function linkedinInitializeVideo(
  transport: ProviderTransport,
  input: {
    version: string;
    token: string;
    ownerUrn: string;
    fileSizeBytes: number;
  },
) {
  if (
    !/^urn:li:(person|organization):[A-Za-z0-9_-]+$/.test(input.ownerUrn) ||
    !Number.isSafeInteger(input.fileSizeBytes) ||
    input.fileSizeBytes < 1
  )
    throw new Error("LinkedIn video initialization binding is invalid.");
  const response = await transport.request("linkedin", {
    url: "https://api.linkedin.com/rest/videos?action=initializeUpload",
    method: "POST",
    headers: { ...headers(input.version, input.token) },
    body: JSON.stringify({
      initializeUploadRequest: {
        owner: input.ownerUrn,
        fileSizeBytes: input.fileSizeBytes,
        uploadCaptions: false,
        uploadThumbnail: false,
      },
    }),
  });
  await assertSuccess(response);
  const parsed = initSchema.safeParse(await responseJson(response));
  if (!parsed.success)
    throw new Error(
      "LinkedIn initialization response omitted video upload instructions.",
    );
  const instructions = parsed.data.value.uploadInstructions.map(
    (instruction) => {
      const length = instruction.lastByte - instruction.firstByte + 1;
      if (
        length < 1 ||
        length > 16 * 1024 * 1024 ||
        instruction.lastByte >= input.fileSizeBytes
      )
        throw new Error("LinkedIn returned an unsupported upload range.");
      return { ...instruction, length };
    },
  );
  let expectedFirstByte = 0;
  for (const instruction of instructions) {
    if (instruction.firstByte !== expectedFirstByte)
      throw new Error("LinkedIn returned noncontiguous upload ranges.");
    expectedFirstByte = instruction.lastByte + 1;
  }
  if (expectedFirstByte !== input.fileSizeBytes)
    throw new Error("LinkedIn upload ranges do not cover the complete video.");
  return {
    videoUrn: parsed.data.value.video,
    uploadToken: parsed.data.value.uploadToken,
    instructions,
  };
}

export async function linkedinUploadPart(
  transport: ProviderTransport,
  input: {
    instruction: {
      firstByte: number;
      lastByte: number;
      length: number;
      uploadUrl: string;
    };
    token: string;
    bytes: Uint8Array;
  },
) {
  if (input.bytes.byteLength !== input.instruction.length)
    throw new RangeError(
      "LinkedIn upload part does not match the requested range.",
    );
  const response = await transport.request("linkedin", {
    url: input.instruction.uploadUrl,
    method: "PUT",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(input.bytes.byteLength),
      "Content-Range": `bytes ${input.instruction.firstByte}-${input.instruction.lastByte}/*`,
    },
    body: new Blob([
      input.bytes.buffer.slice(
        input.bytes.byteOffset,
        input.bytes.byteOffset + input.bytes.byteLength,
      ) as ArrayBuffer,
    ]),
  });
  await assertSuccess(response);
  const etag = response.headers.get("etag")?.replace(/^"|"$/g, "");
  if (!etag || !validUploadedPartId(etag))
    throw new Error(
      "LinkedIn did not acknowledge an uploaded part with a valid ETag.",
    );
  return etag;
}

export async function linkedinFinalizeVideo(
  transport: ProviderTransport,
  input: {
    version: string;
    token: string;
    videoUrn: string;
    uploadToken: string;
    etagsInUploadOrder: readonly string[];
  },
) {
  if (
    !input.etagsInUploadOrder.length ||
    input.etagsInUploadOrder.length > 100 ||
    input.uploadToken.length > 2048 ||
    input.etagsInUploadOrder.some((etag) => !validUploadedPartId(etag))
  )
    throw new Error("LinkedIn uploaded part receipts are invalid.");
  const response = await transport.request("linkedin", {
    url: "https://api.linkedin.com/rest/videos?action=finalizeUpload",
    method: "POST",
    headers: headers(input.version, input.token),
    body: JSON.stringify({
      finalizeUploadRequest: {
        video: input.videoUrn,
        uploadToken: input.uploadToken,
        uploadedPartIds: input.etagsInUploadOrder,
      },
    }),
  });
  await assertSuccess(response);
  return { finalized: true, videoUrn: input.videoUrn };
}

export async function linkedinVideoReady(
  transport: ProviderTransport,
  input: { version: string; token: string; videoUrn: string },
) {
  const url = new URL(
    `https://api.linkedin.com/rest/videos/${encodeURIComponent(input.videoUrn)}`,
  );
  const response = await transport.request("linkedin", {
    url: url.toString(),
    headers: headers(input.version, input.token),
  });
  await assertSuccess(response);
  const parsed = z
    .object({ id: z.string(), status: z.string() })
    .safeParse(await responseJson(response));
  if (!parsed.success || parsed.data.id !== input.videoUrn)
    throw new Error(
      "LinkedIn video readiness response did not match the uploaded video.",
    );
  return parsed.data.status === "AVAILABLE";
}

export async function linkedinCreatePublicPost(
  transport: ProviderTransport,
  input: {
    version: string;
    token: string;
    authorUrn: string;
    videoUrn: string;
    caption: string;
    requiredDisclosures?: readonly string[];
  },
) {
  if (input.requiredDisclosures?.length)
    throw new Error("LinkedIn cannot represent an approved disclosure.");
  if (!/^urn:li:(person|organization):[A-Za-z0-9_-]+$/.test(input.authorUrn))
    throw new Error("LinkedIn author binding is invalid.");
  const response = await transport.request("linkedin", {
    url: "https://api.linkedin.com/rest/posts",
    method: "POST",
    headers: headers(input.version, input.token),
    body: JSON.stringify({
      author: input.authorUrn,
      commentary: input.caption,
      visibility: "PUBLIC",
      distribution: {
        feedDistribution: "MAIN_FEED",
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      content: {
        media: { title: input.caption.slice(0, 200), id: input.videoUrn },
      },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    }),
  });
  await assertSuccess(response);
  const id = response.headers.get("x-restli-id");
  if (!id || !/^urn:li:(share|ugcPost):[A-Za-z0-9_-]+$/.test(id))
    throw new Error(
      "LinkedIn post response omitted a verifiable post identifier.",
    );
  return id;
}

export async function linkedinPostEvidence(
  transport: ProviderTransport,
  input: { version: string; token: string; postUrn: string },
): Promise<ProviderEvidence> {
  const url = new URL(
    `https://api.linkedin.com/rest/posts/${encodeURIComponent(input.postUrn)}`,
  );
  const response = await transport.request("linkedin", {
    url: url.toString(),
    headers: headers(input.version, input.token),
  });
  await assertSuccess(response);
  const parsed = z
    .object({
      id: z.string(),
      lifecycleState: z.string(),
      visibility: z.string(),
    })
    .safeParse(await responseJson(response));
  if (
    !parsed.success ||
    parsed.data.id !== input.postUrn ||
    parsed.data.visibility !== "PUBLIC"
  )
    return {
      kind: "unknown",
      externalId: null,
      public: false,
      reason: "linkedin_public_evidence_missing",
    };
  return parsed.data.lifecycleState === "PUBLISHED"
    ? { kind: "public", externalId: parsed.data.id, public: true, reason: null }
    : {
        kind: "processing",
        externalId: parsed.data.id,
        public: false,
        reason: null,
      };
}
