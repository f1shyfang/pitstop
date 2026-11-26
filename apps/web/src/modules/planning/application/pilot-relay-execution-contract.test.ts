import { createHash, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import {
  assertFundedPilotRelayPreparation,
  assertPilotRelayOriginalStatus,
  fundedPilotRelayPreparationHash,
  pilotRelayExecutionCapabilityHash,
  pilotRelayExecutionCapabilitySchema,
  pilotRelayStatusDecision,
} from "./pilot-relay-execution-contract";

function fixture() {
  const now = Date.now(),
    original = {
      workspaceId: randomUUID(),
      requestId: randomUUID(),
      operationId: randomUUID(),
      attemptId: randomUUID(),
      preparationId: randomUUID(),
      attemptOrdinal: 1,
      requestInputHash: "a".repeat(64),
    };
  const cp = {
    protocol: "planning_relay_prepared_v1" as const,
    model: "controlled-fixture-model",
    modelVersion: "fixture-v1",
    tokenizer: {
      implementation: "tiktoken" as const,
      version: "0.12.0" as const,
      encoding: "o200k_base" as const,
    },
    promptFormat: "slowlane-guido-full-prompt-v1" as const,
    maximumInputTokens: 8192 as const,
    maximumOutputTokens: 2048 as const,
    maximumCompletions: 1 as const,
    preparationExecutesCompletion: false as const,
    singleUsePreparation: true as const,
    preparedExecutionProtocol: "slowlane-relay-single-use-v1" as const,
    callerPreallocatedPreparation: true as const,
    originalKeyCoalescing: true as const,
    permanentNoExecutionSeal: true as const,
    originalStatus: true as const,
    maximumProviderInvocations: 1 as const,
    fullModelRenderingCounted: true as const,
    overLimitPermanentSeal: true as const,
    originalSealBeforePreparation: true as const,
  };
  const capability = {
    ...cp,
    capabilityVersion: pilotRelayExecutionCapabilityHash(cp),
  };
  const pp = {
    protocol: "planning_relay_preparation_v1" as const,
    preparationId: original.preparationId,
    original,
    capabilityVersion: capability.capabilityVersion,
    model: cp.model,
    modelVersion: cp.modelVersion,
    tokenizer: cp.tokenizer,
    promptFormat: cp.promptFormat,
    promptSha256: "b".repeat(64),
    inputTokens: 32,
    maximumOutputTokens: 2048 as const,
    maximumCompletions: 1 as const,
    createdAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 1000).toISOString(),
  };
  const preparation = {
    ...pp,
    preparationHash: fundedPilotRelayPreparationHash(pp),
  };
  const base = {
    protocol: "planning_relay_original_status_v1" as const,
    original,
    preparationHash: preparation.preparationHash,
    capabilityVersion: capability.capabilityVersion,
    promptSha256: pp.promptSha256,
    model: cp.model,
    modelVersion: cp.modelVersion,
    inputTokens: 32,
    maximumOutputTokens: 2048 as const,
    recordedAt: new Date(now).toISOString(),
    statusVersion: 1,
  };
  const withHash = <T extends object>(body: T) => ({
    ...body,
    statusHash: createHash("sha256")
      .update(canonicalJson(body), "utf8")
      .digest("hex"),
  });
  return { now, original, capability, preparation, base, withHash };
}
it("requires negotiated single-use invocation, full-model accounting and permanent seal support instead of optimistic capability names", () => {
  const f = fixture();
  expect(pilotRelayExecutionCapabilitySchema.parse(f.capability)).toEqual(
    f.capability,
  );
  for (const key of [
    "callerPreallocatedPreparation",
    "originalKeyCoalescing",
    "permanentNoExecutionSeal",
    "originalStatus",
    "fullModelRenderingCounted",
    "overLimitPermanentSeal",
    "originalSealBeforePreparation",
  ]) {
    expect(() =>
      pilotRelayExecutionCapabilitySchema.parse({
        ...f.capability,
        [key]: false,
      }),
    ).toThrow();
  }
  expect(() =>
    pilotRelayExecutionCapabilitySchema.parse({
      ...f.capability,
      maximumProviderInvocations: 2,
    }),
  ).toThrow();
});
it("binds caller-preallocated preparation and full original operation to one profile/prompt/deadline; copied data is still not producer authority", () => {
  const f = fixture(),
    owned = assertFundedPilotRelayPreparation(
      f.preparation,
      f.original,
      f.capability,
      "b".repeat(64),
      f.now + 2000,
      f.now,
    );
  expect(Object.isFrozen(owned.original)).toBe(true);
  for (const original of [
    { ...f.original, operationId: randomUUID() },
    { ...f.original, preparationId: randomUUID() },
    { ...f.original, workspaceId: randomUUID() },
  ])
    expect(() =>
      assertFundedPilotRelayPreparation(
        f.preparation,
        original,
        f.capability,
        "b".repeat(64),
        f.now + 2000,
        f.now,
      ),
    ).toThrow();
  expect(() =>
    assertFundedPilotRelayPreparation(
      f.preparation,
      f.original,
      f.capability,
      "c".repeat(64),
      f.now + 2000,
      f.now,
    ),
  ).toThrow();
});
it.each(["prepared", "running", "unknown"] as const)(
  "does not turn %s/zero or uncertain completion metadata into a release proof",
  (state) => {
    const f = fixture(),
      body =
        state === "prepared"
          ? {
              ...f.base,
              state,
              providerInvocations: 0 as const,
              completionCount: 0 as const,
              permanentlyDisabled: false as const,
            }
          : state === "running"
            ? {
                ...f.base,
                state,
                providerInvocations: 1 as const,
                completionCount: null,
                permanentlyDisabled: false as const,
              }
            : {
                ...f.base,
                state,
                providerInvocations: 0 as const,
                completionCount: null,
                permanentlyDisabled: false as const,
                reason: "provider_outcome_unknown" as const,
              };
    const status = assertPilotRelayOriginalStatus(
      f.withHash(body),
      f.preparation,
    );
    expect(pilotRelayStatusDecision(status)).toBe("held");
  },
);
it("accepts only permanent sealed0 as release-format data and rejects an allegedly sealed original that was invoked", () => {
  const f = fixture(),
    body = {
      ...f.base,
      state: "sealed_no_execution" as const,
      providerInvocations: 0 as const,
      completionCount: 0 as const,
      permanentlyDisabled: true as const,
      sealId: randomUUID(),
      reason: "cancelled_before_execution" as const,
    };
  expect(
    pilotRelayStatusDecision(
      assertPilotRelayOriginalStatus(f.withHash(body), f.preparation),
    ),
  ).toBe("release");
  expect(() =>
    assertPilotRelayOriginalStatus(
      f.withHash({ ...body, providerInvocations: 1 }),
      f.preparation,
    ),
  ).toThrow();
  expect(() =>
    assertPilotRelayOriginalStatus(
      f.withHash({ ...body, permanentlyDisabled: false }),
      f.preparation,
    ),
  ).toThrow();
});
it("preserves one genuinely completed invocation even if the answer is invalid; malformed token bounds never mean a free retry", () => {
  const f = fixture(),
    body = {
      ...f.base,
      state: "completed" as const,
      providerInvocations: 1 as const,
      completionCount: 1 as const,
      permanentlyDisabled: true as const,
      completionId: randomUUID(),
      startedAt: new Date(f.now - 500).toISOString(),
      outputTokens: 20,
      outputStatus: "invalid" as const,
      output: null,
    };
  expect(
    pilotRelayStatusDecision(
      assertPilotRelayOriginalStatus(f.withHash(body), f.preparation),
    ),
  ).toBe("capture");
  expect(() =>
    assertPilotRelayOriginalStatus(
      f.withHash({ ...body, outputTokens: 2049 }),
      f.preparation,
    ),
  ).toThrow();
  expect(() =>
    assertPilotRelayOriginalStatus(
      f.withHash({ ...body, completionCount: 2 }),
      f.preparation,
    ),
  ).toThrow();
  expect(() =>
    assertPilotRelayOriginalStatus(
      f.withHash({ ...body, outputStatus: "valid" }),
      f.preparation,
    ),
  ).toThrow();
});
it("keeps genuine original completion-format data reconcilable after expiry; remote dates do not authorize fresh execution or refund", () => {
  const f = fixture(),
    { preparationHash: _preparationHash, ...old } = f.preparation,
    pp = {
      ...old,
      createdAt: new Date(f.now - 60000).toISOString(),
      expiresAt: new Date(f.now - 1000).toISOString(),
    },
    p = { ...pp, preparationHash: fundedPilotRelayPreparationHash(pp) };
  const body = {
    ...f.base,
    preparationHash: p.preparationHash,
    state: "completed" as const,
    providerInvocations: 1 as const,
    completionCount: 1 as const,
    permanentlyDisabled: true as const,
    completionId: randomUUID(),
    startedAt: new Date(f.now - 2000).toISOString(),
    outputTokens: 1,
    outputStatus: "valid" as const,
    output: { text: "One original answer" },
  };
  expect(
    pilotRelayStatusDecision(
      assertPilotRelayOriginalStatus(f.withHash(body), p),
    ),
  ).toBe("capture");
  expect(
    pilotRelayStatusDecision(
      assertPilotRelayOriginalStatus(
        f.withHash({ ...body, startedAt: new Date(f.now - 500).toISOString() }),
        p,
      ),
    ),
  ).toBe("capture");
});
it("rejects forged source/profile/hash/parent tuples and owns nested result data", () => {
  const f = fixture(),
    body = {
      ...f.base,
      state: "completed" as const,
      providerInvocations: 1 as const,
      completionCount: 1 as const,
      permanentlyDisabled: true as const,
      completionId: randomUUID(),
      startedAt: new Date(f.now - 500).toISOString(),
      outputTokens: 1,
      outputStatus: "valid" as const,
      output: { text: "Original owned answer" },
    },
    wire = f.withHash(body),
    owned = assertPilotRelayOriginalStatus(wire, f.preparation);
  expect(Object.isFrozen(owned)).toBe(true);
  if (owned.state !== "completed") throw new Error("expected_completed_data");
  expect(Object.isFrozen(owned.output)).toBe(true);
  body.output.text = "Changed caller text";
  expect(owned.output?.text).toBe("Original owned answer");
  const { statusHash: _statusHash, ...unhashed } = wire;
  for (const patch of [
    { original: { ...f.original, requestId: randomUUID() } },
    { modelVersion: "changed" },
    { inputTokens: 33 },
  ])
    expect(() =>
      assertPilotRelayOriginalStatus(
        f.withHash({ ...unhashed, ...patch }),
        f.preparation,
      ),
    ).toThrow("planning_original_status_binding_mismatch");
  expect(() =>
    assertPilotRelayOriginalStatus(
      { ...wire, statusHash: "0".repeat(64) },
      f.preparation,
    ),
  ).toThrow();
});
