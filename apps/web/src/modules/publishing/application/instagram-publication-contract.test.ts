import { describe, expect, it } from "vitest";
import {
  assertInstagramPhaseOutcome,
  type InstagramPublicationPhase,
  instagramLateReceiptSchema,
  instagramPublicationOutcomeSchema,
} from "./instagram-publication-contract";

const uuid = "10000000-0000-4000-8000-000000000001",
  sha = "a".repeat(64);
const container = {
  kind: "container",
  providerReceipt: { protocol: "instagram_container_v1", containerId: "123" },
};
const media = {
  kind: "media",
  remoteId: "456",
  providerReceipt: {
    protocol: "instagram_media_v1",
    containerId: "123",
    mediaId: "456",
  },
};
const publicFact = {
  kind: "public",
  remoteId: "456",
  evidenceHash: sha,
  publicReceiptId: uuid,
  providerReceipt: { protocol: "instagram_public_v1", receiptId: uuid },
};
describe("closed Instagram V3 outcome contracts", () => {
  it.each([container, media, publicFact])(
    "requires exact locator and nonnull public proof fields for $kind",
    (value) => {
      expect(instagramPublicationOutcomeSchema.safeParse(value).success).toBe(
        true,
      );
      for (const key of Object.keys(value).filter((key) => key !== "kind")) {
        expect(
          instagramPublicationOutcomeSchema.safeParse({ ...value, [key]: null })
            .success,
        ).toBe(false);
      }
    },
  );
  it("does not bind a different remote media or public receipt", () => {
    expect(
      instagramPublicationOutcomeSchema.safeParse({ ...media, remoteId: "999" })
        .success,
    ).toBe(false);
    expect(
      instagramPublicationOutcomeSchema.safeParse({
        ...publicFact,
        publicReceiptId: "10000000-0000-4000-8000-000000000002",
      }).success,
    ).toBe(false);
  });
  it.each([
    "initialize",
    "publish",
    "verify",
    "probe",
    "preflight",
    "recover",
  ] as const)("does not let %s produce cancellation/release", (phase) => {
    expect(() =>
      assertInstagramPhaseOutcome(phase, {
        kind: "cancelled",
        reason: "cancelled_before_content",
      }),
    ).toThrow("instagram_phase_outcome_mismatch");
  });
  it("limits local recovery to known exact source outcomes and explicit conflict", () => {
    expect(() =>
      assertInstagramPhaseOutcome("recover", {
        kind: "unknown",
        reason: "evidence_unavailable",
      }),
    ).toThrow();
    const result = instagramPublicationOutcomeSchema.parse({
      kind: "unknown",
      reason: "original_locator_conflict",
      providerReceipt: {
        protocol: "instagram_locator_conflict_v1",
        containerIds: [],
        mediaIds: ["456", "789"],
      },
    });
    expect(() => assertInstagramPhaseOutcome("recover", result)).not.toThrow();
  });
  it.each(["initialize", "publish", "verify"] as const)(
    "correlates late %s evidence with its distinct original result",
    (sourceKind) => {
      const outcome =
        sourceKind === "initialize"
          ? container
          : sourceKind === "publish"
            ? media
            : publicFact;
      const row = {
        protocol: "pilot_publication_late_v3",
        operationId: uuid,
        phaseId: uuid,
        sourceKind,
        sourceRequestDigest: sha,
        outcome,
      };
      expect(instagramLateReceiptSchema.safeParse(row).success).toBe(true);
      expect(
        instagramLateReceiptSchema.safeParse({
          ...row,
          outcome: { kind: "unknown", reason: "request_uncertain" },
        }).success,
      ).toBe(false);
    },
  );
  it("refuses container acceptance as public/capture evidence", () => {
    const parsed = instagramPublicationOutcomeSchema.parse(container);
    expect(() => assertInstagramPhaseOutcome("verify", parsed)).toThrow();
    expect(parsed).not.toHaveProperty("evidenceHash");
  });
  it.each([
    "preflight",
    "initialize",
    "probe",
    "publish",
    "verify",
    "recover",
  ] satisfies InstagramPublicationPhase[])(
    "does not accept extra credential/session fields for %s",
    (_phase) => {
      expect(
        instagramPublicationOutcomeSchema.safeParse({
          ...container,
          sessionKeyId: "secret",
          userAccessToken: "secret",
        }).success,
      ).toBe(false);
    },
  );
});
