import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import { applyAdvertisingCancellationColumns } from "@/test/advertising-cancellation-columns";
import { createPerformanceConnectionLookup } from "../application/performance-lookup";
import * as schema from "./schema";
import { advertisingAccounts, advertisingConnections } from "./schema";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";

describe("Advertising Performance connection lookup", () => {
  it("uses the same AppTx and returns a token only for a connected account under the matching service grant", async () => {
    const client = new PGlite();
    try {
      const migration = await readFile(
        new URL("../../../../drizzle/0008_advertising.sql", import.meta.url),
        "utf8",
      );
      await client.exec(migration);
      await applyAdvertisingCancellationColumns(client);
      const db = drizzle({ client, schema });
      const [connection] = await db
        .insert(advertisingConnections)
        .values({
          workspaceId,
          provider: "meta",
          providerSubject: "meta-user-1",
          secretRef: "opaque-ref-1",
          state: "connected",
          revision: 4,
        })
        .returning();
      const [account] = await db
        .insert(advertisingAccounts)
        .values({
          workspaceId,
          connectionId: connection!.id,
          provider: "meta",
          externalAccountId: "act_123456",
          name: "Store",
          currency: "USD",
          minorUnitExponent: 2,
          providerTimezone: "America/New_York",
          capabilities: {},
          state: "connected",
          verifiedAt: new Date("2026-10-25T00:00:00Z"),
        })
        .returning();
      const read = vi.fn(async () => ({
        plaintext: "server-only-access-token",
        expiresAt: new Date("2030-01-01T00:00:00Z"),
      }));
      const lookup = createPerformanceConnectionLookup({ read });
      const context = {
        workspaceId,
        initiatorUserId: actorId,
        role: "owner",
        service: { purpose: "performance.jobs.run" },
      } as unknown as ServiceWorkspaceContext;
      const result = await db.transaction((tx) =>
        lookup.resolve(tx as unknown as AppTx, {
          workspaceId,
          sourceId: account!.id,
          initiatorUserId: actorId,
          serviceContext: context,
        }),
      );
      expect(result).toMatchObject({
        sourceId: account!.id,
        provider: "meta",
        externalAccountId: "act_123456",
        accessToken: "server-only-access-token",
        apiVersion: "v26.0",
        reportingTimeZone: "America/New_York",
        connectionVersion: "4",
      });
      expect(read).toHaveBeenCalledWith({
        workspaceId,
        secretRef: "opaque-ref-1",
        provider: "meta",
        credentialKind: "user_access_token",
        purpose: "performance.jobs.run",
      });
    } finally {
      await client.close();
    }
  });

  it("fails closed before secret access when the binding or service purpose is wrong", async () => {
    const client = new PGlite();
    try {
      const migration = await readFile(
        new URL("../../../../drizzle/0008_advertising.sql", import.meta.url),
        "utf8",
      );
      await client.exec(migration);
      await applyAdvertisingCancellationColumns(client);
      const db = drizzle({ client, schema });
      const read = vi.fn();
      const lookup = createPerformanceConnectionLookup({ read });
      const wrongPurpose = {
        workspaceId,
        initiatorUserId: actorId,
        role: "owner",
        service: { purpose: "advertising.jobs.run" },
      } as unknown as ServiceWorkspaceContext;
      await expect(
        db.transaction((tx) =>
          lookup.resolve(tx as unknown as AppTx, {
            workspaceId,
            sourceId: "00000000-0000-4000-8000-000000000099",
            initiatorUserId: actorId,
            serviceContext: wrongPurpose,
          }),
        ),
      ).rejects.toThrow(/Performance service workspace context/);
      expect(read).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });
});
