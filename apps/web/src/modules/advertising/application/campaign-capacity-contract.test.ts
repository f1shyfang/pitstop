import { describe, expect, it } from "vitest";
import {
  advertisingCapacityRequestKey,
  ownAdvertisingCapacityCommand,
  ownAdvertisingCapacityIntent as parseResolvedIntent,
} from "./campaign-capacity-contract";

const ownAdvertisingCapacityIntent = (input: unknown) =>
  parseResolvedIntent(input, "a".repeat(64));

const campaignId = "10000000-0000-4000-8000-000000000001";
const draft = () => ({
  operation: "advertising.campaign.create",
  material: {
    accountId: null,
    planningReference: null,
    planningVersion: null,
    name: " First draft ",
    objective: null,
    budgetMode: null,
    amountMinor: null,
    currency: null,
    startsAt: null,
    endsAt: null,
    displayTimezone: null,
  },
});

describe("original ten-campaign command identity", () => {
  it("owns request material without freezing or retaining the caller object", () => {
    const input = draft();
    const original = ownAdvertisingCapacityIntent(input);
    input.material.name = "Changed during an await";
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(input.material)).toBe(false);
    expect(Object.isFrozen(original.intent)).toBe(true);
    if (original.intent.operation !== "advertising.campaign.create")
      throw new Error("create intent expected");
    expect(Object.isFrozen(original.intent.material)).toBe(true);
    expect(original.intent.material.name).toBe("First draft");
    expect(ownAdvertisingCapacityIntent(input).digest).not.toBe(
      original.digest,
    );
  });

  it("canonicalizes equivalent property order, UUID case and schedule instants", () => {
    const first = draft();
    const material = {
      ...first.material,
      accountId: "ABCDEF00-0000-4000-8000-000000000001",
      startsAt: "2027-01-01T10:00:00+10:00",
    };
    const a = ownAdvertisingCapacityIntent({ ...first, material });
    const b = ownAdvertisingCapacityIntent({
      material: {
        ...material,
        name: "First draft",
        accountId: material.accountId.toLowerCase(),
        startsAt: "2027-01-01T00:00:00.000Z",
      },
      operation: first.operation,
    });
    expect(a.canonical).toBe(b.canonical);
    expect(a.digest).toBe(b.digest);
  });

  it("binds actual archive revision and original intent generation separately", () => {
    const input = {
      operation: "advertising.campaign.archive",
      campaignId,
      expectedRevision: 7,
      expectedIntentGeneration: 2,
    };
    const a = ownAdvertisingCapacityIntent(input);
    expect(
      ownAdvertisingCapacityIntent({ ...input, expectedRevision: 8 }).digest,
    ).not.toBe(a.digest);
    expect(
      ownAdvertisingCapacityIntent({ ...input, expectedIntentGeneration: 3 })
        .digest,
    ).not.toBe(a.digest);
    expect(a.digest).not.toBe(ownAdvertisingCapacityIntent(draft()).digest);
  });

  it.each([
    {
      operation: "advertising.campaign.restore",
      campaignId,
      expectedRevision: 2,
    },
    { ...draft(), capacity: 10 },
    { ...draft(), grantId: campaignId },
    { ...draft(), approved: true },
    {
      operation: "advertising.campaign.archive",
      campaignId,
      expectedRevision: 2,
      expectedIntentGeneration: 1,
      remotePaused: true,
    },
    {
      operation: "advertising.campaign.archive",
      campaignId,
      expectedRevision: 2,
      expectedIntentGeneration: 1,
      terminalReceiptId: campaignId,
    },
    {
      operation: "advertising.campaign.archive",
      campaignId,
      expectedRevision: 0,
      expectedIntentGeneration: 1,
    },
    {
      operation: "advertising.campaign.archive",
      campaignId,
      expectedRevision: 2,
      expectedIntentGeneration: 0,
    },
  ])(
    "rejects authority assertions and unsupported lifecycle commands",
    (input) => {
      expect(() => ownAdvertisingCapacityIntent(input)).toThrow();
    },
  );

  it.each([
    { planningReference: campaignId, planningVersion: null },
    { planningReference: null, planningVersion: "some-current-version" },
    { budgetMode: "daily", amountMinor: null, currency: "USD" },
    { budgetMode: null, amountMinor: "10", currency: "USD" },
    { budgetMode: "daily", amountMinor: "01", currency: "USD" },
  ])("rejects incomplete resolved material", (fields) => {
    const input = draft();
    expect(() =>
      ownAdvertisingCapacityIntent({
        ...input,
        material: { ...input.material, ...fields },
      }),
    ).toThrow();
  });

  it.each(["", "has spaces in key", "a".repeat(129), "\n".repeat(16)])(
    "rejects a non-retainable replay key",
    (key) => expect(() => advertisingCapacityRequestKey.parse(key)).toThrow(),
  );
});

describe("retained user command versus current resolved material", () => {
  it("retains the same request digest when current account-derived material changes", () => {
    const user = ownAdvertisingCapacityCommand({
      operation: "advertising.campaign.create",
      input: { name: "First draft" },
    });
    const a = parseResolvedIntent(draft(), user.digest);
    const b = parseResolvedIntent(
      {
        ...draft(),
        material: { ...draft().material, displayTimezone: "Australia/Sydney" },
      },
      user.digest,
    );
    expect(a.requestDigest).toBe(b.requestDigest);
    expect(a.digest).not.toBe(b.digest);
    expect(user.command.operation).toBe("advertising.campaign.create");
  });
  it("normalizes omitted and explicit null fields before retained-key comparison", () => {
    const a = ownAdvertisingCapacityCommand({
      operation: "advertising.campaign.create",
      input: { name: "First draft" },
    });
    const b = ownAdvertisingCapacityCommand({
      operation: "advertising.campaign.create",
      input: { name: " First draft ", accountId: null, currency: null },
    });
    expect(a.canonical).toBe(b.canonical);
    expect(a.digest).toBe(b.digest);
  });
  it("copies raw command input without retaining mutable caller objects", () => {
    const input = {
      operation: "advertising.campaign.create",
      input: { name: "First draft" },
    };
    const owned = ownAdvertisingCapacityCommand(input);
    input.input.name = "Different";
    expect(Object.isFrozen(input.input)).toBe(false);
    expect(owned.canonical).not.toContain("Different");
    expect(ownAdvertisingCapacityCommand(input).digest).not.toBe(owned.digest);
  });
  it.each([
    { slotApproved: true },
    { material: draft().material },
    { grantId: campaignId },
    { requestDigest: "a".repeat(64) },
  ])("rejects resolved authority fields on the HTTP user command", (fields) => {
    expect(() =>
      ownAdvertisingCapacityCommand({
        operation: "advertising.campaign.create",
        input: { name: "First draft" },
        ...fields,
      }),
    ).toThrow();
  });
});
