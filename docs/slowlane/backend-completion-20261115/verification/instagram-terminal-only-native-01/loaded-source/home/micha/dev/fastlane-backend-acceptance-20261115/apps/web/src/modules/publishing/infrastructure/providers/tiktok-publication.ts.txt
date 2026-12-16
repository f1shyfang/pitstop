import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import {
  assertTikTokCreatorConsent,
  type TikTokCreatorInfo,
  type TikTokDirectConsent,
  type TikTokStatusReceipt,
  tiktokCreatorInfoSchema,
  tiktokStatusReceiptSchema,
} from "../../application/tiktok-publication-contract";
import {
  assertSuccess,
  type ProviderTransport,
  responseJson,
  responseText,
} from "../transport";

const ROOT = "https://open.tiktokapis.com/v2/post/publish/";
const errorSchema = z.object({ code: z.string() });
export async function queryTikTokCreator(
  transport: ProviderTransport,
  token: string,
): Promise<TikTokCreatorInfo> {
  const response = await transport.request("tiktok", {
    url: `${ROOT}creator_info/query/`,
    method: "POST",
    token,
    headers: { "Content-Type": "application/json; charset=UTF-8" },
  });
  await assertSuccess(response);
  const raw = z
    .object({
      error: errorSchema,
      data: z.object({
        creator_username: z.string(),
        creator_nickname: z.string(),
        privacy_level_options: z.array(z.string()),
        comment_disabled: z.boolean(),
        duet_disabled: z.boolean(),
        stitch_disabled: z.boolean(),
        max_video_post_duration_sec: z.number(),
      }),
    })
    .parse(await responseJson(response));
  if (raw.error.code !== "ok")
    throw new Error("tiktok_creator_query_unavailable");
  return tiktokCreatorInfoSchema.parse({
    username: raw.data.creator_username,
    nickname: raw.data.creator_nickname,
    privacyLevelOptions: raw.data.privacy_level_options,
    commentDisabled: raw.data.comment_disabled,
    duetDisabled: raw.data.duet_disabled,
    stitchDisabled: raw.data.stitch_disabled,
    maxVideoPostDurationSec: raw.data.max_video_post_duration_sec,
  });
}
/** Node24's JSON parse source context preserves integer lexemes before IEEE754
 * conversion. The repository pins Node24. Never recover a rounded TikTok ID. */
function parseStatusJson(raw: string): unknown {
  return JSON.parse(
    raw,
    (_key: string, value: unknown, context?: { source?: string }) => {
      if (typeof value === "number" && !Number.isSafeInteger(value)) {
        if (!context?.source || !/^[0-9]{1,20}$/u.test(context.source))
          throw new Error("tiktok_status_number_unavailable");
        return context.source;
      }
      return value;
    },
  );
}
export async function readTikTokDirectStatus(
  transport: ProviderTransport,
  input: { token: string; publishId: string },
): Promise<TikTokStatusReceipt> {
  const response = await transport.request("tiktok", {
    url: `${ROOT}status/fetch/`,
    method: "POST",
    token: input.token,
    headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({ publish_id: input.publishId }),
  });
  await assertSuccess(response);
  const parsed = z
    .object({
      error: errorSchema,
      data: z.object({
        publish_id: z.string().optional(),
        status: z.enum([
          "PROCESSING_UPLOAD",
          "PROCESSING_DOWNLOAD",
          "PUBLISH_COMPLETE",
          "FAILED",
        ]),
        uploaded_bytes: z.number().int().nonnegative().optional(),
        downloaded_bytes: z.number().int().nonnegative().optional(),
        publicaly_available_post_id: z
          .array(
            z.union([
              z.string().regex(/^[0-9]{1,20}$/u),
              z.number().int().nonnegative().safe(),
            ]),
          )
          .max(100)
          .optional(),
        fail_reason: z.string().min(1).max(128).optional(),
      }),
    })
    .parse(parseStatusJson(await responseText(response)));
  if (
    parsed.error.code !== "ok" ||
    (parsed.data.publish_id !== undefined &&
      parsed.data.publish_id !== input.publishId)
  )
    throw new Error("tiktok_original_status_unavailable");
  return tiktokStatusReceiptSchema.parse({
    protocol: "tiktok_direct_status_v1",
    publishId: input.publishId,
    status: parsed.data.status,
    uploadedBytes: parsed.data.uploaded_bytes ?? null,
    downloadedBytes: parsed.data.downloaded_bytes ?? null,
    publicIds: (parsed.data.publicaly_available_post_id ?? []).map(String),
    failureReason: parsed.data.fail_reason ?? null,
  });
}
export function assertTikTokDirectPayload(input: {
  caption: string;
  disclosures: readonly string[];
  creator: TikTokCreatorInfo;
  consent: TikTokDirectConsent;
  durationMs: number;
}) {
  assertTikTokCreatorConsent(input.creator, input.consent, input.durationMs);
  if (
    input.caption.length > 2200 ||
    input.disclosures.some(
      (value) =>
        !["synthetic_media", "brand_content", "brand_organic"].includes(value),
    ) ||
    input.disclosures.includes("brand_content") !==
      input.consent.brandContent ||
    input.disclosures.includes("brand_organic") !== input.consent.brandOrganic
  )
    throw new Error("tiktok_approved_payload_unavailable");
}
export type TikTokDirectPhaseResult =
  | { kind: "creator"; creator: TikTokCreatorInfo; eligible: boolean }
  | { kind: "session"; publishId: string }
  | { kind: "processing"; receipt: TikTokStatusReceipt }
  | {
      kind: "public";
      remoteId: string;
      evidenceHash: string;
      receipt: TikTokStatusReceipt;
    }
  | {
      kind: "unknown";
      reason:
        | "provider_failed"
        | "evidence_unavailable"
        | "public_cardinality_unavailable";
      receipt?: TikTokStatusReceipt;
    };
export async function performTikTokDirectPhase(
  transport: ProviderTransport,
  input: {
    phase: "creator_check" | "initialize" | "probe" | "verify";
    token: string;
    caption: string;
    disclosures: readonly string[];
    creator: TikTokCreatorInfo;
    consent: TikTokDirectConsent;
    durationMs: number;
    mediaBytes: number;
    publishId?: string;
    sourceUrl?: string;
    sourcePrefix?: string;
  },
): Promise<TikTokDirectPhaseResult> {
  if (
    !Number.isSafeInteger(input.mediaBytes) ||
    input.mediaBytes < 1 ||
    input.mediaBytes > 52_428_800
  )
    throw new Error("tiktok_media_size_unavailable");
  if (input.phase === "creator_check") {
    const creator = await queryTikTokCreator(transport, input.token);
    let eligible = true;
    try {
      assertTikTokDirectPayload({ ...input, creator });
    } catch {
      eligible = false;
    }
    return { kind: "creator", creator, eligible };
  }
  if (input.phase === "initialize") {
    assertTikTokDirectPayload(input);
    if (!input.sourceUrl || !input.sourcePrefix)
      throw new Error("tiktok_verified_source_unavailable");
    const source = new URL(input.sourceUrl),
      prefix = new URL(input.sourcePrefix);
    if (
      source.protocol !== "https:" ||
      source.origin !== prefix.origin ||
      source.pathname !== prefix.pathname ||
      source.username ||
      source.password ||
      source.hash ||
      !source.searchParams.get("t")
    )
      throw new Error("tiktok_verified_source_unavailable");
    const response = await transport.request("tiktok", {
      url: `${ROOT}video/init/`,
      method: "POST",
      token: input.token,
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({
        post_info: {
          title: input.caption,
          privacy_level: input.consent.privacyLevel,
          disable_comment: !input.consent.allowComment,
          disable_duet: !input.consent.allowDuet,
          disable_stitch: !input.consent.allowStitch,
          brand_content_toggle: input.consent.brandContent,
          brand_organic_toggle: input.consent.brandOrganic,
          is_aigc: input.disclosures.includes("synthetic_media"),
        },
        source_info: { source: "PULL_FROM_URL", video_url: source.toString() },
      }),
    });
    await assertSuccess(response);
    const parsed = z
      .object({
        error: errorSchema,
        data: z.object({ publish_id: z.string().min(1).max(64) }),
      })
      .parse(await responseJson(response));
    if (parsed.error.code !== "ok")
      throw new Error("tiktok_initialize_unavailable");
    return { kind: "session", publishId: parsed.data.publish_id };
  }
  if (!input.publishId)
    throw new Error("tiktok_original_publish_id_unavailable");
  const receipt = await readTikTokDirectStatus(transport, {
      token: input.token,
      publishId: input.publishId,
    }),
    first = receipt.publicIds[0];
  if (receipt.status === "PUBLISH_COMPLETE" && receipt.publicIds.length > 1)
    return {
      kind: "unknown",
      reason: "public_cardinality_unavailable",
      receipt,
    };
  if (receipt.status === "PUBLISH_COMPLETE" && first)
    return {
      kind: "public",
      remoteId: first,
      evidenceHash: createHash("sha256")
        .update(canonicalJson(receipt))
        .digest("hex"),
      receipt,
    };
  if (receipt.status === "PROCESSING_DOWNLOAD")
    return { kind: "processing", receipt };
  return {
    kind: "unknown",
    reason:
      receipt.status === "FAILED" ? "provider_failed" : "evidence_unavailable",
  };
}
