import { describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  applyVerifiedPilotSettlementLine,
  reservePilotActionInTransaction,
} from "../infrastructure/pilot-repository";
import type {
  PilotSettlementLine,
  PilotSettlementRevision,
} from "./pilot-accounting";
import {
  admitPilotHold,
  aggregatePilotResearchChildren,
  applyPilotSettlementRevision,
  applyPilotSettlementToUsage,
  applyPilotUsageDelta,
  derivePilotReservationState,
  formatPilotUnits,
  PilotAccountingError,
  parsePilotUnits,
  releasePilotCapacityUsage,
  validateCanonicalPilotIntent,
  validatePilotProducerReservationLines,
  validatePilotReservationLines,
} from "./pilot-accounting";
import {
  PILOT_METERS,
  PILOT_POLICY,
  PILOT_POLICY_HASH,
  PILOT_PRODUCER_METERS,
  type PilotMeter,
  type PilotProducer,
} from "./pilot-policy";

vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: async (
    _tx: unknown,
    actor: unknown,
    workspaceId: string,
  ) => ({ actor, workspaceId, role: "owner" }),
}));

const digest = "a".repeat(64);
function line(partial: Partial<PilotSettlementLine> = {}): PilotSettlementLine {
  return {
    meter: "storage.bytes",
    originallyHeld: "100",
    approvedGrowth: "0",
    committed: "0",
    released: "0",
    stillHeld: "100",
    resourceId: "upload-1",
    evidenceId: "evidence-1",
    ...partial,
  };
}
function revision(
  producerVersion: number,
  evidenceRevision: string,
  result: PilotSettlementLine,
  resultHash = digest,
): PilotSettlementRevision {
  return { producerVersion, evidenceRevision, resultHash, line: result };
}
function expectCode(run: () => unknown, code: string) {
  try {
    run();
    throw new Error("expected PilotAccountingError");
  } catch (error) {
    expect(error).toBeInstanceOf(PilotAccountingError);
    expect((error as PilotAccountingError).code).toBe(code);
  }
}

describe("pilot unit and intent boundaries", () => {
  it("accepts exact caps and rejects cap plus one, malformed, null, and huge quantities", () => {
    expect(parsePilotUnits("50")).toBe(BigInt("50"));
    expect(
      parsePilotUnits("1073741824", { maximum: BigInt("1073741824") }),
    ).toBe(BigInt("1073741824"));
    expect(formatPilotUnits(BigInt("9000000000000000"))).toBe(
      "9000000000000000",
    );
    expectCode(
      () =>
        parsePilotUnits("51", {
          maximum: BigInt(PILOT_POLICY.meters["creative.static"].limit),
        }),
      "units_out_of_range",
    );
    for (const malformed of [
      "",
      "01",
      "+1",
      "-1",
      "1.0",
      "1e3",
      " 1",
      null,
      1,
    ]) {
      expectCode(() => parsePilotUnits(malformed), "invalid_units");
    }
    expectCode(() => parsePilotUnits("0"), "units_out_of_range");
    expectCode(() => parsePilotUnits("9000000000000001"), "units_out_of_range");
    expectCode(() => parsePilotUnits("9".repeat(100_000)), "invalid_units");
    expectCode(() => formatPilotUnits(BigInt("-1")), "units_out_of_range");
  });

  it("admits the exact remaining quota and refuses cumulative over-cap holds", () => {
    expect(admitPilotHold("50", "30", "19", "1")).toEqual({
      held: "20",
      remaining: "0",
    });
    expectCode(() => admitPilotHold("50", "30", "19", "2"), "admission_denied");
    expectCode(() => admitPilotHold("50", "40", "11", "1"), "admission_denied");
  });

  it("applies measured commit and hold deltas without violating locked usage bounds", () => {
    expect(
      applyPilotUsageDelta(
        { limit: "1000", used: "0", held: "100" },
        { committed: "80", heldChange: "-100" },
      ),
    ).toEqual({ used: "80", held: "0" });
    expectCode(
      () =>
        applyPilotUsageDelta(
          { limit: "100", used: "80", held: "20" },
          { committed: "1", heldChange: "0" },
        ),
      "usage_delta_out_of_range",
    );
    expectCode(
      () =>
        applyPilotUsageDelta(
          { limit: "100", used: "80", held: "0" },
          { committed: "0", heldChange: "-1" },
        ),
      "usage_delta_out_of_range",
    );
  });

  it("rejects duplicate, foreign, unknown and extra meter mappings before admission", () => {
    const allowed = PILOT_PRODUCER_METERS.creative;
    expect(
      validatePilotReservationLines(allowed, [
        { meter: "creative.static", units: "50" },
        { meter: "storage.bytes", units: "1073741824" },
      ]),
    ).toEqual([
      { meter: "creative.static", units: "50" },
      { meter: "storage.bytes", units: "1073741824" },
    ]);
    expectCode(
      () =>
        validatePilotReservationLines(allowed, [
          { meter: "creative.static", units: "1" },
          { meter: "creative.static", units: "2" },
        ]),
      "duplicate_meter",
    );
    expectCode(
      () =>
        validatePilotReservationLines(allowed, [
          { meter: "intelligence.research", units: "1" },
        ]),
      "foreign_or_unknown_meter",
    );
    expectCode(
      () =>
        validatePilotReservationLines(allowed, [
          { meter: "unknown", units: "1" },
        ]),
      "foreign_or_unknown_meter",
    );
    expectCode(
      () =>
        validatePilotReservationLines(allowed, [
          { meter: "creative.static", units: "1", policyHash: "caller-choice" },
        ]),
      "invalid_lines",
    );
  });

  it("keeps existing-account setup on Publishing's five shared slots and rejects Provisioning quota attempts", () => {
    const publishingMeters = PILOT_PRODUCER_METERS.publishing;
    expect(
      validatePilotReservationLines(publishingMeters, [
        { meter: "publishing.connections", units: "5" },
      ]),
    ).toEqual([{ meter: "publishing.connections", units: "5" }]);
    expect(admitPilotHold("5", "0", "0", "5")).toEqual({
      held: "5",
      remaining: "0",
    });
    expectCode(() => admitPilotHold("5", "0", "0", "6"), "admission_denied");
    expectCode(
      () =>
        validatePilotProducerReservationLines("publishing", [
          { meter: "publishing.connections", units: "6" },
        ]),
      "request_exceeds_meter_limit",
    );
    expectCode(
      () =>
        validatePilotProducerReservationLines("publishing", [
          { meter: "provisioning.accounts", units: "1" },
        ]),
      "foreign_or_unknown_meter",
    );
    expectCode(
      () =>
        validatePilotProducerReservationLines("provisioning", [
          { meter: "publishing.connections", units: "1" },
        ]),
      "unknown_producer",
    );
  });

  it("accepts only bounded, duplicate-free canonical JSON intent", () => {
    expect(validateCanonicalPilotIntent('{"a":1,"b":[true,null,"x"]}')).toBe(
      '{"a":1,"b":[true,null,"x"]}',
    );
    expectCode(
      () => validateCanonicalPilotIntent('{"b":1,"a":2}'),
      "noncanonical_intent",
    );
    expectCode(
      () => validateCanonicalPilotIntent('{"a":1, "b":2}'),
      "noncanonical_intent",
    );
    expectCode(
      () => validateCanonicalPilotIntent('{"a":1,"a":2}'),
      "duplicate_intent_key",
    );
    expect(validateCanonicalPilotIntent('{"__proto__":{"x":1}}')).toBe(
      '{"__proto__":{"x":1}}',
    );
    expectCode(
      () => validateCanonicalPilotIntent('{"n":9007199254740992}'),
      "unsafe_intent_number",
    );
    expectCode(
      () => validateCanonicalPilotIntent('{"n":1.5}'),
      "unsafe_intent_number",
    );
    expectCode(() => validateCanonicalPilotIntent(null), "invalid_intent_size");
    expectCode(
      () => validateCanonicalPilotIntent(`{"x":"${"a".repeat(32_769)}"}`),
      "invalid_intent_size",
    );
  });
});

describe("measured settlement accounting", () => {
  it("conserves storage and applies only measured differences for 100 held to 80 committed", () => {
    const first = revision(1, "provider-result-1", line());
    const measured = revision(
      2,
      "provider-result-2",
      line({ committed: "80", released: "20", stillHeld: "0" }),
      "b".repeat(64),
    );
    const applied = applyPilotSettlementRevision(first, measured, "capacity");
    expect(applied).toEqual({
      kind: "advanced",
      revision: measured,
      delta: { committed: "80", released: "20", held: "-100", growth: "0" },
    });
    expect(
      applyPilotSettlementRevision(measured, measured, "capacity"),
    ).toEqual({
      kind: "replay",
      revision: measured,
    });
    expectCode(
      () =>
        applyPilotSettlementRevision(
          first,
          revision(
            2,
            "bad-conservation",
            line({ committed: "80", released: "10" }),
          ),
          "capacity",
        ),
      "conservation_violation",
    );
  });

  it("composes the initial persisted hold with first measured shrink, partial, failure, and capacity growth", () => {
    const heldByReservation = admitPilotHold("200", "0", "0", "100");
    const initialUsage = {
      limit: "200",
      used: "0",
      held: heldByReservation.held,
    };

    const shrunk = applyPilotSettlementToUsage(
      null,
      revision(
        1,
        "storage-80",
        line({ committed: "80", released: "20", stillHeld: "0" }),
      ),
      initialUsage,
      "capacity",
    );
    expect(shrunk).toMatchObject({
      kind: "advanced",
      delta: { committed: "80", released: "20", held: "-100" },
      usage: { used: "80", held: "0" },
    });

    const partial = applyPilotSettlementToUsage(
      null,
      revision(
        1,
        "storage-partial",
        line({ committed: "20", stillHeld: "80" }),
      ),
      initialUsage,
      "capacity",
    );
    expect(partial).toMatchObject({
      delta: { committed: "20", held: "-20" },
      usage: { used: "20", held: "80" },
    });
    const partialFollowUp = applyPilotSettlementToUsage(
      revision(
        1,
        "storage-partial",
        line({ committed: "20", stillHeld: "80" }),
      ),
      revision(
        2,
        "storage-partial-follow-up",
        line({ committed: "60", released: "10", stillHeld: "30" }),
        "b".repeat(64),
      ),
      {
        limit: "200",
        ...partial.usage,
      },
      "capacity",
    );
    expect(partialFollowUp).toMatchObject({
      delta: { committed: "40", released: "10", held: "-50" },
      usage: { used: "60", held: "30" },
    });

    const failed = applyPilotSettlementToUsage(
      null,
      revision(1, "storage-failed", line({ released: "100", stillHeld: "0" })),
      initialUsage,
      "capacity",
    );
    expect(failed).toMatchObject({
      delta: { committed: "0", released: "100", held: "-100" },
      usage: { used: "0", held: "0" },
    });

    const grown = applyPilotSettlementToUsage(
      null,
      revision(
        1,
        "storage-grown",
        line({
          approvedGrowth: "20",
          committed: "120",
          stillHeld: "0",
        }),
      ),
      initialUsage,
      "capacity",
    );
    expect(grown).toMatchObject({
      delta: { committed: "120", held: "-100", growth: "20" },
      usage: { used: "120", held: "0" },
    });
  });

  it("preserves partial family state while any line remains held", () => {
    const output = line({
      meter: "creative.static",
      originallyHeld: "1",
      committed: "1",
      stillHeld: "0",
    });
    expect(derivePilotReservationState([line(), output])).toBe("partial");
    expect(
      derivePilotReservationState([
        line({ meter: "creative.static", originallyHeld: "1", stillHeld: "1" }),
      ]),
    ).toBe("held");
    expect(
      derivePilotReservationState([
        line({
          meter: "creative.static",
          originallyHeld: "1",
          committed: "1",
          stillHeld: "0",
        }),
      ]),
    ).toBe("captured");
    expect(
      derivePilotReservationState([
        line({
          meter: "creative.static",
          originallyHeld: "1",
          released: "1",
          stillHeld: "0",
        }),
      ]),
    ).toBe("released");
  });

  it("applies only cumulative per-line changes across unresolved evidence revisions", () => {
    const first = revision(
      1,
      "partial-one",
      line({ committed: "20", stillHeld: "80" }),
      "b".repeat(64),
    );
    const second = revision(
      2,
      "partial-two",
      line({ committed: "60", released: "10", stillHeld: "30" }),
      "c".repeat(64),
    );
    expect(applyPilotSettlementRevision(first, second, "capacity")).toEqual({
      kind: "advanced",
      revision: second,
      delta: { committed: "40", released: "10", held: "-50", growth: "0" },
    });
  });

  it("rejects stale distinct evidence, forged revision ordering and equal-version conflicts", () => {
    const previous = revision(8, "z-later-name", line());
    expectCode(
      () =>
        applyPilotSettlementRevision(
          previous,
          revision(7, "a-older-name", line()),
          "capacity",
        ),
      "stale_revision",
    );
    expectCode(
      () =>
        applyPilotSettlementRevision(
          previous,
          revision(8, "z-later-name", line(), "c".repeat(64)),
          "capacity",
        ),
      "conflicting_revision",
    );
    expectCode(
      () =>
        applyPilotSettlementRevision(
          previous,
          revision(
            8,
            "z-later-name",
            line({ resourceId: "different-resource" }),
          ),
          "capacity",
        ),
      "conflicting_revision",
    );
    expectCode(
      () => applyPilotSettlementRevision(null, previous, "lifetime"),
      "meter_kind_mismatch",
    );
  });

  it("keeps terminal lifetime usage monotonic and cannot resurrect released holds", () => {
    const prior = revision(
      4,
      "result-4",
      line({
        meter: "creative.static",
        originallyHeld: "10",
        committed: "4",
        stillHeld: "6",
      }),
    );
    expectCode(
      () =>
        applyPilotSettlementRevision(
          prior,
          revision(
            5,
            "result-5",
            line({
              meter: "creative.static",
              originallyHeld: "10",
              committed: "3",
              stillHeld: "7",
            }),
          ),
          "lifetime",
        ),
      "terminal_quantity_regressed",
    );
    const released = revision(
      6,
      "result-6",
      line({
        meter: "creative.static",
        originallyHeld: "10",
        released: "10",
        stillHeld: "0",
      }),
    );
    expectCode(
      () =>
        applyPilotSettlementRevision(
          released,
          revision(
            7,
            "contradictory-late-delivery",
            line({
              meter: "creative.static",
              originallyHeld: "10",
              committed: "1",
              released: "9",
              stillHeld: "0",
            }),
          ),
          "lifetime",
        ),
      "terminal_line_cannot_reopen",
    );
    expectCode(
      () =>
        applyPilotSettlementRevision(
          revision(
            2,
            "r2",
            line({ originallyHeld: "10", released: "4", stillHeld: "6" }),
          ),
          revision(
            3,
            "r3",
            line({ originallyHeld: "10", released: "3", stillHeld: "7" }),
          ),
          "capacity",
        ),
      "terminal_quantity_regressed",
    );
  });

  it("rejects positive growth on lifetime meters from both initial and progressed evidence", () => {
    const initialGrowth = revision(
      1,
      "lifetime-growth-1",
      line({
        meter: "creative.static",
        originallyHeld: "1",
        approvedGrowth: "1",
        committed: "2",
        stillHeld: "0",
      }),
    );
    expectCode(
      () => applyPilotSettlementRevision(null, initialGrowth, "lifetime"),
      "lifetime_growth_forbidden",
    );
    const initialHold = revision(
      1,
      "lifetime-held",
      line({
        meter: "creative.static",
        originallyHeld: "1",
        stillHeld: "1",
      }),
    );
    const progressedGrowth = revision(
      2,
      "lifetime-growth-2",
      line({
        meter: "creative.static",
        originallyHeld: "1",
        approvedGrowth: "1",
        committed: "2",
        stillHeld: "0",
      }),
      "d".repeat(64),
    );
    expectCode(
      () =>
        applyPilotSettlementRevision(initialHold, progressedGrowth, "lifetime"),
      "lifetime_growth_forbidden",
    );
  });

  it("allows a capacity-only used decrement and refuses lifetime refill or underflow", () => {
    expect(releasePilotCapacityUsage("storage.bytes", "100", "20")).toBe("80");
    expect(
      releasePilotCapacityUsage("intelligence.competitors", "10", "1"),
    ).toBe("9");
    expectCode(
      () => releasePilotCapacityUsage("publishing.posts", "10", "1"),
      "lifetime_usage_is_immutable",
    );
    expectCode(
      () => releasePilotCapacityUsage("planning.campaigns", "0", "1"),
      "capacity_underflow",
    );
    expectCode(
      () => releasePilotCapacityUsage("unknown", "1", "1"),
      "unknown_meter",
    );
  });
});

describe("research child finality", () => {
  it("keeps the whole unit held while a usable child and an unknown child coexist", () => {
    expect(
      aggregatePilotResearchChildren("competitor_ads", [
        { childId: "search", state: "usable" },
        { childId: "follow-up", state: "unknown" },
      ]),
    ).toEqual({
      state: "held",
      captured: "0",
      released: "0",
      unknownChildren: 1,
      usableChildren: 1,
      final: false,
    });
  });

  it("captures once for final usable plus failed children and releases all-failed work", () => {
    expect(
      aggregatePilotResearchChildren("competitor_ads", [
        { childId: "competitor-1", state: "usable" },
        { childId: "competitor-2", state: "failed" },
      ]),
    ).toMatchObject({
      state: "captured",
      captured: "1",
      released: "0",
      final: true,
    });
    expect(
      aggregatePilotResearchChildren("trends", [
        { childId: "query", state: "failed" },
      ]),
    ).toMatchObject({
      state: "released",
      captured: "0",
      released: "1",
      final: true,
    });
    expect(
      aggregatePilotResearchChildren("customer_analysis", [
        { childId: "model", state: "empty" },
      ]),
    ).toMatchObject({ state: "released", released: "1", final: true });
  });

  it("rejects duplicate child evidence and fanout beyond the reviewed operation envelope", () => {
    expectCode(
      () =>
        aggregatePilotResearchChildren("competitor_ads", [
          { childId: "same", state: "usable" },
          { childId: "same", state: "failed" },
        ]),
      "duplicate_research_child",
    );
    expectCode(
      () =>
        aggregatePilotResearchChildren("competitor_ads", [
          { childId: "one", state: "usable", units: "999" } as never,
        ]),
      "invalid_research_child",
    );
    expectCode(
      () =>
        aggregatePilotResearchChildren("customer_sources", [
          { childId: "one", state: "failed" },
          { childId: "two", state: "failed" },
        ]),
      "invalid_research_children",
    );
  });
});

type CapacityReceipt = Readonly<{
  meter: PilotMeter;
  held: string;
  committed: string;
  released: string;
}>;

type ProducerReceipt = Readonly<{
  producer: PilotProducer;
  operation: string;
  /** Meter and units of one fresh action; its receipt uses the same meter. */
  action: Readonly<{ meter: PilotMeter; units: string; retries: number }>;
  /** Producer-owned capacity meter with its measured capture and release. */
  capacity: CapacityReceipt | null;
}>;

// Retry counts are duplicate delivery samples, not provider retry policy.
const PRODUCER_RECEIPTS: readonly ProducerReceipt[] = [
  {
    producer: "creative",
    operation: "creative.image.generate",
    action: {
      meter: "creative.static",
      units: "1",
      retries: 2,
    },
    capacity: {
      meter: "storage.bytes",
      held: "1048576",
      committed: "786432",
      released: "262144",
    },
  },
  {
    producer: "planning",
    operation: "planning.relay.complete",
    action: {
      meter: "planning.relay",
      units: "1",
      retries: 2,
    },
    capacity: {
      meter: "planning.campaigns",
      held: "1",
      committed: "1",
      released: "0",
    },
  },
  {
    producer: "intelligence",
    operation: "intelligence.competitor_ads",
    action: {
      meter: "intelligence.research",
      units: "1",
      retries: 2,
    },
    capacity: {
      meter: "intelligence.competitors",
      held: "1",
      committed: "1",
      released: "0",
    },
  },
  {
    producer: "advertising",
    operation: "advertising.campaign.create",
    action: { meter: "advertising.campaigns", units: "1", retries: 1 },
    capacity: null,
  },
  {
    producer: "publishing",
    operation: "publishing.post.publish",
    action: { meter: "publishing.posts", units: "1", retries: 1 },
    capacity: {
      meter: "publishing.connections",
      held: "1",
      committed: "1",
      released: "0",
    },
  },
];

function actionReceipt(
  row: ProducerReceipt,
  committed: string = row.action.units,
  stillHeld = "0",
): PilotSettlementLine {
  return line({
    meter: row.action.meter,
    originallyHeld: row.action.units,
    committed,
    released: "0",
    stillHeld,
    resourceId: `${row.producer}-action`,
    evidenceId: `${row.producer}-evidence`,
  });
}

function settleRevoked(
  previous: PilotSettlementRevision | null,
  next: PilotSettlementRevision,
  usage: { limit: string; used: string; held: string },
  kind: "lifetime" | "capacity",
) {
  const { line, ...proof } = next;
  return applyVerifiedPilotSettlementLine(
    previous,
    { ...proof, ...line, approvedGrowth: line.approvedGrowth ?? "0" },
    usage,
    kind,
    "revoked",
  );
}

describe("producer receipts across Pilot revocation and restart", () => {
  it("keeps every producer meter inside the closed producer mapping", () => {
    expect(PRODUCER_RECEIPTS.map((row) => row.producer)).toEqual([
      "creative",
      "planning",
      "intelligence",
      "advertising",
      "publishing",
    ]);
    for (const row of PRODUCER_RECEIPTS) {
      const owned = PILOT_PRODUCER_METERS[row.producer];
      expect(owned).toContain(row.action.meter);
      if (row.capacity) expect(owned).toContain(row.capacity.meter);
    }
  });

  for (const row of PRODUCER_RECEIPTS) {
    const meter = row.action.meter;
    const units = row.action.units;
    const kind = PILOT_POLICY.meters[meter].kind;
    const limit = PILOT_POLICY.meters[meter].limit;
    const usage = { limit, used: "0", held: units };
    const label = `${row.producer} ${row.operation}`;

    describe(`${label} receipt`, () => {
      it("denies fresh work even with spare quota after grant revocation", async () => {
        const context = {
          workspaceId: "10000000-0000-4000-8000-000000000001",
          actor: { userId: "10000000-0000-4000-8000-000000000002" },
          role: "owner",
        } as WorkspaceContext;
        const execute = vi
          .fn()
          .mockResolvedValueOnce([
            { policy_hash: PILOT_POLICY_HASH, policy_document: PILOT_POLICY },
          ])
          .mockResolvedValueOnce([
            { workspace_id: context.workspaceId, state: "revoked" },
          ]);
        expect(admitPilotHold(limit, "0", units, units).held).toBe("2");
        await expect(
          reservePilotActionInTransaction(
            { execute } as unknown as AppTx,
            context,
            {
              producer: row.producer,
              operationId: "10000000-0000-4000-8000-000000000003",
              jobOrResourceId: "new-job",
              idempotencyKey: "new-reservation-key",
              canonicalIntent: "{}",
              lines: [{ meter, units }],
            },
          ),
        ).rejects.toMatchObject({
          code: "PILOT_UNCONFIGURED",
          message: "Active pilot access is required.",
        });
        expect(execute).toHaveBeenCalledTimes(2);
      });

      it("cannot reopen a terminal receipt", () => {
        const first = revision(1, `${label}-settled`, actionReceipt(row));
        const result = settleRevoked(null, first, usage, kind);
        expect(result).toMatchObject({
          kind: "advanced",
          usage: { used: units, held: "0" },
        });
        const { used, held } = result.usage;
        expect(formatPilotUnits(BigInt(used) + BigInt(held))).toBe(units);
        const forge = revision(2, `${label}-fresh`, actionReceipt(row));
        expectCode(
          () => applyPilotSettlementRevision(first, forge, kind),
          "terminal_line_cannot_reopen",
        );
      });

      it("reconciles a restarted retry once", () => {
        expect(PILOT_POLICY.research.uncertainSubmission).toBe(
          "lookup_or_idempotent_reconcile_no_blind_retry",
        );
        const delivery = revision(1, `${label}-v1`, actionReceipt(row));
        let totals = { used: "0", held: units };
        let previous: PilotSettlementRevision | null = null;
        let actions = 0;
        let replays = 0;
        for (let attempt = 0; attempt <= row.action.retries; attempt += 1) {
          const applied = settleRevoked(
            previous,
            delivery,
            { limit, ...totals },
            kind,
          );
          totals = applied.usage;
          if (applied.kind === "advanced") {
            actions += 1;
            previous = structuredClone(applied.revision);
          } else {
            replays += 1;
          }
        }
        expect({ actions, replays }).toEqual({
          actions: 1,
          replays: row.action.retries,
        });
        expect(totals).toEqual({ used: units, held: "0" });
        const current = { limit, ...totals };
        const blind = revision(1, `${label}-blind`, actionReceipt(row));
        expectCode(
          () => settleRevoked(previous, blind, current, kind),
          "conflicting_revision",
        );
        const future = revision(2, `${label}-v2`, actionReceipt(row));
        expectCode(
          () => settleRevoked(future, delivery, current, kind),
          "stale_revision",
        );
      });

      it("preserves an uncertain hold after access loss", () => {
        const waiting = actionReceipt(row, "0", units);
        expect(derivePilotReservationState([waiting])).toBe("held");
        const next = revision(1, `${label}-uncertain`, waiting);
        const out = settleRevoked(null, next, usage, kind);
        expect(out).toMatchObject({
          kind: "advanced",
          delta: { committed: "0", released: "0", held: "0" },
          usage: { used: "0", held: units },
        });
        const replay = settleRevoked(next, next, usage, kind);
        expect(replay).toMatchObject({
          kind: "replay",
          usage: { used: "0", held: units },
        });
      });

      it("denies fresh work outside the producer's own meters", () => {
        const own = [{ meter, units }];
        const ok = validatePilotProducerReservationLines(row.producer, own);
        expect(ok).toEqual(own);
        const foreign = PILOT_METERS.find(
          (item) => !PILOT_PRODUCER_METERS[row.producer].includes(item),
        );
        expect(foreign).toBeDefined();
        const other = [{ meter: foreign, units: "1" }];
        expectCode(
          () => validatePilotProducerReservationLines(row.producer, other),
          "foreign_or_unknown_meter",
        );
        const full = formatPilotUnits(BigInt(limit) + BigInt("1"));
        const over = [{ meter, units: full }];
        expectCode(
          () => validatePilotProducerReservationLines(row.producer, over),
          "request_exceeds_meter_limit",
        );
        expectCode(
          () => validatePilotProducerReservationLines("provisioning", own),
          "unknown_producer",
        );
      });

      if (kind === "lifetime") {
        it("keeps the lifetime allowance unreleasable", () => {
          expectCode(
            () => releasePilotCapacityUsage(meter, units, units),
            "lifetime_usage_is_immutable",
          );
        });
      }

      const capacity = row.capacity;
      if (capacity) {
        it("conserves the hold and releases measured capacity", () => {
          const { held, committed, released } = capacity;
          expect(BigInt(committed) + BigInt(released)).toBe(BigInt(held));
          const limitForMeter = PILOT_POLICY.meters[capacity.meter].limit;
          const receipt = line({
            meter: capacity.meter,
            originallyHeld: held,
            committed,
            released,
            stillHeld: "0",
            resourceId: `${row.producer}-capacity`,
            evidenceId: `${row.producer}-capacity`,
          });
          const applied = settleRevoked(
            null,
            revision(1, `${label}-capacity`, receipt),
            { limit: limitForMeter, used: "0", held },
            "capacity",
          );
          expect(applied).toMatchObject({
            kind: "advanced",
            delta: { committed, released, held: `-${held}` },
            usage: { used: committed, held: "0" },
          });
          const unused = releasePilotCapacityUsage(
            capacity.meter,
            committed,
            committed,
          );
          expect(unused).toBe("0");
          const surplus = formatPilotUnits(BigInt(committed) + BigInt("1"));
          expectCode(
            () => releasePilotCapacityUsage(capacity.meter, committed, surplus),
            "capacity_underflow",
          );
        });
      }
    });
  }
});
