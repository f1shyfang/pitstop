import { describe, expect, it } from "vitest";
import {
  applyPilotBaselineTransition,
  type PilotBaselineTransition,
} from "./pilot-baseline-accounting";
import type { PilotTotals } from "./pilot-ports";

const verified = (used: string, held: string): PilotTotals => ({
  state: "verified",
  used,
  held,
  knownUsedLowerBound: used,
  knownHeldLowerBound: held,
});

const allocation = {
  allocationId: "20000000-0000-4000-8000-000000000001",
  lifecycleGeneration: "1",
  effectId: "20000000-0000-4000-8000-000000000002",
};

describe("verified pilot capacity baseline transitions", () => {
  it("permits nonincreasing cleanup above the fixed cap and exact replay", () => {
    const released = applyPilotBaselineTransition({
      meter: "intelligence.competitors",
      limit: "10",
      totals: verified("12", "0"),
      transition: {
        kind: "release_used",
        ...allocation,
        units: "1",
        representedUnits: "1",
      },
    });
    expect(released).toEqual({
      totals: verified("11", "0"),
      overLimit: true,
      remaining: "0",
    });

    expect(
      applyPilotBaselineTransition({
        meter: "intelligence.competitors",
        limit: "10",
        totals: verified("11", "0"),
        transition: {
          kind: "replay",
          effectId: "20000000-0000-4000-8000-000000000002",
        },
      }),
    ).toEqual({
      totals: verified("11", "0"),
      overLimit: true,
      remaining: "0",
    });
  });

  it("allows an original held allocation to become used without increasing total", () => {
    expect(
      applyPilotBaselineTransition({
        meter: "publishing.connections",
        limit: "5",
        totals: verified("9", "3"),
        transition: {
          kind: "capture_held",
          ...allocation,
          units: "3",
          representedUnits: "3",
        },
      }),
    ).toEqual({
      totals: verified("12", "0"),
      overLimit: true,
      remaining: "0",
    });
  });

  it("denies new admission, restore, and zero-net release-plus-replacement when over cap", () => {
    const blocked: PilotBaselineTransition = {
      kind: "admit",
      grantState: "active",
      mutationBindingReady: true,
      allocationId: "20000000-0000-4000-8000-000000000003",
      lifecycleGeneration: "1",
      units: "1",
    };
    expect(() =>
      applyPilotBaselineTransition({
        meter: "planning.campaigns",
        limit: "10",
        totals: verified("12", "0"),
        transition: blocked,
      }),
    ).toThrow(/over_limit_admission_denied/);
    expect(() =>
      applyPilotBaselineTransition({
        meter: "planning.campaigns",
        limit: "10",
        totals: verified("12", "0"),
        transition: { ...blocked, kind: "restore" },
      }),
    ).toThrow(/over_limit_admission_denied/);
    const afterRelease = applyPilotBaselineTransition({
      meter: "planning.campaigns",
      limit: "10",
      totals: verified("12", "0"),
      transition: {
        kind: "release_used",
        ...allocation,
        units: "1",
        representedUnits: "1",
      },
    });
    expect(() =>
      applyPilotBaselineTransition({
        meter: "planning.campaigns",
        limit: "10",
        totals: afterRelease.totals,
        transition: {
          ...blocked,
          allocationId: "20000000-0000-4000-8000-000000000004",
        },
      }),
    ).toThrow(/over_limit_admission_denied/);
  });

  it("keeps incomplete inventories unavailable and refuses guessed admission", () => {
    const totals: PilotTotals = {
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: "2",
      knownHeldLowerBound: "1",
      reason: "missing_measurement",
    };
    expect(() =>
      applyPilotBaselineTransition({
        meter: "storage.bytes",
        limit: "1073741824",
        totals,
        transition: {
          kind: "admit",
          grantState: "active",
          mutationBindingReady: true,
          allocationId: "20000000-0000-4000-8000-000000000003",
          lifecycleGeneration: "1",
          units: "1",
        },
      }),
    ).toThrow(/opening_baseline_unavailable/);
  });

  it("releases only the persisted component represented by an opening allocation", () => {
    const totals: PilotTotals = {
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: "2",
      knownHeldLowerBound: "1",
      reason: "reconciliation_required",
    };
    expect(
      applyPilotBaselineTransition({
        meter: "intelligence.competitors",
        limit: "10",
        totals,
        transition: {
          kind: "release_used",
          ...allocation,
          units: "1",
          representedUnits: "0",
        },
      }).totals,
    ).toEqual(totals);
    expect(() =>
      applyPilotBaselineTransition({
        meter: "intelligence.competitors",
        limit: "10",
        totals,
        transition: {
          kind: "release_used",
          ...allocation,
          units: "1",
          representedUnits: "3",
        },
      }),
    ).toThrow(/invalid_transition_proof/);
  });
});
