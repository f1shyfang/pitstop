import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

const migrationPath = fileURLToPath(
  new URL(
    "../../../../drizzle/0016_publishing_review_authors.sql",
    import.meta.url,
  ),
);
const openDatabases: PGlite[] = [];

afterEach(async () => {
  await Promise.all(
    openDatabases.splice(0).map((database) => database.close()),
  );
});

describe("publishing review author migration 0016 in a minimal DDL fixture", () => {
  it("backfills revision one and preserves nullable later revisions", async () => {
    const database = new PGlite();
    openDatabases.push(database);
    await database.exec(`
      CREATE TABLE identity_workspaces (id uuid PRIMARY KEY);
      CREATE TABLE users (id uuid PRIMARY KEY);
      INSERT INTO identity_workspaces (id) VALUES
        ('10000000-0000-4000-8000-000000000001'),
        ('10000000-0000-4000-8000-000000000002');
      CREATE TABLE publishing_placements (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES identity_workspaces(id),
        created_by uuid NOT NULL REFERENCES users(id),
        UNIQUE (workspace_id, id)
      );
      CREATE TABLE publishing_placement_snapshots (
        workspace_id uuid NOT NULL REFERENCES identity_workspaces(id),
        placement_id uuid NOT NULL,
        revision integer NOT NULL,
        PRIMARY KEY (workspace_id, placement_id, revision),
        FOREIGN KEY (workspace_id, placement_id)
          REFERENCES publishing_placements(workspace_id, id)
      );
      INSERT INTO users (id) VALUES
        ('00000000-0000-4000-8000-000000000001'),
        ('00000000-0000-4000-8000-000000000002');
      INSERT INTO publishing_placements (workspace_id, id, created_by) VALUES
        ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
        ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002');
      INSERT INTO publishing_placement_snapshots (workspace_id, placement_id, revision) VALUES
        ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 1),
        ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 2),
        ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 1);
    `);
    await database.exec(await readFile(migrationPath, "utf8"));

    const backfilled = await database.query<{
      workspace_id: string;
      revision: number;
      review_author_user_id: string | null;
    }>(`
      SELECT workspace_id, revision, review_author_user_id
      FROM publishing_placement_snapshots
      ORDER BY workspace_id, revision
    `);
    expect(backfilled.rows).toEqual([
      {
        workspace_id: "10000000-0000-4000-8000-000000000001",
        revision: 1,
        review_author_user_id: "00000000-0000-4000-8000-000000000001",
      },
      {
        workspace_id: "10000000-0000-4000-8000-000000000001",
        revision: 2,
        review_author_user_id: null,
      },
      {
        workspace_id: "10000000-0000-4000-8000-000000000002",
        revision: 1,
        review_author_user_id: "00000000-0000-4000-8000-000000000002",
      },
    ]);

    await database.exec(`
      INSERT INTO publishing_placement_snapshots (workspace_id, placement_id, revision)
      VALUES ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 3);
    `);
    const legacyNull = await database.query<{
      review_author_user_id: string | null;
    }>(`
      SELECT review_author_user_id FROM publishing_placement_snapshots
      WHERE workspace_id='10000000-0000-4000-8000-000000000001'
        AND placement_id='20000000-0000-4000-8000-000000000001' AND revision=3
    `);
    expect(legacyNull.rows).toEqual([{ review_author_user_id: null }]);

    await expect(
      database.exec(`
        INSERT INTO publishing_placement_snapshots (workspace_id, placement_id, revision)
        VALUES (
          '10000000-0000-4000-8000-000000000002',
          '20000000-0000-4000-8000-000000000001',
          3
        );
      `),
    ).rejects.toThrow();

    await expect(
      database.exec(`
        INSERT INTO publishing_placement_snapshots
          (workspace_id, placement_id, revision, review_author_user_id)
        VALUES (
          '10000000-0000-4000-8000-000000000001',
          '20000000-0000-4000-8000-000000000001',
          4,
          '00000000-0000-4000-8000-000000000099'
        );
      `),
    ).rejects.toThrow();
  });
});
