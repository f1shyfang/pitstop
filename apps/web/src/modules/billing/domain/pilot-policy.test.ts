import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  isPilotMeter,
  PILOT_METERS,
  PILOT_OWNER_CAPACITY_METERS,
  PILOT_POLICY,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
  PILOT_PRODUCER_METERS,
  producerOwnsPilotMeter,
} from "./pilot-policy";

describe("mvp-free-pilot-v1 policy identity", () => {
  it("pins every normal-domain allowance and explicit sponsorship hold", () => {
    expect(PILOT_POLICY_VERSION).toBe("mvp-free-pilot-v1");
    expect(PILOT_POLICY.enrollmentSlotsPerVerifiedActor).toBe(2);
    expect(PILOT_POLICY.meters).toEqual({
      "creative.static": { limit: "50", kind: "lifetime" },
      "creative.video": { limit: "10", kind: "lifetime" },
      "intelligence.research": { limit: "20", kind: "lifetime" },
      "intelligence.competitors": { limit: "10", kind: "capacity" },
      "planning.relay": { limit: "100", kind: "lifetime" },
      "storage.bytes": { limit: "1073741824", kind: "capacity" },
      "publishing.connections": { limit: "5", kind: "capacity" },
      "publishing.posts": { limit: "50", kind: "lifetime" },
      "planning.campaigns": { limit: "10", kind: "capacity" },
      "advertising.campaigns": { limit: "10", kind: "capacity" },
      "provisioning.accounts": { limit: "1", kind: "lifetime" },
    });
    expect(PILOT_POLICY.provisioning.state).toBe("sponsorship_not_configured");
    expect(PILOT_POLICY_HASH).toBe(
      "be51fa7bf9cd6de32c1cb13a34bcaba2efc075a99597c8d04b0fbc6b65c2945a",
    );
    expect(PILOT_POLICY.research.competitorAds.pagesPerCompetitor).toBe(1);
    expect(PILOT_POLICY.research.sourceSearch).toMatchObject({
      provider: "Tavily",
      paging: false,
      crawling: false,
    });
    expect(PILOT_POLICY.research.analysis.evidenceScope).toBe(
      "current_workspace",
    );
    expect(PILOT_POLICY.research.uncertainSubmission).toBe(
      "lookup_or_idempotent_reconcile_no_blind_retry",
    );
  });

  it("hashes canonical policy bytes regardless of source object key order", () => {
    const reversed = {
      z: [1, { y: true, x: "value" }],
      a: { d: "last", b: "first" },
    };
    const reordered = {
      a: { b: "first", d: "last" },
      z: [1, { x: "value", y: true }],
    };
    expect(canonicalJson(reversed)).toBe(canonicalJson(reordered));
    expect(
      createHash("sha256")
        .update(canonicalJson(PILOT_POLICY), "utf8")
        .digest("hex"),
    ).toBe(PILOT_POLICY_HASH);
    expect(Object.isFrozen(PILOT_POLICY)).toBe(true);
    expect(Object.isFrozen(PILOT_POLICY.meters)).toBe(true);
  });

  it("keeps meter and producer lookup closed, including competitor capacity", () => {
    expect(PILOT_METERS).toContain("intelligence.competitors");
    expect(PILOT_PRODUCER_METERS.intelligence).toEqual([
      "intelligence.research",
      "intelligence.competitors",
    ]);
    expect(PILOT_OWNER_CAPACITY_METERS).toEqual([
      "planning.campaigns",
      "advertising.campaigns",
      "intelligence.competitors",
    ]);
    expect(
      producerOwnsPilotMeter("intelligence", "intelligence.competitors"),
    ).toBe(true);
    expect(producerOwnsPilotMeter("creative", "intelligence.competitors")).toBe(
      false,
    );
    expect(isPilotMeter("intelligence.competitors")).toBe(true);
    expect(isPilotMeter("intelligence.unknown")).toBe(false);
    expect(isPilotMeter(null)).toBe(false);
  });
});
