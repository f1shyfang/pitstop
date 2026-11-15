import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import type { AppTx } from "@/lib/db";
import { applyAdvertisingCancellationColumns } from "@/test/advertising-cancellation-columns";
import { AdvertisingValidationError } from "../domain/advertising";
import {
  archiveCampaign,
  createAd,
  createAdSet,
  createCampaign,
  getCampaign,
  listCampaigns,
  updateAd,
  updateAdSet,
  updateCampaign,
} from "./repository";
import * as schema from "./schema";
import { advertisingAccounts, advertisingConnections } from "./schema";

const workspaceId = "00000000-0000-4000-8000-000000000001";

describe("advertising repository on embedded PostgreSQL", () => {
  it("saves and edits an explicit offline budget before a verified account exists", async () => {
    const client = new PGlite();
    try {
      const migration = await readFile(
        new URL("../../../../drizzle/0008_advertising.sql", import.meta.url),
        "utf8",
      );
      await client.exec(migration);
      await applyAdvertisingCancellationColumns(client);
      const db = drizzle({ client, schema });
      const campaign = await db.transaction((tx) =>
        createCampaign(tx as unknown as AppTx, workspaceId, {
          name: "Unattached budget",
          budgetMode: "daily",
          amount: "12.34",
          currency: "USD",
        }),
      );
      expect(campaign.amountMinor).toBe(BigInt("1234"));
      expect(campaign.currency).toBe("USD");
      const renamed = await db.transaction((tx) =>
        updateCampaign(tx as unknown as AppTx, workspaceId, campaign.id, 1, {
          name: "Renamed budget",
        }),
      );
      expect(renamed.amountMinor).toBe(BigInt("1234"));
      expect(renamed.currency).toBe("USD");
      const budget = await db.transaction((tx) =>
        updateCampaign(tx as unknown as AppTx, workspaceId, campaign.id, 2, {
          amount: "8.99",
          budgetMode: "lifetime",
        }),
      );
      expect(budget.amountMinor).toBe(BigInt("899"));
      expect(budget.budgetMode).toBe("lifetime");
      await expect(
        db.transaction((tx) =>
          createCampaign(tx as unknown as AppTx, workspaceId, {
            name: "Unknown currency",
            budgetMode: "daily",
            amount: "1.00",
            currency: "ZZZ",
          }),
        ),
      ).rejects.toBeInstanceOf(AdvertisingValidationError);
    } finally {
      await client.close();
    }
  });

  it("persists and reloads unattached offline drafts without provider config", async () => {
    const client = new PGlite();
    try {
      const migration = await readFile(
        new URL("../../../../drizzle/0008_advertising.sql", import.meta.url),
        "utf8",
      );
      await client.exec(migration);
      await applyAdvertisingCancellationColumns(client);
      const db = drizzle({ client, schema });
      const campaign = await db.transaction((tx) =>
        createCampaign(tx as unknown as AppTx, workspaceId, {
          name: "  Offline spring campaign  ",
        }),
      );
      expect(campaign.name).toBe("Offline spring campaign");
      expect(campaign.accountId).toBeNull();
      expect(campaign.amountMinor).toBeNull();

      const adSet = await db.transaction((tx) =>
        createAdSet(tx as unknown as AppTx, workspaceId, campaign.id, 1, {
          name: "Adults in New Zealand",
          targeting: { geo_locations: { countries: ["NZ"] } },
          placements: { publisher_platforms: ["facebook"] },
        }),
      );
      const ad = await db.transaction((tx) =>
        createAd(
          tx as unknown as AppTx,
          workspaceId,
          campaign.id,
          adSet.id,
          2,
          {
            name: "Primary creative",
            message: "See the {{offer}} today",
          },
        ),
      );
      const detail = await db.transaction((tx) =>
        getCampaign(tx as unknown as AppTx, workspaceId, campaign.id),
      );
      const list = await db.transaction((tx) =>
        listCampaigns(tx as unknown as AppTx, workspaceId),
      );
      expect(detail.adSets[0]?.ads[0]?.id).toBe(ad.id);
      expect(detail.adSets[0]?.ads[0]?.message).toBe("See the {{offer}} today");
      expect(list).toHaveLength(1);
      expect(detail.revision).toBe(3);
    } finally {
      await client.close();
    }
  });

  it("rejects combining a child from another workspace/campaign", async () => {
    const client = new PGlite();
    try {
      const migration = await readFile(
        new URL("../../../../drizzle/0008_advertising.sql", import.meta.url),
        "utf8",
      );
      await client.exec(migration);
      await applyAdvertisingCancellationColumns(client);
      const db = drizzle({ client, schema });
      const first = await db.transaction((tx) =>
        createCampaign(tx as unknown as AppTx, workspaceId, { name: "First" }),
      );
      const second = await db.transaction((tx) =>
        createCampaign(tx as unknown as AppTx, workspaceId, { name: "Second" }),
      );
      const adSet = await db.transaction((tx) =>
        createAdSet(tx as unknown as AppTx, workspaceId, first.id, 1, {
          name: "Owned by first",
        }),
      );
      await expect(
        db.transaction((tx) =>
          createAd(
            tx as unknown as AppTx,
            workspaceId,
            second.id,
            adSet.id,
            1,
            {
              name: "Cross-parent",
            },
          ),
        ),
      ).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  it("increments revision on edits and archives without deleting child history", async () => {
    const client = new PGlite();
    try {
      const migration = await readFile(
        new URL("../../../../drizzle/0008_advertising.sql", import.meta.url),
        "utf8",
      );
      await client.exec(migration);
      await applyAdvertisingCancellationColumns(client);
      const db = drizzle({ client, schema });
      const campaign = await db.transaction((tx) =>
        createCampaign(tx as unknown as AppTx, workspaceId, {
          name: "Keep history",
        }),
      );
      const set = await db.transaction((tx) =>
        createAdSet(tx as unknown as AppTx, workspaceId, campaign.id, 1, {
          name: "Set",
        }),
      );
      const ad = await db.transaction((tx) =>
        createAd(tx as unknown as AppTx, workspaceId, campaign.id, set.id, 2, {
          name: "Ad",
        }),
      );
      await db.transaction((tx) =>
        updateAdSet(
          tx as unknown as AppTx,
          workspaceId,
          campaign.id,
          3,
          set.id,
          {
            name: "Set updated",
            targeting: {},
            placements: {},
            startsAt: null,
            endsAt: null,
          },
        ),
      );
      await db.transaction((tx) =>
        updateAd(
          tx as unknown as AppTx,
          workspaceId,
          campaign.id,
          set.id,
          ad.id,
          4,
          {
            name: "Ad updated",
            creativeReference: null,
            creativeVersion: null,
            providerImageHash: null,
            pageId: null,
            message: "Updated copy",
            destinationUrl: null,
          },
        ),
      );
      const updated = await db.transaction((tx) =>
        updateCampaign(tx as unknown as AppTx, workspaceId, campaign.id, 5, {
          name: "Keep history updated",
          objective: null,
          accountId: null,
          budgetMode: null,
          amount: null,
          currency: null,
          startsAt: null,
          endsAt: null,
          timezone: null,
        }),
      );
      const archived = await db.transaction((tx) =>
        archiveCampaign(tx as unknown as AppTx, workspaceId, campaign.id, 6),
      );
      const detail = await db.transaction((tx) =>
        getCampaign(tx as unknown as AppTx, workspaceId, campaign.id),
      );
      expect(updated.revision).toBe(6);
      expect(archived.lifecycle).toBe("archived");
      expect(archived.revision).toBe(7);
      expect(detail.adSets).toHaveLength(1);
      expect(detail.adSets[0]?.ads).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("allows editing and detaching an old disconnected account without reopening dispatch", async () => {
    const client = new PGlite();
    try {
      const migration = await readFile(
        new URL("../../../../drizzle/0008_advertising.sql", import.meta.url),
        "utf8",
      );
      await client.exec(migration);
      await applyAdvertisingCancellationColumns(client);
      const db = drizzle({ client, schema });
      const connectionId = "00000000-0000-4000-8000-000000000010";
      const accountId = "00000000-0000-4000-8000-000000000011";
      await db.insert(advertisingConnections).values({
        id: connectionId,
        workspaceId,
        provider: "meta",
        providerSubject: "offline-test",
        state: "connected",
      });
      await db.insert(advertisingAccounts).values({
        id: accountId,
        workspaceId,
        connectionId,
        provider: "meta",
        externalAccountId: "act_900001",
        name: "Test account",
        currency: "USD",
        minorUnitExponent: 2,
        providerTimezone: "UTC",
        capabilities: {},
        state: "connected",
        verifiedAt: new Date("2030-01-01T00:00:00.000Z"),
      });
      const campaign = await db.transaction((tx) =>
        createCampaign(tx as unknown as AppTx, workspaceId, {
          name: "Old account",
        }),
      );
      const attached = await db.transaction((tx) =>
        updateCampaign(tx as unknown as AppTx, workspaceId, campaign.id, 1, {
          accountId,
        }),
      );
      await db
        .update(advertisingAccounts)
        .set({ state: "disconnected" })
        .where(eq(advertisingAccounts.id, accountId));
      const renamed = await db.transaction((tx) =>
        updateCampaign(tx as unknown as AppTx, workspaceId, campaign.id, 2, {
          name: "Renamed locally",
        }),
      );
      const detached = await db.transaction((tx) =>
        updateCampaign(tx as unknown as AppTx, workspaceId, campaign.id, 3, {
          accountId: null,
        }),
      );
      expect(attached.accountId).toBe(accountId);
      expect(renamed.name).toBe("Renamed locally");
      expect(renamed.accountId).toBe(accountId);
      expect(detached.accountId).toBeNull();
    } finally {
      await client.close();
    }
  });
});
