import { expect, it } from "vitest";
import {
  childCreateAdBodySchema,
  childCreateAdSetBodySchema,
  childCreateCommandText,
  childCreateReceiptSchema,
  stableChildCreateJson,
  validateChildCreateRevision,
} from "./child-create-contract";

const scope = {
  operation: "adset.create" as const,
  workspaceId: "ABCDEF00-0000-4000-8000-000000000001",
  actorId: "ABCDEF00-0000-4000-8000-000000000002",
  campaignId: "ABCDEF00-0000-4000-8000-000000000003",
  adSetId: null,
};
it("canonicalizes parsed commands without expanding missing fields or changing ordered data", () => {
  const body = childCreateAdSetBodySchema.parse({
    expectedRevision: 1,
    adSet: {
      name: "  Draft  ",
      targeting: { z: ["B", "A"], a: null },
      startsAt: "2028-01-01T12:00:00+12:00",
    },
  });
  const text = childCreateCommandText({ ...scope, body });
  expect(text).toContain('"name":"Draft"');
  expect(text).toContain('"adSetId":null');
  expect(text).toContain(scope.workspaceId.toLowerCase());
  expect(text).toContain('["B","A"]');
  expect(text).toContain("2028-01-01T12:00:00+12:00");
  expect(text).not.toContain("endsAt");
  expect(
    childCreateCommandText({
      ...scope,
      body: { adSet: body.adSet, expectedRevision: 1 },
    }),
  ).toBe(text);
  for (const changed of [
    { ...body, expectedRevision: 2 },
    { ...body, adSet: { ...body.adSet, endsAt: null } },
    {
      ...body,
      adSet: { ...body.adSet, targeting: { z: ["A", "B"], a: null } },
    },
  ])
    expect(childCreateCommandText({ ...scope, body: changed })).not.toBe(text);
  expect(
    childCreateAdBodySchema.parse({
      expectedRevision: 1,
      ad: { name: "No image", message: "" },
    }).ad,
  ).toEqual({ name: "No image", message: "" });
  expect(() =>
    childCreateAdBodySchema.parse({
      expectedRevision: 1,
      ad: { name: "Ad", providerImageHash: "forbidden" },
    }),
  ).toThrow();
});
it("refuses ambiguous non-JSON and unsafe keyed revisions", () => {
  for (const value of [
    Infinity,
    NaN,
    undefined,
    BigInt(1),
    { nested: [Infinity] },
    new Date(),
  ])
    expect(() => stableChildCreateJson(value)).toThrow();
  for (const revision of [0, -1, 1.5, 9000000000000000])
    expect(() => validateChildCreateRevision(revision)).toThrow();
  expect(() => validateChildCreateRevision(8999999999999999)).not.toThrow();
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  expect(() => stableChildCreateJson(cycle)).toThrow();
});
it("strictly parses content-free receipts", () => {
  const receipt = {
    protocol: "advertising.child-create.v1",
    operation: "adset.create",
    requestKey: "a-key-for-create-0001",
    commandHash: "a".repeat(64),
    childId: scope.campaignId,
    campaignId: scope.campaignId,
    adSetId: scope.campaignId,
    campaignRevisionAfterCreate: 2,
  };
  expect(childCreateReceiptSchema.parse(receipt)).toEqual(receipt);
  expect(() =>
    childCreateReceiptSchema.parse({ ...receipt, body: { name: "private" } }),
  ).toThrow();
});
