import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(
  new URL(
    "../../packages/datasets-infrastructure/package.json",
    import.meta.url,
  ),
);
const { PGlite } = require("@electric-sql/pglite");

test("Supabase corpus schema is repeatable, server-readable and unavailable to browser roles", async () => {
  const pg = new PGlite();
  try {
    await pg.waitReady;
    await pg.exec(
      "CREATE ROLE slowlane_owner; CREATE ROLE anon; CREATE ROLE authenticated;",
    );
    const schema = await readFile(
      new URL("./schema.sql", import.meta.url),
      "utf8",
    );
    await pg.exec(schema);
    await pg.exec(schema);
    const commit = "cfd8cd45039d1f5982cb8af0d7569ffc9b12a414";
    await pg.query(
      "INSERT INTO lyra_import.imports(commit_sha,repository) VALUES($1,'fixture')",
      [commit],
    );
    await pg.query(
      "INSERT INTO lyra_import.files VALUES($1,'data/lyra_posts_training.csv','lyra','posts','base','blob','sha256','[]',1,'fixture CSV')",
      [commit],
    );
    await pg.query(
      "INSERT INTO lyra_import.source_rows VALUES($1,'data/lyra_posts_training.csv',1,$2::jsonb)",
      [
        commit,
        JSON.stringify({
          post_url: "https://www.linkedin.com/posts/fixture",
          post_text: "Private fixture",
        }),
      ],
    );
    const rls = await pg.query(
      "SELECT relname,relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='lyra_import' AND relkind='r'",
    );
    assert.equal(rls.rows.length, 3);
    assert.ok(rls.rows.every((row) => row.relrowsecurity));
    const views = await pg.query(
      "SELECT reloptions FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='lyra_import' AND relkind='v'",
    );
    assert.equal(views.rows.length, 2);
    assert.ok(
      views.rows.every((row) =>
        row.reloptions.includes("security_invoker=true"),
      ),
    );
    await pg.exec("SET ROLE slowlane_owner");
    assert.equal(
      (await pg.query("SELECT post_text FROM lyra_import.posts")).rows[0]
        .post_text,
      "Private fixture",
    );
    await assert.rejects(
      pg.query(
        "INSERT INTO lyra_import.imports(commit_sha,repository) VALUES(repeat('a',40),'forbidden')",
      ),
      /permission denied/,
    );
    await pg.exec("RESET ROLE");
    for (const role of ["anon", "authenticated"]) {
      await pg.exec(`SET ROLE ${role}`);
      await assert.rejects(
        pg.query("SELECT * FROM lyra_import.posts"),
        /permission denied/,
      );
      await pg.exec("RESET ROLE");
    }
  } finally {
    await pg.close();
  }
});
