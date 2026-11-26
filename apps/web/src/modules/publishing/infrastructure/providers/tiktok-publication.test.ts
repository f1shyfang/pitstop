import { describe, expect, it } from "vitest";
import type {
  TikTokCreatorInfo,
  TikTokDirectConsent,
} from "../../application/tiktok-publication-contract";
import { createProviderTransport } from "../transport";
import {
  performTikTokDirectPhase,
  queryTikTokCreator,
  readTikTokDirectStatus,
} from "./tiktok-publication";

const creator: TikTokCreatorInfo = {
  username: "original_creator",
  nickname: "Original creator",
  privacyLevelOptions: ["PUBLIC_TO_EVERYONE"],
  commentDisabled: false,
  duetDisabled: true,
  stitchDisabled: false,
  maxVideoPostDurationSec: 60,
};
const consent: TikTokDirectConsent = {
  creatorReceiptId: "6b90f546-8cbe-4849-8b8b-657897ae7e97",
  creatorReceiptDigest: "a".repeat(64),
  privacyLevel: "PUBLIC_TO_EVERYONE",
  allowComment: true,
  allowDuet: false,
  allowStitch: false,
  commercialContent: true,
  brandOrganic: false,
  brandContent: true,
  musicUsageConfirmed: true,
  brandedContentTermsConfirmed: true,
};
const sourcePrefix =
    "https://controlled-owned.example/api/creative/provider-media",
  sourceUrl = sourcePrefix + "?t=controlled-opaque-grant";
const base = {
  token: "controlled-original",
  caption: "Approved caption",
  disclosures: ["synthetic_media", "brand_content"],
  creator,
  consent,
  durationMs: 12_000,
  mediaBytes: 31,
  sourceUrl,
  sourcePrefix,
};
const creatorBody = {
  error: { code: "ok" },
  data: {
    creator_username: creator.username,
    creator_nickname: creator.nickname,
    privacy_level_options: creator.privacyLevelOptions,
    comment_disabled: creator.commentDisabled,
    duet_disabled: creator.duetDisabled,
    stitch_disabled: creator.stitchDisabled,
    max_video_post_duration_sec: creator.maxVideoPostDurationSec,
  },
};
describe("TikTok direct server-media PULL protocol (controlled transport)", () => {
  it("queries actual latest creator facts with original token and no content request", async () => {
    const calls: Array<{ url: string; input: RequestInit | undefined }> = [];
    const transport = createProviderTransport(async (url, input) => {
      calls.push({ url: String(url), input });
      return Response.json(creatorBody);
    });
    expect(await queryTikTokCreator(transport, base.token)).toEqual(creator);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://open.tiktokapis.com/v2/post/publish/creator_info/query/",
    );
    expect(new Headers(calls[0]?.input?.headers).get("authorization")).toBe(
      "Bearer controlled-original",
    );
    const changed = await performTikTokDirectPhase(
      createProviderTransport(async () =>
        Response.json({
          ...creatorBody,
          data: { ...creatorBody.data, privacy_level_options: ["SELF_ONLY"] },
        }),
      ),
      { ...base, phase: "creator_check" },
    );
    expect(changed).toMatchObject({ kind: "creator", eligible: false });
  });
  it("uses exact approved URL pull, privacy, interactions, labels and commercial choices", async () => {
    const calls: Array<{ url: string; body: unknown; method: string }> = [];
    const result = await performTikTokDirectPhase(
      createProviderTransport(async (url, input) => {
        calls.push({
          url: String(url),
          body: JSON.parse(String(input?.body)),
          method: String(input?.method),
        });
        return Response.json({
          error: { code: "ok" },
          data: { publish_id: "exact-original" },
        });
      }),
      { ...base, phase: "initialize" },
    );
    expect(result).toEqual({ kind: "session", publishId: "exact-original" });
    expect(calls).toEqual([
      {
        url: "https://open.tiktokapis.com/v2/post/publish/video/init/",
        method: "POST",
        body: {
          post_info: {
            title: "Approved caption",
            privacy_level: "PUBLIC_TO_EVERYONE",
            disable_comment: false,
            disable_duet: true,
            disable_stitch: true,
            brand_content_toggle: true,
            brand_organic_toggle: false,
            is_aigc: true,
          },
          source_info: { source: "PULL_FROM_URL", video_url: sourceUrl },
        },
      },
    ]);
  });
  it("rejects changed consent, unsupported disclosure and arbitrary source URL before HTTP", async () => {
    let calls = 0;
    const transport = createProviderTransport(async () => {
      calls++;
      throw new Error("unexpected");
    });
    for (const change of [
      { consent: { ...consent, allowDuet: true } },
      { disclosures: ["synthetic_media"] },
      { caption: "x".repeat(2201) },
      { durationMs: 60_001 },
      { sourceUrl: "https://foreign.example/secret?t=x" },
      { sourceUrl: sourcePrefix + "?no-grant=x" },
      { sourceUrl: sourceUrl + "#fragment" },
    ])
      await expect(
        performTikTokDirectPhase(transport, {
          ...base,
          ...change,
          phase: "initialize",
        }),
      ).rejects.toThrow();
    expect(calls).toBe(0);
  });
  it("records known exact download processing without public or upload claims", async () => {
    const calls: Array<{ method: string; body: unknown }> = [];
    const result = await performTikTokDirectPhase(
      createProviderTransport(async (_url, input) => {
        calls.push({
          method: String(input?.method),
          body: JSON.parse(String(input?.body)),
        });
        return Response.json({
          error: { code: "ok" },
          data: { status: "PROCESSING_DOWNLOAD", downloaded_bytes: 12 },
        });
      }),
      { ...base, phase: "verify", publishId: "exact-original" },
    );
    expect(result).toMatchObject({
      kind: "processing",
      receipt: {
        publishId: "exact-original",
        uploadedBytes: null,
        downloadedBytes: 12,
        publicIds: [],
      },
    });
    expect(calls).toEqual([
      { method: "POST", body: { publish_id: "exact-original" } },
    ]);
  });
  it("preserves all64bit public IDs from literal JSON without rounding", async () => {
    const result = await performTikTokDirectPhase(
      createProviderTransport(
        async () =>
          new Response(
            '{"error":{"code":"ok"},"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[9007199254740993,9007199254740995]}}',
          ),
      ),
      { ...base, phase: "verify", publishId: "exact-original" },
    );
    expect(result).toMatchObject({
      kind: "unknown",
      reason: "public_cardinality_unavailable",
      receipt: {
        publicIds: ["9007199254740993", "9007199254740995"],
        publishId: "exact-original",
      },
    });
  });
  it("keeps nonpublic/mismatched/failed observations distinct from public delivery", async () => {
    for (const data of [
      { status: "PUBLISH_COMPLETE" },
      { status: "FAILED", fail_reason: "moderation_failed" },
      { status: "PROCESSING_UPLOAD", uploaded_bytes: 12 },
    ])
      expect(
        await performTikTokDirectPhase(
          createProviderTransport(async () =>
            Response.json({ error: { code: "ok" }, data }),
          ),
          { ...base, phase: "verify", publishId: "exact-original" },
        ),
      ).toMatchObject({ kind: "unknown" });
    await expect(
      readTikTokDirectStatus(
        createProviderTransport(async () =>
          Response.json({
            error: { code: "ok" },
            data: {
              status: "PUBLISH_COMPLETE",
              publish_id: "foreign",
              publicaly_available_post_id: ["123"],
            },
          }),
        ),
        { token: base.token, publishId: "exact-original" },
      ),
    ).rejects.toThrow("tiktok_original_status_unavailable");
  });
});
