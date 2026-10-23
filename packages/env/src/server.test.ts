import { describe, expect, it } from "vitest";

const originalDatabaseUrl = process.env.DATABASE_URL;
process.env.DATABASE_URL ??= "postgres://user:pass@localhost:5432/app";
const { loadServerEnv } = await import("./server");
if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;

describe("loadServerEnv", () => {
  it("rejects a missing DATABASE_URL", () => {
    expect(() => loadServerEnv({})).toThrow();
  });

  it("rejects a malformed DATABASE_URL", () => {
    expect(() => loadServerEnv({ DATABASE_URL: "not-a-url" })).toThrow();
  });

  it("accepts a PostgreSQL DATABASE_URL", () => {
    expect(
      loadServerEnv({
        DATABASE_URL: "postgres://user:pass@localhost:5432/app",
      }),
    ).toMatchObject({
      DATABASE_URL: "postgres://user:pass@localhost:5432/app",
    });
  });
});
