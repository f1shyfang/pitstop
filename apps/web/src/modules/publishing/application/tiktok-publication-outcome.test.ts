import { describe, expect, it } from "vitest";
import {
  assertTikTokPhaseOutcome,
  tiktokPublicationOutcomeSchema,
} from "./tiktok-publication-outcome";

const status = {
  protocol: "tiktok_direct_status_v1",
  publishId: "original",
  status: "PUBLISH_COMPLETE",
  uploadedBytes: null,
  downloadedBytes: null,
  publicIds: ["9007199254740993"],
  failureReason: null,
};
describe("closed TikTok PULL outcome/effect matrix", () => {
  it("requires actual public IDs and the complete original receipt", () => {
    const result = {
      kind: "public",
      remoteId: status.publicIds[0],
      evidenceHash: "a".repeat(64),
      providerReceipt: status,
    };
    expect(tiktokPublicationOutcomeSchema.parse(result)).toEqual(result);
    for (const change of [
      { remoteId: "foreign" },
      { providerReceipt: { ...status, publicIds: [] } },
      { providerReceipt: { ...status, status: "PROCESSING_DOWNLOAD" } },
      { providerReceipt: null },
      { evidenceHash: null },
    ])
      expect(
        tiktokPublicationOutcomeSchema.safeParse({ ...result, ...change })
          .success,
      ).toBe(false);
  });
  it("retains every actual anomalous public ID without settling it as one post", () => {
    const providerReceipt = {
      ...status,
      publicIds: ["9007199254740993", "9007199254740995"],
    };
    expect(
      tiktokPublicationOutcomeSchema.parse({
        kind: "unknown",
        reason: "public_cardinality_unavailable",
        providerReceipt,
      }),
    ).toMatchObject({ providerReceipt });
    expect(
      tiktokPublicationOutcomeSchema.safeParse({
        kind: "public",
        remoteId: providerReceipt.publicIds[0],
        evidenceHash: "a".repeat(64),
        providerReceipt,
      }).success,
    ).toBe(false);
    expect(
      tiktokPublicationOutcomeSchema.safeParse({
        kind: "unknown",
        reason: "public_cardinality_unavailable",
      }).success,
    ).toBe(false);
  });
  it("does not treat pull initialization or download processing as public", () => {
    const session = tiktokPublicationOutcomeSchema.parse({
      kind: "session",
      sealedSession: new Uint8Array(31),
      sessionKeyId: "retained",
      providerReceipt: {
        protocol: "tiktok_direct_session_v1",
        publishId: "original",
        sourceTokenDigest: "b".repeat(64),
        sourceExpiresAtMs: Date.now() + 900000,
      },
    });
    expect(() => assertTikTokPhaseOutcome("initialize", session)).not.toThrow();
    expect(() => assertTikTokPhaseOutcome("verify", session)).toThrow();
    const processing = tiktokPublicationOutcomeSchema.parse({
      kind: "processing",
      providerReceipt: {
        ...status,
        status: "PROCESSING_DOWNLOAD",
        publicIds: [],
      },
    });
    expect(() => assertTikTokPhaseOutcome("verify", processing)).not.toThrow();
    expect(
      tiktokPublicationOutcomeSchema.safeParse({
        kind: "processing",
        providerReceipt: {
          ...status,
          status: "PROCESSING_UPLOAD",
          publicIds: [],
        },
      }).success,
    ).toBe(false);
    expect(
      tiktokPublicationOutcomeSchema.safeParse({
        kind: "session",
        sealedSession: new Uint8Array(31),
        sessionKeyId: "retained",
      }).success,
    ).toBe(false);
  });
  it("keeps definite nonsubmission separate from uncertain effects and local recovery", () => {
    const unknown = tiktokPublicationOutcomeSchema.parse({
        kind: "unknown",
        reason: "request_uncertain",
      }),
      unsent = tiktokPublicationOutcomeSchema.parse({
        kind: "nonsubmitted",
        reason: "deadline_before_dispatch",
      });
    expect(() => assertTikTokPhaseOutcome("initialize", unknown)).not.toThrow();
    expect(() => assertTikTokPhaseOutcome("initialize", unsent)).not.toThrow();
    expect(() => assertTikTokPhaseOutcome("recover", unknown)).toThrow();
    expect(
      tiktokPublicationOutcomeSchema.safeParse({
        kind: "unknown",
        reason: "deadline_before_dispatch",
      }).success,
    ).toBe(false);
  });
  it("recovers only exact known multi-ID attention rather than arbitrary unknown outcomes", () => {
    const outcome = tiktokPublicationOutcomeSchema.parse({
      kind: "unknown",
      reason: "public_cardinality_unavailable",
      providerReceipt: {
        ...status,
        publicIds: ["9007199254740993", "9007199254740995"],
      },
    });
    expect(() => assertTikTokPhaseOutcome("recover", outcome)).not.toThrow();
    for (const reason of [
      "request_uncertain",
      "evidence_unavailable",
      "provider_failed",
      "authority_unavailable",
      "configuration_unavailable",
    ] as const)
      expect(() =>
        assertTikTokPhaseOutcome("recover", { kind: "unknown", reason }),
      ).toThrow("tiktok_phase_outcome_mismatch");
  });
});
