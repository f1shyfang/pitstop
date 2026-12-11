import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

// Deliberately only the queue selection/failure metadata seam. Actual0044
// coordinator/receipt/use effects are covered by the canonical native suite.
const client = new PGlite();
const db = drizzle(client);
const executor = db as unknown as AppTxExecutor;
const repository = new IntelligenceRepository(async () => {
  throw Error("Unexpected owner transaction");
});
const workspace = randomUUID();
beforeAll(async () => {
  await client.exec(`CREATE TABLE identity_workspaces(id uuid PRIMARY KEY,owner_user_id uuid);
    CREATE TABLE intelligence_workspace_state(workspace_id uuid PRIMARY KEY);
    CREATE TABLE intelligence_invalidation_outbox(id uuid PRIMARY KEY,workspace_id uuid,generation integer,event_type text,evidence_id uuid,insight_id uuid,destination text,acknowledged_at timestamptz,attempts integer NOT NULL DEFAULT 0,safe_error varchar(64),created_at timestamptz NOT NULL DEFAULT now());`);
  await client.query("INSERT INTO identity_workspaces VALUES($1,$2)", [
    workspace,
    randomUUID(),
  ]);
  await client.query("INSERT INTO intelligence_workspace_state VALUES($1)", [
    workspace,
  ]);
});
afterAll(() => client.close());
it("selects supported destination before LIMIT and fairly passes an older failed Planning event", async () => {
  const unsupported = randomUUID(),
    ambiguous = randomUUID(),
    supported = randomUUID();
  for (const [id, destination, age] of [
    [unsupported, "unsupported", 3],
    [ambiguous, "planning", 2],
    [supported, "planning", 1],
  ] as const)
    await client.query(
      "INSERT INTO intelligence_invalidation_outbox(id,workspace_id,generation,event_type,destination,created_at) VALUES($1,$2,1,'redacted',$3,now()-$4::int*interval '1 day')",
      [id, workspace, destination, age],
    );
  expect(
    (await repository.pendingInvalidations(executor, 1)).map((row) => row.id),
  ).toEqual([ambiguous]);
  await repository.recordPlanningInvalidationFailure(
    executor,
    workspace,
    ambiguous,
  );
  expect(
    (await repository.pendingInvalidations(executor, 1)).map((row) => row.id),
  ).toEqual([supported]);
  const state = await client.query(
    "SELECT acknowledged_at,attempts,safe_error FROM intelligence_invalidation_outbox WHERE id=$1",
    [ambiguous],
  );
  expect(state.rows).toEqual([
    {
      acknowledged_at: null,
      attempts: 1,
      safe_error: "planning_invalidation_delivery_failed",
    },
  ]);
  expect(await repository.pendingInvalidationCount(executor)).toBe(3);
});
it("never records failure against foreign, acknowledged or unsupported rows", async () => {
  const [foreign, acknowledged, unsupported] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  for (const [id, destination, ack] of [
    [foreign, "planning", null],
    [acknowledged, "planning", new Date()],
    [unsupported, "other", null],
  ] as const)
    await client.query(
      "INSERT INTO intelligence_invalidation_outbox(id,workspace_id,generation,event_type,destination,acknowledged_at) VALUES($1,$2,1,'redacted',$3,$4)",
      [id, workspace, destination, ack],
    );
  await repository.recordPlanningInvalidationFailure(
    executor,
    randomUUID(),
    foreign,
  );
  await repository.recordPlanningInvalidationFailure(
    executor,
    workspace,
    acknowledged,
  );
  await repository.recordPlanningInvalidationFailure(
    executor,
    workspace,
    unsupported,
  );
  expect(
    (
      await client.query(
        "SELECT attempts,safe_error FROM intelligence_invalidation_outbox WHERE id=ANY($1::uuid[])",
        [[foreign, acknowledged, unsupported]],
      )
    ).rows,
  ).toEqual(Array(3).fill({ attempts: 0, safe_error: null }));
});
