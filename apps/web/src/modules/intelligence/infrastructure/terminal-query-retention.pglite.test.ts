import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

// Real repository SQL against an isolated minimal storage fixture. Canonical
// Pilot admission, immutable accounting proof and native races belong to C's suite.
const client = new PGlite();
const db = drizzle(client);
const repo = new IntelligenceRepository(async () => {
  throw Error("No owner impersonation");
});
const workspace = randomUUID();
const callbacks = () => ({
  shouldContinue: () => true,
  onCleared: async () => {},
});
beforeAll(async () => {
  await client.exec(`CREATE TABLE identity_workspaces(id uuid PRIMARY KEY);
 CREATE TABLE intelligence_workspace_state(workspace_id uuid PRIMARY KEY);
 CREATE TABLE intelligence_research_jobs(workspace_id uuid,id uuid PRIMARY KEY,accounting_protocol text,state text,finished_at timestamptz,input_refs jsonb,opaque_proof jsonb);`);
});
beforeEach(async () => {
  await client.exec(
    "TRUNCATE intelligence_research_jobs,intelligence_workspace_state,identity_workspaces",
  );
  await client.query("INSERT INTO identity_workspaces VALUES($1)", [workspace]);
  await client.query("INSERT INTO intelligence_workspace_state VALUES($1)", [
    workspace,
  ]);
});
afterAll(() => client.close());
async function seed(
  tx: AppTxExecutor,
  input: { protocol?: string; state?: string; age?: string; refs?: unknown[] },
) {
  const id = randomUUID();
  await tx.execute(
    sql`INSERT INTO intelligence_research_jobs VALUES(${workspace}::uuid,${id}::uuid,${input.protocol ?? "pilot_research_v1"},${input.state ?? "succeeded"},CURRENT_TIMESTAMP-${input.age ?? "24 hours"}::interval,${JSON.stringify(input.refs ?? [{ query: "private search" }])}::jsonb,'{"reservation":"opaque","billingState":"unknown"}'::jsonb)`,
  );
  return id;
}
it("uses exact24h cutoff, clears Pilot and preserves legacy references plus opaque proof", async () => {
  await db.transaction(async (raw) => {
    const tx = raw as unknown as AppTxExecutor;
    const pilot = await seed(tx, {}),
      legacy = await seed(tx, {
        protocol: "legacy",
        refs: [
          { id: "opaque-source", version: 2 },
          { query: "private" },
          { id: "mixed", query: "private", version: 3 },
          {},
        ],
      }),
      young = await seed(tx, { age: "23 hours 59 minutes 59.999999 seconds" }),
      old = await seed(tx, { age: "24 hours 0.000001 seconds" });
    expect(await repo.clearExpiredTerminalQueries(tx, callbacks())).toBe(3);
    const result = await raw.execute(
      sql`SELECT id,input_refs,opaque_proof FROM intelligence_research_jobs ORDER BY id`,
    );
    const byId = new Map(result.rows.map((row) => [row.id, row]));
    expect(byId.get(pilot)?.input_refs).toEqual([]);
    expect(byId.get(old)?.input_refs).toEqual([]);
    expect(byId.get(legacy)?.input_refs).toEqual([
      { id: "opaque-source", version: 2 },
      { id: "mixed", version: 3 },
      {},
    ]);
    expect(byId.get(young)?.input_refs).toEqual([{ query: "private search" }]);
    expect(result.rows.map((row) => row.opaque_proof)).toEqual(
      Array(4).fill({ billingState: "unknown", reservation: "opaque" }),
    );
    expect(await repo.clearExpiredTerminalQueries(tx, callbacks())).toBe(0);
  });
});
it("keeps active jobs intact, bounds each pass at10 and reports eligible remainder", async () => {
  await db.transaction(async (raw) => {
    const tx = raw as unknown as AppTxExecutor;
    for (let index = 0; index < 12; index++)
      await seed(tx, {
        state: ["succeeded", "partial", "failed", "cancelled"][index % 4],
      });
    await seed(tx, { state: "queued" });
    await seed(tx, { state: "running" });
    expect(await repo.clearExpiredTerminalQueries(tx, callbacks())).toBe(10);
    expect(await repo.expiredTerminalQueryCount(tx)).toBe(2);
    expect(await repo.clearExpiredTerminalQueries(tx, callbacks())).toBe(2);
    const active = await raw.execute(
      sql`SELECT input_refs FROM intelligence_research_jobs WHERE state IN ('queued','running')`,
    );
    expect(active.rows.map((row) => row.input_refs)).toEqual([
      [{ query: "private search" }],
      [{ query: "private search" }],
    ]);
  });
});
it("rolls back actual scrubs when same-transaction audit fails, then retries without repeated effects", async () => {
  await db.transaction((tx) => seed(tx as unknown as AppTxExecutor, {}));
  await expect(
    db.transaction((tx) =>
      repo.clearExpiredTerminalQueries(tx as unknown as AppTxExecutor, {
        shouldContinue: () => true,
        onCleared: async () => {
          throw Error("controlled scrub audit failure");
        },
      }),
    ),
  ).rejects.toThrow("controlled scrub audit failure");
  expect(
    (await client.query("SELECT input_refs FROM intelligence_research_jobs"))
      .rows,
  ).toEqual([{ input_refs: [{ query: "private search" }] }]);
  expect(
    await db.transaction((tx) =>
      repo.clearExpiredTerminalQueries(
        tx as unknown as AppTxExecutor,
        callbacks(),
      ),
    ),
  ).toBe(1);
  expect(
    await db.transaction((tx) =>
      repo.clearExpiredTerminalQueries(
        tx as unknown as AppTxExecutor,
        callbacks(),
      ),
    ),
  ).toBe(0);
});
it("performs no work when capability/deadline callback denies before locks", async () => {
  await db.transaction((tx) => seed(tx as unknown as AppTxExecutor, {}));
  expect(
    await db.transaction((tx) =>
      repo.clearExpiredTerminalQueries(tx as unknown as AppTxExecutor, {
        shouldContinue: () => false,
        onCleared: async () => {
          throw Error("Unexpected audit");
        },
      }),
    ),
  ).toBe(0);
  expect(
    await repo.expiredTerminalQueryCount(db as unknown as AppTxExecutor),
  ).toBe(1);
});
