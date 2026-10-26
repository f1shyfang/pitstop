import { describe, expect, it } from "vitest";
import {
  createCanonicalLedgerReaders,
  type LedgerQuery,
} from "./canonical-ledger-reader";

describe("canonical ledger readers", () => {
  it("distinguishes an absent Drizzle namespace without inventing rows", async () => {
    const queries: string[] = [];
    const query: LedgerQuery = async (sql) => {
      queries.push(sql);
      return [];
    };
    const readers = createCanonicalLedgerReaders({ expectedOwner: "owner" });
    const snapshot = await readers.readOriginalLedger(query);
    expect(snapshot.rows).toEqual([]);
    expect(snapshot.schemaSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(queries.length).toBe(4);
  });

  it("holds when an installation namespace has no truthful origin", async () => {
    const query: LedgerQuery = async (sql, parameters) =>
      sql.includes("pg_namespace") && parameters?.[0] === "slowlane_install"
        ? [
            {
              namespace_oid: "42",
              name: "slowlane_install",
              owner_oid: "7",
              owner: "owner",
            },
          ]
        : [];
    const readers = createCanonicalLedgerReaders({ expectedOwner: "owner" });
    await expect(readers.readInstallationLedger(query)).rejects.toThrow(
      /orphaned or only partially bootstrapped/,
    );
  });
});
