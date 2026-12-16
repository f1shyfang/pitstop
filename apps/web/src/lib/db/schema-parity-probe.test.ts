import { describe, expect, it } from "vitest";
import {
  compareParityCatalogs,
  isPhysicalColumnOrderDifference,
  normalizeParityNamespace,
  reparseParityExpressions,
} from "./schema-parity-probe";

describe("native catalog parity comparison", () => {
  it("refuses expression writes outside an owned random model namespace", async () => {
    await expect(
      reparseParityExpressions({} as never, "public", {}, {}),
    ).rejects.toThrow("unowned expression namespace");
    await expect(
      reparseParityExpressions({} as never, "parity_model_existing", {}, {}),
    ).rejects.toThrow("unowned expression namespace");
  });
  it("reports omitted columns and model-only declarations", () => {
    expect(
      compareParityCatalogs(
        {
          columns: [
            {
              table_name: "receipts",
              name: "received_at",
              type: "timestamp with time zone",
            },
          ],
        },
        {
          columns: [
            {
              table_name: "receipts",
              name: "created_at",
              type: "timestamp with time zone",
            },
          ],
        },
      ),
    ).toHaveLength(2);
  });

  it("preserves FK pairings, actions, constraint kinds and index predicates", () => {
    for (const field of ["definition", "kind", "constraint_name"]) {
      const canonical = {
        table_name: "rows",
        name: "tenant_fk",
        [field]: "canonical",
      };
      const model = { ...canonical, [field]: "different" };
      expect(
        compareParityCatalogs(
          { constraints: [canonical] },
          { constraints: [model] },
        ),
      ).toHaveLength(1);
    }
  });

  it("retains column order and enum label order as observed differences", () => {
    expect(
      compareParityCatalogs(
        {
          columns: [{ table_name: "rows", name: "id", ordinal: 1 }],
          enums: [{ name: "status", labels: ["ready", "done"] }],
        },
        {
          columns: [{ table_name: "rows", name: "id", ordinal: 2 }],
          enums: [{ name: "status", labels: ["done", "ready"] }],
        },
      ),
    ).toHaveLength(2);
  });

  it("classifies only physical column order separately from semantic changes", () => {
    const canonical = {
      table_name: "rows",
      name: "id",
      ordinal: 1,
      not_null: true,
    };
    expect(
      isPhysicalColumnOrderDifference({
        category: "columns",
        key: "id",
        canonical,
        model: { ...canonical, ordinal: 2 },
      }),
    ).toBe(true);
    expect(
      isPhysicalColumnOrderDifference({
        category: "columns",
        key: "id",
        canonical,
        model: { ...canonical, ordinal: 2, not_null: false },
      }),
    ).toBe(false);
    expect(
      isPhysicalColumnOrderDifference({
        category: "columns",
        key: "id",
        canonical,
        model: null,
      }),
    ).toBe(false);
  });

  it("normalizes only the allocated namespace, retaining casts, expressions and names", () => {
    expect(
      normalizeParityNamespace(
        {
          definition: 'FOREIGN KEY (id) REFERENCES "parity_owned".rows(id)',
          check: "x::bigint >= 0",
          name: "tenant_fk",
        },
        "parity_owned",
      ),
    ).toEqual({
      definition: 'FOREIGN KEY (id) REFERENCES "public".rows(id)',
      check: "x::bigint >= 0",
      name: "tenant_fk",
    });
  });

  it("rejects duplicate or unhandled identities instead of dropping evidence", () => {
    const column = { table_name: "rows", name: "id" };
    expect(() =>
      compareParityCatalogs({ columns: [column, column] }, {}),
    ).toThrow("duplicate canonical");
    expect(() =>
      compareParityCatalogs({ unknown: [{ opaque: true }] }, {}),
    ).toThrow("unhandled unknown identity");
    expect(
      compareParityCatalogs({ unknown: [{ name: "new object" }] }, {}),
    ).toHaveLength(1);
  });
});
