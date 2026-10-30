import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { describe, expect, it } from "vitest";

describe("Identity integration upgrade on PGlite (supplemental)", () => {
  it("preserves published Dataset tables and legacy users through the full ordered migration chain", async () => {
    const pg = new PGlite({ extensions: { vector } });
    try {
      const read = (name: string) =>
        readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
          "utf8",
        );
      await pg.exec(await read("0000_create_users.sql"));
      await pg.exec(await read("0001_sudden_salo.sql"));
      await pg.exec(await read("0002_wakeful_mongu.sql"));
      const legacy = "10000000-0000-4000-8000-000000000010",
        dataset = "20000000-0000-4000-8000-000000000010";
      await pg.query(
        "INSERT INTO users(id,email) VALUES($1,'legacy@example.test')",
        [legacy],
      );
      await pg.query(
        "INSERT INTO dataset_workspaces(id,name) VALUES($1,'Existing dataset')",
        [dataset],
      );
      await pg.query(
        "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,'user_existing','administrator')",
        [dataset],
      );
      await pg.exec(await read("0003_identity_foundation.sql"));
      await pg.exec(await read("0004_identity_dataset_bridge.sql"));
      await pg.exec(await read("0005_chat_history.sql"));
      expect(
        (
          await pg.query(
            "SELECT id,email,clerk_user_id FROM users WHERE id=$1",
            [legacy],
          )
        ).rows,
      ).toEqual([
        { id: legacy, email: "legacy@example.test", clerk_user_id: null },
      ]);
      expect(
        (
          await pg.query(
            "SELECT user_id,role FROM dataset_memberships WHERE workspace_id=$1",
            [dataset],
          )
        ).rows,
      ).toEqual([{ user_id: "user_existing", role: "administrator" }]);
      expect(
        (
          await pg.query(
            "SELECT count(*)::int AS n FROM identity_dataset_bindings",
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
      expect(
        (
          await pg.query(
            "SELECT condeferrable,condeferred FROM pg_constraint WHERE conname='identity_workspaces_owner_membership_fk'",
          )
        ).rows,
      ).toEqual([{ condeferrable: true, condeferred: true }]);
      await expect(
        pg.query(
          "INSERT INTO identity_workspaces(name,owner_user_id) VALUES('No membership',$1)",
          [legacy],
        ),
      ).rejects.toThrow();
    } finally {
      await pg.close();
    }
  }, 30000);
});
