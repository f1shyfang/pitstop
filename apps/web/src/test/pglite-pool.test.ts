import { afterEach, describe, expect, it } from "vitest";
import { PgliteTestPool } from "./pglite-pool";

const pools: PgliteTestPool[] = [];
afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
});

function pool() {
  const value = new PgliteTestPool();
  pools.push(value);
  return value;
}

describe("reusable embedded PostgreSQL fixtures", () => {
  it("removes rows, sequences, functions, triggers, and session settings before reuse", async () => {
    const databases = pool();
    const first = await databases.acquire();
    await first.exec(`
      CREATE TABLE probe(id serial PRIMARY KEY, name text NOT NULL UNIQUE);
      INSERT INTO probe(name) VALUES ('previous test');
      CREATE FUNCTION reject_probe() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'previous trigger'; END
      $$;
      CREATE TRIGGER reject_probe BEFORE INSERT ON probe FOR EACH ROW EXECUTE FUNCTION reject_probe();
      CREATE TEMP TABLE scratch(value text);
      SET statement_timeout = '5s';
    `);
    databases.releaseAll();

    const next = await databases.acquire();
    expect(next).toBe(first);
    expect(
      (await next.query("SELECT to_regclass('public.probe') AS name")).rows,
    ).toEqual([{ name: null }]);
    expect(
      (
        await next.query(
          "SELECT to_regprocedure('public.reject_probe()') AS name",
        )
      ).rows,
    ).toEqual([{ name: null }]);
    expect((await next.query("SHOW statement_timeout")).rows).toEqual([
      { statement_timeout: "0" },
    ]);
    expect(
      (await next.query("SELECT to_regclass('pg_temp.scratch') AS name")).rows,
    ).toEqual([{ name: null }]);
    await next.exec(
      "CREATE TABLE probe(id serial PRIMARY KEY, name text NOT NULL UNIQUE)",
    );
    expect(
      (
        await next.query(
          "INSERT INTO probe(name) VALUES ('previous test') RETURNING id",
        )
      ).rows,
    ).toEqual([{ id: 1 }]);
  });

  it("keeps simultaneously acquired fixtures independent", async () => {
    const databases = pool();
    const [first, second] = await Promise.all([
      databases.acquire(),
      databases.acquire(),
    ]);
    expect(first).not.toBe(second);
    await first.exec(
      "CREATE TABLE probe(value text); INSERT INTO probe VALUES ('first')",
    );
    await second.exec(
      "CREATE TABLE probe(value text); INSERT INTO probe VALUES ('second')",
    );
    databases.release(first);
    const reused = await databases.acquire();
    await reused.exec(
      "CREATE TABLE probe(value text); INSERT INTO probe VALUES ('reused')",
    );
    expect((await second.query("SELECT value FROM probe")).rows).toEqual([
      { value: "second" },
    ]);
    expect((await reused.query("SELECT value FROM probe")).rows).toEqual([
      { value: "reused" },
    ]);
  });

  it("closes both leased and released engines at suite teardown", async () => {
    const databases = pool();
    const leased = await databases.acquire();
    const released = await databases.acquire();
    databases.release(released);
    await databases.close();
    expect(leased.closed).toBe(true);
    expect(released.closed).toBe(true);
    await expect(databases.acquire()).rejects.toThrow("pool is closed");
  });

  it("discards an aborted transaction before reinitializing a fixture", async () => {
    const databases = pool();
    const first = await databases.acquire();
    await expect(
      first.exec("BEGIN; CREATE TABLE probe(id integer); SELECT 1 / 0"),
    ).rejects.toThrow("division by zero");
    databases.release(first);
    const next = await databases.acquire();
    expect(
      (await next.query("SELECT to_regclass('public.probe') AS name")).rows,
    ).toEqual([{ name: null }]);
    await next.exec(
      "CREATE TABLE probe(id integer); INSERT INTO probe VALUES (1)",
    );
    expect((await next.query("SELECT id FROM probe")).rows).toEqual([
      { id: 1 },
    ]);
  });
});
