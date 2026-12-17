import { beforeEach, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";

const asset = vi.hoisted(() => ({ ready: vi.fn() }));
vi.mock("@/modules/creative/infrastructure/creative-asset", () => ({
  CreativeAssetUnavailableError: class extends Error {},
  createCreativeAssetPort: () => ({ withReadyAssets: asset.ready }),
}));

import { createAd, createAdSet } from "./repository";
import { advertisingAdSets, advertisingCampaigns } from "./schema";

const workspace = "10000000-0000-4000-8000-000000000001",
  campaign = "10000000-0000-4000-8000-000000000002",
  set = "10000000-0000-4000-8000-000000000003";
let events: string[], revision: number, lifecycle: string, failInsert: boolean;
function transaction(): AppTx {
  return {
    execute: async () => {
      events.push("lock");
      return [];
    },
    select: (selection?: Record<string, unknown>) => ({
      from: (table: unknown) => ({
        where: () => {
          const rows =
            table === advertisingCampaigns
              ? [
                  {
                    id: campaign,
                    revision,
                    lifecycle,
                    cancellationState: "none",
                  },
                ]
              : selection?.count
                ? [{ count: 0 }]
                : table === advertisingAdSets && selection?.archivedAt
                  ? [{ id: set, archivedAt: null }]
                  : [];
          return Object.assign(Promise.resolve(rows), {
            limit: async () => rows,
          });
        },
      }),
    }),
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        returning: async () => {
          events.push("child");
          if (failInsert) throw Error("insert failure");
          return [{ ...values, id: values.id ?? set }];
        },
      }),
    }),
    update: (table: unknown) => ({
      set: () => ({
        where: async () => {
          events.push(table === advertisingCampaigns ? "bump" : "invalidate");
        },
      }),
    }),
  } as unknown as AppTx;
}
beforeEach(() => {
  events = [];
  revision = 1;
  lifecycle = "draft";
  failInsert = false;
  asset.ready.mockReset();
  asset.ready.mockImplementation(async (_tx, _requests, write) => {
    events.push("asset");
    return write([{ version: "v1" }]);
  });
});
it("calls the optional birth hook after validation but before real repository set insert and bump", async () => {
  let id = "";
  const row = await createAdSet(
    transaction(),
    workspace,
    campaign,
    1,
    { name: " Set " },
    async (child) => {
      id = child;
      events.push("receipt");
    },
  );
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(row.id).toBe(id);
  expect(events).toEqual(["lock", "receipt", "child", "bump", "invalidate"]);
  const hook = vi.fn();
  await expect(
    createAdSet(transaction(), workspace, campaign, 9, { name: "Stale" }, hook),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(hook).not.toHaveBeenCalled();
  lifecycle = "archived";
  await expect(
    createAdSet(
      transaction(),
      workspace,
      campaign,
      1,
      { name: "Archived" },
      hook,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(hook).not.toHaveBeenCalled();
});
it("validates exact Creative before ad receipt and preserves the independent keyless incomplete-ad path", async () => {
  const row = await createAd(
    transaction(),
    workspace,
    campaign,
    set,
    1,
    { name: "Ad", creativeReference: set, creativeVersion: "v1" },
    async () => {
      events.push("receipt");
    },
  );
  expect(row.creativeVersion).toBe("v1");
  expect(events).toEqual([
    "lock",
    "asset",
    "receipt",
    "child",
    "bump",
    "invalidate",
  ]);
  expect(asset.ready.mock.calls[0][1][0]).toMatchObject({
    assetId: set,
    expectedVersion: "v1",
    usage: "advertising",
  });
  events = [];
  asset.ready.mockRejectedValueOnce(Error("source unavailable"));
  const hook = vi.fn();
  await expect(
    createAd(
      transaction(),
      workspace,
      campaign,
      set,
      1,
      { name: "Ad", creativeReference: set, creativeVersion: "v1" },
      hook,
    ),
  ).rejects.toThrow("source unavailable");
  expect(hook).not.toHaveBeenCalled();
  expect(events).toEqual(["lock"]);
  events = [];
  const incomplete = await createAd(
    transaction(),
    workspace,
    campaign,
    set,
    1,
    { name: "No image" },
  );
  expect(incomplete.creativeVersion).toBeNull();
  expect(events).toEqual(["lock", "child", "bump", "invalidate"]);
});
it("propagates hook/insert failures and never bumps on a partial attempt", async () => {
  await expect(
    createAdSet(
      transaction(),
      workspace,
      campaign,
      1,
      { name: "Set" },
      async () => {
        throw Error("receipt failure");
      },
    ),
  ).rejects.toThrow("receipt failure");
  expect(events).toEqual(["lock"]);
  events = [];
  failInsert = true;
  await expect(
    createAdSet(
      transaction(),
      workspace,
      campaign,
      1,
      { name: "Set" },
      async () => {
        events.push("receipt");
      },
    ),
  ).rejects.toThrow("insert failure");
  expect(events).toEqual(["lock", "receipt", "child"]);
});
