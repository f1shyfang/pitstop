import { describe, expect, it } from "vitest";
import {
  type ExistingEffectJob,
  type ExistingEffectWork,
  existingEffectIsEligible,
} from "./existing-effect-policy";

const job = (
  overrides: Partial<ExistingEffectJob> = {},
): ExistingEffectJob => ({
  id: "job",
  execution_state: "queued",
  settlement_state: "reserved",
  provider_key: null,
  provider_external_id: null,
  reservation_id: "billing-reservation",
  reserve_intent_at: new Date(),
  materialization_intents: {},
  ...overrides,
});
const work = (kind: string, operation_key: string): ExistingEffectWork => ({
  kind,
  operation_key,
});

describe("revoked initiator existing-effect policy", () => {
  it("allows a queued paid job to be failed and released, but never to submit a new provider request", () => {
    const queued = job();
    const dispatch = work("dispatch", "creative:job:dispatch");
    expect(existingEffectIsEligible(queued, dispatch, "terminal_failure")).toBe(
      true,
    );
    expect(existingEffectIsEligible(queued, dispatch, "provider_result")).toBe(
      false,
    );
  });

  it("only completes a failed original dispatch after durable terminal evidence exists", () => {
    const failed = job({
      execution_state: "failed_definitive",
      settlement_state: "release_pending",
      has_terminal_failure_receipt: true,
    });
    const originalDispatch = work("dispatch", "creative:job:dispatch");
    expect(
      existingEffectIsEligible(failed, originalDispatch, "outbox_complete"),
    ).toBe(true);
    expect(
      existingEffectIsEligible(failed, originalDispatch, "provider_result"),
    ).toBe(false);
    expect(
      existingEffectIsEligible(
        { ...failed, has_terminal_failure_receipt: false },
        originalDispatch,
        "outbox_complete",
      ),
    ).toBe(false);
    expect(
      existingEffectIsEligible(
        failed,
        work("dispatch", "creative:other-job:dispatch"),
        "outbox_complete",
      ),
    ).toBe(false);
  });

  it("requires the matching persisted provider operation before polling or recording output", () => {
    const submitted = job({
      execution_state: "running",
      provider_key: "replicate",
      provider_external_id: "prediction-1",
    });
    expect(
      existingEffectIsEligible(
        submitted,
        work("dispatch", "creative:job:dispatch"),
        "provider_result",
      ),
    ).toBe(true);
    expect(
      existingEffectIsEligible(
        submitted,
        work("dispatch", "creative:other:dispatch"),
        "provider_result",
      ),
    ).toBe(false);
    expect(
      existingEffectIsEligible(
        job({ execution_state: "queued" }),
        work("dispatch", "creative:job:dispatch"),
        "provider_result",
      ),
    ).toBe(false);
  });

  it("allows lookup of an attempted reservation but requires its stable operation key", () => {
    const pending = job({
      execution_state: "reservation_pending",
      settlement_state: "reserve_pending",
      reservation_id: null,
    });
    expect(
      existingEffectIsEligible(
        pending,
        work("reserve", "creative:job:reserve"),
        "reserve_result",
      ),
    ).toBe(true);
    expect(
      existingEffectIsEligible(
        job({ ...pending, reserve_intent_at: null }),
        work("reserve", "creative:job:reserve"),
        "reserve_result",
      ),
    ).toBe(false);
    expect(
      existingEffectIsEligible(
        pending,
        work("reserve", "creative:other:reserve"),
        "reserve_result",
      ),
    ).toBe(false);
  });

  it("allows only bound settlement and recorded cleanup work", () => {
    const capture = job({
      execution_state: "output_verified",
      settlement_state: "capture_pending",
    });
    expect(
      existingEffectIsEligible(
        capture,
        work("capture", "creative:job:capture"),
        "settlement",
      ),
    ).toBe(true);
    expect(
      existingEffectIsEligible(
        job({ ...capture, reservation_id: null }),
        work("capture", "creative:job:capture"),
        "settlement",
      ),
    ).toBe(false);
    const failed = job({
      execution_state: "failed_definitive",
      settlement_state: "released",
      materialization_intents: { "0": { cleanupState: "pending" } },
    });
    expect(
      existingEffectIsEligible(
        failed,
        work("cleanup", "creative:job:output-cleanup"),
        "output_cleanup",
      ),
    ).toBe(true);
    expect(
      existingEffectIsEligible(
        job({ ...failed, materialization_intents: {} }),
        work("cleanup", "creative:job:output-cleanup"),
        "output_cleanup",
      ),
    ).toBe(false);
  });
});

describe("admitted captured-output cleanup authority", () => {
  const cleanup = work("cleanup", "creative:job:output-cleanup");
  for (const funding of ["paid", "pilot"] as const) {
    const captured = (overrides: Partial<ExistingEffectJob> = {}) =>
      job({
        execution_state: "output_verified",
        settlement_state: "captured",
        materialization_intents: { "0": { cleanupState: "pending" } },
        ...(funding === "pilot"
          ? {
              reservation_id: null,
              generation_funding_protocol: "pilot_creative_v1",
              pilot_action_operation_id: "original-action",
              has_pilot_action_binding: true,
            }
          : {}),
        ...{ has_captured_output_deletion: true },
        ...overrides,
      });
    it(`${funding}: completes only the bound original cleanup, including after storage settlement`, () => {
      for (const cleanupState of ["pending", "complete"]) {
        const original = captured({
          materialization_intents: { "0": { cleanupState } },
          output_quota_state:
            cleanupState === "pending" ? "committed" : "released",
        });
        for (const effect of [
          "worker_read",
          "claim_existing_work",
          "output_cleanup",
          "outbox_complete",
        ] as const)
          expect(existingEffectIsEligible(original, cleanup, effect)).toBe(
            true,
          );
        for (const effect of [
          "provider_result",
          "reserve_result",
          "output_quota_result",
          "terminal_failure",
          "settlement",
        ] as const)
          expect(existingEffectIsEligible(original, cleanup, effect)).toBe(
            false,
          );
      }
    });
    it(`${funding}: rejects captured status or cleanup markers without exact persisted deletion binding`, () => {
      for (const invalid of [
        captured({ ...{ has_captured_output_deletion: false } }),
        captured({ ...{ has_captured_output_deletion: undefined } }),
        captured({ materialization_intents: {} }),
        captured({
          materialization_intents: { "1": { cleanupState: "pending" } },
        }),
        captured({
          materialization_intents: { "0": { cleanupState: "other" } },
        }),
        captured({ settlement_state: "capture_pending" }),
        ...(funding === "pilot"
          ? [captured({ has_pilot_action_binding: false })]
          : []),
      ])
        expect(
          existingEffectIsEligible(invalid, cleanup, "output_cleanup"),
        ).toBe(false);
      for (const wrongWork of [
        work("cleanup", "creative:other:output-cleanup"),
        work("dispatch", "creative:job:dispatch"),
        work("release", "creative:job:release"),
      ])
        expect(
          existingEffectIsEligible(captured(), wrongWork, "output_cleanup"),
        ).toBe(false);
    });
  }
});
