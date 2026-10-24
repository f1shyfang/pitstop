import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { describe, expect, it } from "vitest";

const connectionString = process.env.TEST_DATABASE_URL;
const verified = process.env.INTELLIGENCE_TEST_DATABASE_CONFIRMED === "1";
const enabled = Boolean(connectionString && verified);
describe.skipIf(!enabled)(
  "intelligence PostgreSQL migration constraints",
  () => {
    it("applies only to an explicitly confirmed disposable target and enforces tenant-keyed constraints", async () => {
      const target = new URL(connectionString!);
      if (
        /neon\.tech$/u.test(target.hostname) ||
        /prod|production|live/iu.test(target.pathname) ||
        target.username === "neondb_owner"
      )
        throw new Error("refusing_production_like_test_database");
      const sql = postgres(connectionString!, { max: 1, prepare: false });
      try {
        const migration = await readFile(
          resolve(
            process.cwd(),
            "src/modules/intelligence/infrastructure/migrations/0004_intelligence.sql",
          ),
          "utf8",
        );
        await sql.unsafe(migration);
        const a = "00000000-0000-4000-8000-000000000001";
        const b = "00000000-0000-4000-8000-000000000002";
        await sql`INSERT INTO intelligence_competitors(workspace_id,name,normalized_website) VALUES (${a},'A','https://example.org')`;
        await sql`INSERT INTO intelligence_competitors(workspace_id,name,normalized_website) VALUES (${b},'A','https://example.org')`;
        await expect(
          sql`INSERT INTO intelligence_competitors(workspace_id,name,normalized_website) VALUES (${a},'B','https://example.org')`,
        ).rejects.toMatchObject({ code: "23505" });
        const rows =
          await sql`SELECT workspace_id FROM intelligence_competitors WHERE workspace_id=${a}`;
        expect(rows).toHaveLength(1);
      } finally {
        await sql.end();
      }
    });
  },
);
