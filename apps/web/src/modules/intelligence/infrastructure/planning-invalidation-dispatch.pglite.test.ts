import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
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
    CREATE TABLE intelligence_invalidation_outbox(id uuid PRIMARY KEY,workspace_id uuid,generation integer,event_type text,evidence_id uuid,insight_id uuid,opportunity_id uuid,destination text,acknowledged_at timestamptz,attempts integer NOT NULL DEFAULT 0,safe_error varchar(64),next_attempt_at timestamptz NOT NULL DEFAULT now(),created_at timestamptz NOT NULL DEFAULT now());`);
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

it("persists exact exponential retry deadlines, skips not-due work and caps at one hour", async () => {
  for (const [attempts, delay] of [
    [0, 5],
    [1, 10],
    [9, 2560],
    [10, 3600],
    [1000000, 3600],
    [2147483647, 3600],
  ]) {
    const id = randomUUID();
    await db.transaction(async (tx) => {
      const executor = tx as unknown as AppTxExecutor;
      await tx.execute(
        sql`INSERT INTO intelligence_invalidation_outbox(id,workspace_id,generation,event_type,destination,attempts) VALUES(${id}::uuid,${workspace}::uuid,1,'redacted','planning',${attempts})`,
      );
      await repository.recordPlanningInvalidationFailure(
        executor,
        workspace,
        id,
      );
      const result = await tx.execute(
        sql`SELECT extract(epoch FROM next_attempt_at-CURRENT_TIMESTAMP)::int AS delay FROM intelligence_invalidation_outbox WHERE id=${id}::uuid`,
      );
      expect(result.rows[0]?.delay).toBe(delay);
      expect(
        (await repository.pendingInvalidations(executor, 25)).map(
          (row) => row.id,
        ),
      ).not.toContain(id);
    });
  }
});

it("reports all pending separately from due Planning and exact24h overdue age", async () => {
  await client.exec("TRUNCATE intelligence_invalidation_outbox");
  await db.transaction(async (tx) => {
    await tx.execute(sql`INSERT INTO intelligence_invalidation_outbox(id,workspace_id,generation,event_type,destination,created_at,next_attempt_at) VALUES
      (${randomUUID()}::uuid,${workspace}::uuid,1,'redacted','planning',CURRENT_TIMESTAMP-interval '24 hours',CURRENT_TIMESTAMP),
      (${randomUUID()}::uuid,${workspace}::uuid,1,'redacted','planning',CURRENT_TIMESTAMP-interval '1 hour',CURRENT_TIMESTAMP+interval '5 seconds'),
      (${randomUUID()}::uuid,${workspace}::uuid,1,'redacted','unknown',CURRENT_TIMESTAMP-interval '25 hours',CURRENT_TIMESTAMP)`);
    expect(
      await repository.pendingInvalidationSummary(
        tx as unknown as AppTxExecutor,
      ),
    ).toEqual({
      pending: 3,
      due: 1,
      overdue: 2,
      oldestPendingAgeSeconds: 90000,
    });
  });
});

it("keeps derived pending destinations visible after direct ACK and excludes foreign/unrelated graph", async () => {
  await client.exec(
    "TRUNCATE intelligence_invalidation_outbox; CREATE TABLE intelligence_insight_sources(workspace_id uuid,insight_id uuid,evidence_id uuid); CREATE TABLE intelligence_audience_opportunities(workspace_id uuid,id uuid,insight_id uuid)",
  );
  const evidence = randomUUID(),
    insight = randomUUID(),
    opportunity = randomUUID(),
    foreign = randomUUID();
  await client.query(
    "INSERT INTO intelligence_insight_sources VALUES($1,$2,$3)",
    [workspace, insight, evidence],
  );
  await client.query(
    "INSERT INTO intelligence_audience_opportunities VALUES($1,$2,$3)",
    [workspace, opportunity, insight],
  );
  for (const [ws, e, i, o, d, ack] of [
    [workspace, evidence, null, null, "direct", new Date()],
    [workspace, null, insight, null, "planning", null],
    [workspace, null, null, opportunity, "creative", null],
    [foreign, evidence, insight, opportunity, "foreign", null],
    [workspace, randomUUID(), randomUUID(), null, "unrelated", null],
  ] as const)
    await client.query(
      "INSERT INTO intelligence_invalidation_outbox(id,workspace_id,generation,event_type,evidence_id,insight_id,opportunity_id,destination,acknowledged_at) VALUES($1,$2,1,'redacted',$3,$4,$5,$6,$7)",
      [randomUUID(), ws, e, i, o, d, ack],
    );
  expect(
    await repository.pendingEvidenceInvalidationDestinations(
      executor,
      workspace,
      evidence,
    ),
  ).toEqual(["creative", "planning"]);
  await client.query(
    "UPDATE intelligence_invalidation_outbox SET acknowledged_at=now() WHERE workspace_id=$1",
    [workspace],
  );
  expect(
    await repository.pendingEvidenceInvalidationDestinations(
      executor,
      workspace,
      evidence,
    ),
  ).toEqual([]);
});
