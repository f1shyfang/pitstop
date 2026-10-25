import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import {
  createAd,
  createAdSet,
  createCampaign,
  getCampaign,
  listCampaigns,
} from "./repository";
import * as schema from "./schema";
import type { AppTx } from "@/lib/db";

const workspaceId = "00000000-0000-4000-8000-000000000001";

describe("advertising repository on embedded PostgreSQL", () => {
  it("persists and reloads unattached offline drafts without provider config", async () => {
    const client = new PGlite();
    try {
      const migration = await readFile(
        new URL("../../../../drizzle/0008_advertising.sql", import.meta.url),
        "utf8",
      );
      await client.exec(migration);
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
        createAdSet(tx as unknown as AppTx, workspaceId, campaign.id, {
          name: "Adults in New Zealand",
          targeting: { geo_locations: { countries: ["NZ"] } },
          placements: { publisher_platforms: ["facebook"] },
        }),
      );
      const ad = await db.transaction((tx) =>
        createAd(tx as unknown as AppTx, workspaceId, campaign.id, adSet.id, {
          name: "Primary creative",
          message: "See the {{offer}} today",
        }),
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
      const db = drizzle({ client, schema });
      const first = await db.transaction((tx) =>
        createCampaign(tx as unknown as AppTx, workspaceId, { name: "First" }),
      );
      const second = await db.transaction((tx) =>
        createCampaign(tx as unknown as AppTx, workspaceId, { name: "Second" }),
      );
      const adSet = await db.transaction((tx) =>
        createAdSet(tx as unknown as AppTx, workspaceId, first.id, {
          name: "Owned by first",
        }),
      );
      await expect(
        db.transaction((tx) =>
          createAd(tx as unknown as AppTx, workspaceId, second.id, adSet.id, {
            name: "Cross-parent",
          }),
        ),
      ).rejects.toThrow();
    } finally {
      await client.close();
    }
  });
});
