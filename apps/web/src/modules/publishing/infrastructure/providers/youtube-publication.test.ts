import { describe, expect, it } from "vitest";
import type { PlacementSnapshot } from "../../contracts";
import { createProviderTransport } from "../transport";
import {
  assertYouTubeSnapshot,
  performYouTubePublicationPhase,
} from "./youtube-publication";

const snapshot: PlacementSnapshot = {
  creativeVersionId: "controlled-variant",
  mediaId: "controlled-media",
  mediaSha256: "a".repeat(64),
  mediaContentType: "video/mp4",
  accountId: "controlled-account",
  disclosurePolicyRevision: 1,
  sourceRevision: 1,
  scheduledAt: "2026-11-16T01:00:00.000Z",
  timeZone: "UTC",
  chosenOffset: "+00:00",
  mode: "youtube_shorts",
  audience: "public",
  caption: "Approved title\nApproved description",
  mediaBytes: 4,
  disclosures: ["synthetic_media"],
  providerOptions: { madeForKids: false, notifySubscribers: false },
};
const base = {
  snapshot,
  token: "controlled",
  originalChannelId: "original-channel",
  nextOffset: 0,
  readRange: async () => new Uint8Array(4),
};
describe("real YouTube publication protocol (controlled HTTP only)", () => {
  it("validates title codepoints, full description UTF-8 bytes and supported options before dispatch", () => {
    expect(
      assertYouTubeSnapshot({ ...snapshot, caption: "😀".repeat(100) }),
    ).toBe("😀".repeat(100));
    for (const change of [
      { caption: "😀".repeat(101) },
      { caption: "Title\n" + "😀".repeat(1250) },
      { caption: "Title\nContains <invalid>" },
      { caption: "\nDescription" },
      { providerOptions: { madeForKids: false } },
      { disclosures: ["unsupported"] },
    ])
      expect(() => assertYouTubeSnapshot({ ...snapshot, ...change })).toThrow(
        "youtube_approved_payload_unavailable",
      );
  });
  it("sends both approved options and synthetic disclosure without retry", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const transport = createProviderTransport(async (url, input) => {
      calls.push({ url: String(url), body: JSON.parse(String(input?.body)) });
      return new Response(null, {
        status: 200,
        headers: {
          location:
            "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=controlled",
        },
      });
    });
    expect(
      await performYouTubePublicationPhase(transport, {
        ...base,
        phase: "initialize",
      }),
    ).toMatchObject({ kind: "session" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("notifySubscribers=false");
    expect(calls[0]?.body).toMatchObject({
      snippet: { title: "Approved title", description: snapshot.caption },
      status: {
        privacyStatus: "public",
        selfDeclaredMadeForKids: false,
        containsSyntheticMedia: true,
      },
    });
  });
  it("requires exact original channel, processed upload, succeeded processing and public visibility", async () => {
    for (const change of [
      {},
      { snippet: { channelId: "foreign-channel" } },
      { status: { privacyStatus: "private", uploadStatus: "processed" } },
      { processingDetails: { processingStatus: "terminated" } },
      { processingDetails: { processingStatus: "processing" } },
      { status: { privacyStatus: "public", uploadStatus: "uploaded" } },
    ]) {
      const video = {
        id: "original-video",
        snippet: { channelId: "original-channel" },
        status: { privacyStatus: "public", uploadStatus: "processed" },
        processingDetails: { processingStatus: "succeeded" },
        ...change,
      };
      const result = await performYouTubePublicationPhase(
        createProviderTransport(async () => Response.json({ items: [video] })),
        { ...base, phase: "verify", remoteId: "original-video" },
      );
      expect(result.kind).toBe(
        Object.keys(change).length ? "unknown" : "public",
      );
    }
  });
  it("uses empty exact session lookup, never a replacement create", async () => {
    const calls: Array<{
      method: string;
      body: unknown;
      range: string | null;
    }> = [];
    const result = await performYouTubePublicationPhase(
      createProviderTransport(async (_url, input) => {
        calls.push({
          method: String(input?.method),
          body: input?.body,
          range: new Headers(input?.headers).get("content-range"),
        });
        return new Response(null, { status: 308 });
      }),
      {
        ...base,
        phase: "probe",
        uploadUrl:
          "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=original",
      },
    );
    expect(result).toEqual({ kind: "progress", nextOffset: 0 });
    expect(calls).toEqual([
      { method: "PUT", body: undefined, range: "bytes */4" },
    ]);
  });
});
