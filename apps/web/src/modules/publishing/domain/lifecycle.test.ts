import { describe, expect, it } from "vitest";
import { assertPlacementCanBeApproved, snapshotDigest } from "./approval";
import { assertTransition, isPublicEvidence } from "./lifecycle";
import { canAutomationExecute, validateDailyLimit } from "./policy";

const snapshot = {
  creativeVersionId: "version-a",
  mediaId: "media-a",
  mediaSha256: "a".repeat(64),
  mediaBytes: 9_437_184,
  mediaContentType: "video/mp4",
  accountId: "account-a",
  mode: "tiktok_direct" as const,
  caption: "hello",
  audience: "public" as const,
  disclosures: ["ai"],
  disclosurePolicyRevision: 2,
  sourceRevision: 4,
  providerOptions: { commentControl: "friends", allowDuet: false },
  scheduledAt: "2026-11-01T00:00:00.000Z",
  timeZone: "Australia/Sydney",
  chosenOffset: "+11:00",
};

describe("publishing authorization and lifecycle rules", () => {
  it("requires a full placement snapshot and an explicit public audience", () => {
    expect(() => assertPlacementCanBeApproved(snapshot)).not.toThrow();
    expect(() =>
      assertPlacementCanBeApproved({ ...snapshot, audience: "unknown" }),
    ).toThrow();
    expect(() =>
      assertPlacementCanBeApproved({
        ...snapshot,
        audience: "inbox_user_choice",
        mode: "tiktok_direct",
      }),
    ).toThrow();
  });

  it("uses the full immutable snapshot as the approval binding", () => {
    expect(snapshotDigest(snapshot)).not.toBe(
      snapshotDigest({ ...snapshot, caption: "changed" }),
    );
    expect(snapshotDigest(snapshot)).not.toBe(
      snapshotDigest({ ...snapshot, scheduledAt: "2026-11-02T00:00:00.000Z" }),
    );
    expect(snapshotDigest(snapshot)).not.toBe(
      snapshotDigest({
        ...snapshot,
        providerOptions: { ...snapshot.providerOptions, allowDuet: true },
      }),
    );
    expect(snapshotDigest(snapshot)).not.toBe(
      snapshotDigest({ ...snapshot, mediaBytes: 9_437_183 }),
    );
    expect(snapshotDigest(snapshot)).not.toBe(
      snapshotDigest({ ...snapshot, chosenOffset: "+10:00" }),
    );
    expect(snapshotDigest(snapshot)).toBe(
      snapshotDigest({ ...snapshot, disclosures: ["ai", "ai"] }),
    );
  });

  it("does not let an automation toggle replace placement approval", () => {
    expect(
      canAutomationExecute({
        enabled: true,
        approvedDigest: null,
        snapshotDigest: "a",
        allowanceAvailable: true,
      }),
    ).toBe(false);
    expect(
      canAutomationExecute({
        enabled: true,
        approvedDigest: "a",
        snapshotDigest: "a",
        allowanceAvailable: true,
      }),
    ).toBe(true);
    expect(
      canAutomationExecute({
        enabled: false,
        approvedDigest: "a",
        snapshotDigest: "a",
        allowanceAvailable: true,
      }),
    ).toBe(false);
  });

  it("enforces bounded integer automation allowance and evidence-based publication", () => {
    expect(validateDailyLimit(10)).toBe(10);
    for (const invalid of [0, 11, 1.5, Number.NaN])
      expect(() => validateDailyLimit(invalid)).toThrow();
    expect(
      isPublicEvidence("published", {
        public: true,
        externalId: "urn:provider:1",
      }),
    ).toBe(true);
    expect(
      isPublicEvidence("published", {
        public: false,
        externalId: "urn:provider:1",
      }),
    ).toBe(false);
    expect(
      isPublicEvidence("processing", {
        public: true,
        externalId: "urn:provider:1",
      }),
    ).toBe(false);
  });

  it("rejects impossible lifecycle transitions", () => {
    expect(() => assertTransition("scheduled", "dispatching")).not.toThrow();
    expect(() => assertTransition("scheduled", "published")).toThrow();
    expect(() => assertTransition("published", "failed")).toThrow();
  });
});
