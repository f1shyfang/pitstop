import { describe, expect, it } from "vitest";
import {
  assertPhaseOutcome,
  assertPublicationBudget,
  publicationBatchSchema,
  publicationOutcomeSchema,
} from "./pilot-publication-contract";

describe("bounded publication contracts", () => {
  it("retains 25 jobs/25 seconds and rejects caller-authored authority", () => {
    expect(publicationBatchSchema.parse({})).toEqual({
      maxJobs: 10,
      maxRuntimeMs: 20000,
    });
    for (const input of [
      { maxJobs: 26 },
      { maxRuntimeMs: 25001 },
      { workspaceId: crypto.randomUUID() },
      { published: true },
    ])
      expect(() => publicationBatchSchema.parse(input)).toThrow();
  });
  it("rejects nonfinite, elapsed and aborted live budgets", () => {
    for (const deadlineAtMs of [NaN, Infinity, -Infinity, Date.now() - 1, 1.5])
      expect(() => assertPublicationBudget({ deadlineAtMs })).toThrow();
    expect(() =>
      assertPublicationBudget({
        deadlineAtMs: Date.now() + 10000,
        signal: AbortSignal.abort(),
      }),
    ).toThrow();
  });
  it("closes phase/outcome combinations without accepting processing as public", () => {
    const publicResult = publicationOutcomeSchema.parse({
      kind: "public",
      remoteId: "video",
      evidenceHash: "a".repeat(64),
    });
    expect(() => assertPhaseOutcome("verify", publicResult)).not.toThrow();
    for (const phase of ["initialize", "upload", "probe", null] as const)
      expect(() => assertPhaseOutcome(phase, publicResult)).toThrow();
    expect(() =>
      publicationOutcomeSchema.parse({
        kind: "public",
        remoteId: "video",
        public: true,
      }),
    ).toThrow();
    expect(() =>
      assertPhaseOutcome("initialize", {
        kind: "cancelled",
        reason: "cancelled_before_claim",
      }),
    ).toThrow();
  });
});
