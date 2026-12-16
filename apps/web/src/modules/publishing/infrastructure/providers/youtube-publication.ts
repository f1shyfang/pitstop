import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { PublicationPhase } from "../../application/pilot-publication-contract";
import type { PlacementSnapshot } from "../../contracts";
import {
  assertSuccess,
  ProviderRequestUnknownError,
  type ProviderTransport,
  responseJson,
} from "../transport";
import { chunkRange } from "./contracts";
import {
  YOUTUBE_DEFAULT_CHUNK,
  youtubeProbeUpload,
  youtubeStartUpload,
  youtubeUploadChunk,
} from "./youtube";

export type YouTubePhaseResult =
  | Readonly<{ kind: "session"; uploadUrl: string }>
  | Readonly<{ kind: "progress"; nextOffset: number }>
  | Readonly<{ kind: "video"; remoteId: string }>
  | Readonly<{ kind: "public"; remoteId: string; evidenceHash: string }>
  | Readonly<{
      kind: "unknown";
      reason: "evidence_unavailable" | "provider_failed";
    }>;
/** Approved payload semantics: caption first line is title, full caption is
 * description. Reject unrepresentable titles; never silently truncate review. */
export function assertYouTubeSnapshot(snapshot: PlacementSnapshot) {
  const title = snapshot.caption.split("\n")[0] ?? "";
  if (
    snapshot.mode !== "youtube_shorts" ||
    snapshot.audience !== "public" ||
    !title.trim() ||
    [...title].length > 100 ||
    /[<>]/u.test(snapshot.caption) ||
    Buffer.byteLength(snapshot.caption, "utf8") > 5000 ||
    typeof snapshot.providerOptions.madeForKids !== "boolean" ||
    typeof snapshot.providerOptions.notifySubscribers !== "boolean" ||
    snapshot.disclosures.some(
      (value) => !["synthetic_media", "paid_product_placement"].includes(value),
    )
  )
    throw new Error("youtube_approved_payload_unavailable");
  return title;
}
export async function performYouTubePublicationPhase(
  transport: ProviderTransport,
  input: Readonly<{
    phase: Exclude<PublicationPhase, "recover">;
    snapshot: PlacementSnapshot;
    token: string;
    originalChannelId: string;
    uploadUrl?: string;
    nextOffset: number;
    remoteId?: string;
    readRange: (start: number, endExclusive: number) => Promise<Uint8Array>;
  }>,
): Promise<YouTubePhaseResult> {
  const title = assertYouTubeSnapshot(input.snapshot);
  if (input.phase === "initialize") {
    const result = await youtubeStartUpload(transport, {
      token: input.token,
      title,
      description: input.snapshot.caption,
      videoSize: input.snapshot.mediaBytes,
      containsSyntheticMedia:
        input.snapshot.disclosures.includes("synthetic_media"),
      hasPaidProductPlacement: input.snapshot.disclosures.includes(
        "paid_product_placement",
      ),
      requiredDisclosures: input.snapshot.disclosures,
      madeForKids: input.snapshot.providerOptions.madeForKids as boolean,
      notifySubscribers: input.snapshot.providerOptions
        .notifySubscribers as boolean,
    });
    return { kind: "session", uploadUrl: result.uploadUrl };
  }
  if (input.phase === "upload" || input.phase === "probe") {
    if (!input.uploadUrl) throw new Error("original_session_required");
    const result =
      input.phase === "probe"
        ? await youtubeProbeUpload(transport, {
            token: input.token,
            uploadUrl: input.uploadUrl,
            totalBytes: input.snapshot.mediaBytes,
          })
        : await (async () => {
            const range = chunkRange(
              input.nextOffset,
              Math.min(
                YOUTUBE_DEFAULT_CHUNK,
                input.snapshot.mediaBytes - input.nextOffset,
              ),
              input.snapshot.mediaBytes,
            );
            return youtubeUploadChunk(transport, {
              token: input.token,
              uploadUrl: input.uploadUrl!,
              chunk: range,
              bytes: await input.readRange(range.start, range.endInclusive + 1),
            });
          })();
    if (result.complete) {
      if (!result.videoId) throw new ProviderRequestUnknownError();
      return { kind: "video", remoteId: result.videoId };
    }
    if (
      result.nextStart < input.nextOffset ||
      result.nextStart >= input.snapshot.mediaBytes
    )
      throw new ProviderRequestUnknownError();
    return { kind: "progress", nextOffset: result.nextStart };
  }
  if (!input.remoteId) throw new Error("original_video_required");
  const url = new URL("https://www.googleapis.com/youtube/v3/videos");
  url.searchParams.set("part", "snippet,status,processingDetails");
  url.searchParams.set("id", input.remoteId);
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
          snippet: z.object({ channelId: z.string() }),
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
  const rows = parsed.success ? parsed.data.items : [],
    video = rows.length === 1 ? rows[0] : null;
  if (
    !video ||
    video.id !== input.remoteId ||
    video.snippet.channelId !== input.originalChannelId
  )
    return { kind: "unknown", reason: "evidence_unavailable" };
  if (
    video.status.privacyStatus !== "public" ||
    video.status.uploadStatus !== "processed" ||
    video.processingDetails?.processingStatus !== "succeeded"
  )
    return {
      kind: "unknown",
      reason:
        ["failed", "rejected"].includes(video.status.uploadStatus) ||
        video.processingDetails?.processingStatus === "failed"
          ? "provider_failed"
          : "evidence_unavailable",
    };
  // Content-free fingerprint of this exact authenticated observation, not a
  // fabricated Google receipt or a claim about Shorts-feed classification.
  return {
    kind: "public",
    remoteId: video.id,
    evidenceHash: createHash("sha256")
      .update(JSON.stringify(video))
      .digest("hex"),
  };
}
