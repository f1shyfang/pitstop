import { beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  insert: vi.fn(),
  current: vi.fn(),
  adset: vi.fn(),
  ad: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("./child-create-receipts", () => ({
  findChildCreateReceipt: mocks.find,
  insertChildCreateReceipt: mocks.insert,
  currentCreatedChild: mocks.current,
}));
vi.mock("./repository", () => ({
  createAdSet: mocks.adset,
  createAd: mocks.ad,
}));
vi.mock("@/lib/audit", () => ({
  appendAuditReturningId: mocks.audit,
  registerAuditActions: vi.fn(),
}));

import { createChildOnce, readChildCreation } from "./child-create";

const workspaceId = "10000000-0000-4000-8000-000000000001",
  actorId = "10000000-0000-4000-8000-000000000002",
  campaignId = "10000000-0000-4000-8000-000000000003",
  childId = "10000000-0000-4000-8000-000000000004",
  setId = "10000000-0000-4000-8000-000000000005";
const ctx = {
    workspaceId,
    actor: { userId: actorId },
    role: "owner",
  } as WorkspaceContext,
  tx = {} as AppTx;
const scope = {
  operation: "adset.create" as const,
  requestKey: "create-key-00000001",
  campaignId,
  adSetId: null,
};
let receipt: Record<string, unknown> | undefined, events: string[];
beforeEach(() => {
  vi.resetAllMocks();
  receipt = undefined;
  events = [];
  mocks.find.mockImplementation(async () => receipt);
  mocks.audit.mockImplementation(async () => {
    events.push("audit");
    return "audit-id";
  });
  mocks.insert.mockImplementation(async (_tx, value) => {
    events.push("receipt");
    receipt = value;
  });
  mocks.adset.mockImplementation(async (_tx, _ws, _c, _rev, _input, before) => {
    events.push("validated");
    await before(childId);
    events.push("insert", "bump");
    return { id: childId, name: "Draft" };
  });
  mocks.current.mockResolvedValue({
    id: childId,
    name: "Edited later",
    archivedAt: new Date(),
  });
});
it("orders validated creation/audit/receipt/child and replays current archived row without effects", async () => {
  const body = { expectedRevision: 1, adSet: { name: "Draft" } };
  const first = await createChildOnce(tx, ctx, scope, body);
  expect(events).toEqual(["validated", "audit", "receipt", "insert", "bump"]);
  expect(first).toMatchObject({
    id: childId,
    replayed: false,
    creationReceipt: {
      childId,
      adSetId: childId,
      campaignRevisionAfterCreate: 2,
    },
  });
  expect(mocks.audit.mock.calls[0][1]).toMatchObject({
    actorKind: "user",
    actorUserId: actorId,
    action: "advertising.adset.created",
    targetType: "ad_set",
    targetId: childId,
    metadata: {},
  });
  expect(receipt).not.toHaveProperty("body");
  expect(receipt?.commandHash).toMatch(/^[0-9a-f]{64}$/);
  events = [];
  const replay = await createChildOnce(tx, ctx, scope, body);
  expect(replay).toMatchObject({
    id: childId,
    name: "Edited later",
    replayed: true,
  });
  expect(replay.creationReceipt).toEqual(first.creationReceipt);
  expect(events).toEqual([]);
  expect(mocks.adset).toHaveBeenCalledTimes(1);
  expect(await readChildCreation(tx, ctx, scope)).toEqual(
    first.creationReceipt,
  );
  expect(mocks.find.mock.calls[0][1]).toMatchObject({
    workspaceId,
    actorId,
    operation: "adset.create",
    requestKey: scope.requestKey,
  });
  await expect(
    createChildOnce(tx, ctx, scope, { ...body, expectedRevision: 2 }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    createChildOnce(tx, ctx, { ...scope, campaignId: setId }, body),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    readChildCreation(tx, ctx, { ...scope, campaignId: setId }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});
it("binds an ad to its exact parent path and original Creative version without revalidating replay", async () => {
  const adScope = { ...scope, operation: "ad.create" as const, adSetId: setId };
  const body = {
    expectedRevision: 4,
    ad: {
      name: "Ad",
      creativeReference: childId,
      creativeVersion: "original-v1",
      message: "",
    },
  };
  mocks.ad.mockImplementation(
    async (_tx, _ws, _c, parent, _rev, input, before) => {
      expect(parent).toBe(setId);
      expect(input).toEqual(body.ad);
      await before(childId);
      return { id: childId, message: "" };
    },
  );
  const first = await createChildOnce(tx, ctx, adScope, body);
  expect(first.creationReceipt).toMatchObject({
    operation: "ad.create",
    adSetId: setId,
    childId,
    campaignRevisionAfterCreate: 5,
  });
  await expect(
    createChildOnce(tx, ctx, { ...adScope, adSetId: campaignId }, body),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    readChildCreation(tx, ctx, { ...adScope, adSetId: campaignId }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await createChildOnce(tx, ctx, adScope, body)).replayed).toBe(true);
  expect(mocks.ad).toHaveBeenCalledTimes(1);
});
it("propagates validation, audit and receipt errors before child effects", async () => {
  mocks.adset.mockRejectedValueOnce(Error("source denied"));
  await expect(
    createChildOnce(tx, ctx, scope, {
      expectedRevision: 1,
      adSet: { name: "Draft" },
    }),
  ).rejects.toThrow("source denied");
  expect(mocks.audit).not.toHaveBeenCalled();
  mocks.audit.mockRejectedValueOnce(Error("audit failed"));
  await expect(
    createChildOnce(tx, ctx, scope, {
      expectedRevision: 1,
      adSet: { name: "Draft" },
    }),
  ).rejects.toThrow("audit failed");
  expect(mocks.insert).not.toHaveBeenCalled();
  mocks.insert.mockRejectedValueOnce(Error("receipt failed"));
  await expect(
    createChildOnce(tx, ctx, scope, {
      expectedRevision: 1,
      adSet: { name: "Draft" },
    }),
  ).rejects.toThrow("receipt failed");
  expect(events).not.toContain("insert");
  receipt = undefined;
  await expect(readChildCreation(tx, ctx, scope)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
it("owns the original body and path while an existing-receipt lookup is held", async () => {
  let release!: (value: undefined) => void;
  mocks.find.mockReturnValueOnce(
    new Promise<undefined>((resolve) => {
      release = resolve;
    }),
  );
  const requested = { ...scope };
  const body = { expectedRevision: 1, adSet: { name: "Original" } };
  const pending = createChildOnce(tx, ctx, requested, body);
  body.adSet.name = "Later mutation";
  body.expectedRevision = 2;
  requested.campaignId = setId;
  release(undefined);
  await pending;
  expect(mocks.adset.mock.calls[0].slice(1, 5)).toEqual([
    workspaceId,
    campaignId,
    1,
    { name: "Original" },
  ]);
  expect(receipt).toMatchObject({
    campaignId,
    expectedRevision: 1,
    campaignRevisionAfterCreate: 2,
  });
});
