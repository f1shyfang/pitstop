import { describe, expect, it } from "vitest";
import { assertExactCatalogProjection } from "./canonical-catalog-binding";

describe("catalog projection binding", () => {
  it("keeps each category and definition significant", () => {
    const reference = {
      application: { tables: [{ name: "accounts", columns: ["id"] }] },
      routines: [{ schema: "public", name: "touch", definition: "BEGIN END" }],
      triggers: [],
      extensionMembership: [],
      supplemental: {
        relations: [{ schema: "public", name: "accounts", owner: "owner" }],
      },
    };
    expect(() =>
      assertExactCatalogProjection(reference, {
        ...reference,
        routines: [
          { ...reference.routines[0], definition: "BEGIN changed END" },
        ],
      }),
    ).toThrow(/differs from the genuine same-prefix reference/);
  });
});
