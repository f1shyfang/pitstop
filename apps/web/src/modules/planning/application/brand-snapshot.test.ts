import { describe, expect, it } from "vitest";
import type { BrandConsumerSnapshotV2 } from "@/modules/brand/domain/consumer-snapshot";
import { PlanningError } from "../domain/contracts";
import { parseCurrentBrandKitReference } from "./brand-snapshot";
import { capturedPromotionHasExpired } from "./relay-worker";

describe("Planning current Brand kit reference", () => {
  it("accepts a current kit reference with a nonnegative expected revision", () => {
    expect(
      parseCurrentBrandKitReference({
        kind: "current",
        expectedKnowledgeRevision: 12,
      }),
    ).toEqual({ kind: "current", expectedKnowledgeRevision: 12 });
    expect(
      parseCurrentBrandKitReference({
        kind: "current",
        expectedKnowledgeRevision: 0,
      }),
    ).toEqual({ kind: "current", expectedKnowledgeRevision: 0 });
  });

  it.each([
    null,
    { kind: "revision", expectedKnowledgeRevision: 12 },
    { kind: "current", expectedKnowledgeRevision: 1.5 },
    {
      kind: "current",
      expectedKnowledgeRevision: 12,
      snapshot: { clientSupplied: true },
    },
  ])("rejects unsupported or client-supplied data: %j", (value) => {
    expect(() => parseCurrentBrandKitReference(value)).toThrow(PlanningError);
  });
});

describe("captured promotion dispatch fence", () => {
  const snapshot = {
    promotion: { text: "Sale through today", lastDay: "2026-10-26" },
  } as BrandConsumerSnapshotV2;

  it("honors the inclusive last day in the captured UTC timezone", () => {
    expect(
      capturedPromotionHasExpired(snapshot, new Date("2026-10-26T23:59:59Z")),
    ).toBe(false);
    expect(
      capturedPromotionHasExpired(snapshot, new Date("2026-10-27T00:00:00Z")),
    ).toBe(true);
  });
});
