import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";

const migrationsFolder = fileURLToPath(
  new URL("../../../drizzle/", import.meta.url),
);
const journal = JSON.parse(
  readFileSync(`${migrationsFolder}/meta/_journal.json`, "utf8"),
) as {
  entries: Array<{ tag: string; when: number }>;
};

async function expectDomains(database: PGlite) {
  const { rows } = await database.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname = 'public'",
  );
  expect(rows.map((row) => row.tablename)).toEqual(
    expect.arrayContaining([
      "users",
      "dataset_workspaces",
      "identity_workspaces",
      "identity_dataset_bindings",
      "chat_conversations",
      "brand_profiles",
      "intelligence_audiences",
      "planning_campaigns",
      "creative_jobs",
      "publishing_accounts",
      "advertising_campaigns",
      "performance_sources",
      "billing_accounts",
      "provisioning_orders",
    ]),
  );
}

describe("reconciled migration history", () => {
  it("creates every domain from a fresh database and safely reruns", async () => {
    const database = new PGlite({ extensions: { vector } });
    try {
      await migrate(drizzle(database), { migrationsFolder });
      await expectDomains(database);
      await migrate(drizzle(database), { migrationsFolder });
      const result = await database.query(
        "select * from drizzle.__drizzle_migrations",
      );
      expect(result.rows).toHaveLength(journal.entries.length);
    } finally {
      await database.close();
    }
  }, 30_000);

  it("upgrades main's applied history without recreating its tables or losing chats", async () => {
    const database = new PGlite({ extensions: { vector } });
    try {
      for (const entry of journal.entries.slice(0, 6)) {
        await database.exec(
          readFileSync(`${migrationsFolder}/${entry.tag}.sql`, "utf8"),
        );
      }
      await database.exec(`
        create schema drizzle;
        create table drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint);
        insert into drizzle.__drizzle_migrations (hash, created_at) values ('main-checkpoint', ${journal.entries[5].when});
        insert into chat_conversations (id, owner_id, workspace, title)
          values ('10000000-0000-4000-8000-000000000001', 'owner', 'workspace', 'Keep this conversation');
      `);
      await migrate(drizzle(database), { migrationsFolder });
      await expectDomains(database);
      const { rows } = await database.query<{ title: string }>(
        "select title from chat_conversations",
      );
      expect(rows).toEqual([{ title: "Keep this conversation" }]);
    } finally {
      await database.close();
    }
  }, 30_000);
});
