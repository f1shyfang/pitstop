import { describe, expect, it } from "vitest";
import {
  pilotConnectionDisconnectSchema,
  pilotConnectionResultSemanticsSchema,
  pilotConnectionSelectionSchema,
  pilotConnectionStartSchema,
} from "./pilot-connection-contract";
import { pilotConnectionSemanticsCases } from "./pilot-connection-semantics.test-fixture";

const accountId = "10000000-0000-4000-8000-000000000001";
const requestKey = "synthetic-connection-command-0001";
describe("Publishing pilot connection command boundary", () => {
  it("closes every kind/reason/phase/evidence pairing in internal result DTOs", () => {
    expect(pilotConnectionSemanticsCases).toHaveLength(1200);
    for (const { expected, ...input } of pilotConnectionSemanticsCases)
      expect(
        pilotConnectionResultSemanticsSchema.safeParse(input).success,
        JSON.stringify(input),
      ).toBe(expected);
  });
  it("requires an explicit canonical account and revision for reconnect", () => {
    expect(
      pilotConnectionStartSchema.parse({
        mode: "reconnect",
        accountId,
        expectedRevision: "3",
        requestKey,
      }),
    ).toMatchObject({ accountId, expectedRevision: "3" });
    expect(
      pilotConnectionStartSchema.safeParse({ mode: "reconnect", requestKey })
        .success,
    ).toBe(false);
  });
  it("does not accept caller-selected allowance, producer or paid plan facts", () => {
    for (const extra of [
      { units: "1" },
      { meter: "social_connections" },
      { producer: "provisioning" },
      { paid: true },
    ])
      expect(
        pilotConnectionStartSchema.safeParse({
          mode: "connect",
          requestKey,
          ...extra,
        }).success,
      ).toBe(false);
  });
  it.each([
    "0",
    "01",
    "1.0",
    "1e2",
    "-1",
    "9000000000000001",
    "invalid",
    "999999999999999999999",
  ])("rejects invalid or overflowing numeric CAS %s", (expectedRevision) => {
    expect(
      pilotConnectionStartSchema.safeParse({
        mode: "reconnect",
        accountId,
        expectedRevision,
        requestKey,
      }).success,
    ).toBe(false);
  });
  it("pins selection and disconnect to numeric revisions", () => {
    expect(
      pilotConnectionSelectionSchema.safeParse({
        providerSubject: "synthetic-subject",
        expectedFlowRevision: "4",
      }).success,
    ).toBe(true);
    expect(
      pilotConnectionDisconnectSchema.safeParse({
        expectedAccountRevision: "4",
        requestKey,
      }).success,
    ).toBe(true);
    expect(
      pilotConnectionSelectionSchema.safeParse({
        providerSubject: "synthetic-subject",
        expectedFlowRevision: 4,
      }).success,
    ).toBe(false);
  });
});
