import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { ORDINARY_RECEIPT_OPERATIONS } from "../application/content-retention";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

// Actual maintenance SQL in a minimal isolated storage fixture. C proves canonical
// erasure keys, true financial originals and default Planning receipt/ACK natively.
const client = new PGlite(),
  db = drizzle(client),
  workspace = randomUUID(),
  actor = randomUUID();
const repo = new IntelligenceRepository(async () => {
  throw Error("no owner impersonation");
});
const callbacks = {
  shouldContinue: () => true,
  onExpired: async () => {},
  onCleared: async () => {},
};
beforeAll(async () => {
  await client.exec(`CREATE TABLE identity_workspaces(id uuid PRIMARY KEY);
    CREATE TABLE intelligence_workspace_state(workspace_id uuid PRIMARY KEY,generation integer DEFAULT 1,updated_at timestamptz DEFAULT now());
    CREATE TABLE intelligence_evidence(workspace_id uuid,id uuid,version integer,redacted_at timestamptz);
    CREATE TABLE intelligence_evidence_revisions(workspace_id uuid,evidence_id uuid,revision integer,captured_at timestamptz);
    CREATE TABLE intelligence_insights(workspace_id uuid,id uuid PRIMARY KEY,created_at timestamptz,updated_at timestamptz,title text,body text,provider_metadata jsonb,status text,version integer,window_start timestamptz,window_end timestamptz,limitations text,method text,sample_count integer);
    CREATE TABLE intelligence_insight_sources(workspace_id uuid,insight_id uuid,evidence_id uuid,revision integer);
    CREATE TABLE intelligence_audience_opportunities(workspace_id uuid,id uuid PRIMARY KEY,insight_id uuid,status text,version integer,updated_at timestamptz);
    CREATE TABLE intelligence_invalidation_outbox(workspace_id uuid,generation integer,event_protocol text,event_type text,insight_id uuid,destination text);
    CREATE TABLE intelligence_mutation_receipts(workspace_id uuid,actor_id uuid,operation text,key text,expires_at timestamptz,state text,input_digest text,result jsonb,PRIMARY KEY(workspace_id,actor_id,operation,key));
    CREATE TABLE intelligence_receipt_sources(workspace_id uuid,actor_id uuid,operation text,key text,evidence_id uuid,insight_id uuid,FOREIGN KEY(workspace_id,actor_id,operation,key) REFERENCES intelligence_mutation_receipts(workspace_id,actor_id,operation,key));`);
});
beforeEach(async () => {
  await client.exec(
    "TRUNCATE intelligence_receipt_sources,intelligence_mutation_receipts,intelligence_invalidation_outbox,intelligence_audience_opportunities,intelligence_insight_sources,intelligence_insights,intelligence_evidence_revisions,intelligence_evidence,intelligence_workspace_state,identity_workspaces",
  );
  await client.query("INSERT INTO identity_workspaces VALUES($1)", [workspace]);
  await client.query(
    "INSERT INTO intelligence_workspace_state(workspace_id) VALUES($1)",
    [workspace],
  );
});
afterAll(() => client.close());
async function insight(
  tx: AppTxExecutor,
  age = "365 days",
  status = "accepted",
) {
  const id = randomUUID();
  await tx.execute(
    sql`INSERT INTO intelligence_insights VALUES(${workspace}::uuid,${id}::uuid,CURRENT_TIMESTAMP-${age}::interval,CURRENT_TIMESTAMP,'Private title','Private body','{"opaque":"private"}'::jsonb,${status},3,CURRENT_TIMESTAMP-interval '1 day',CURRENT_TIMESTAMP,'Privacy limitation','Owner method',7)`,
  );
  return id;
}
it("uses created_at exact365 cutoff despite fresh status time and preserves healthy evidence", async () => {
  await db.transaction(async (raw) => {
    const tx = raw as unknown as AppTxExecutor;
    const due = await insight(tx),
      archived = await insight(tx, "365 days 0.000001 seconds", "archived"),
      young = await insight(
        tx,
        "364 days 23 hours 59 minutes 59.999999 seconds",
      );
    const evidence = randomUUID();
    await tx.execute(
      sql`INSERT INTO intelligence_evidence VALUES(${workspace}::uuid,${evidence}::uuid,1,NULL)`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_evidence_revisions VALUES(${workspace}::uuid,${evidence}::uuid,1,CURRENT_TIMESTAMP)`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_insight_sources VALUES(${workspace}::uuid,${due}::uuid,${evidence}::uuid,1)`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_mutation_receipts VALUES(${workspace}::uuid,${actor}::uuid,'insight.create','fresh-insight',CURRENT_TIMESTAMP+interval '1 hour','committed','private-input-digest',${JSON.stringify({ id: due, version: 1 })}::jsonb)`,
    );
    expect(await repo.expireRetainedContent(tx, callbacks)).toEqual({
      evidenceExpired: 0,
      insightsExpired: 2,
    });
    expect(
      (
        await raw.execute(
          sql`SELECT state,input_digest,result FROM intelligence_mutation_receipts WHERE key='fresh-insight'`,
        )
      ).rows,
    ).toEqual([{ state: "scrubbed", input_digest: null, result: null }]);
    const result = (
      await raw.execute(
        sql`SELECT id,status,title,body,provider_metadata,window_start,window_end,limitations,method,sample_count FROM intelligence_insights ORDER BY id`,
      )
    ).rows;
    expect(result.find((r) => r.id === due)).toMatchObject({
      window_start: null,
      window_end: null,
      limitations: null,
      method: null,
      sample_count: null,
      status: "redacted",
      title: "Redacted",
      body: "",
      provider_metadata: null,
    });
    expect(result.find((r) => r.id === archived)).toMatchObject({
      status: "redacted",
    });
    expect(result.find((r) => r.id === young)).toMatchObject({
      status: "accepted",
      body: "Private body",
    });
    expect(
      (await raw.execute(sql`SELECT redacted_at FROM intelligence_evidence`))
        .rows[0],
    ).toMatchObject({ redacted_at: null });
    expect(await repo.expiredRetainedContentSummary(tx)).toEqual({
      expiredEvidencePending: 0,
      expiredInsightsPending: 0,
    });
    expect(await repo.expireRetainedContent(tx, callbacks)).toEqual({
      evidenceExpired: 0,
      insightsExpired: 0,
    });
  });
});
it("keeps due evidence pending under skip-only key preflight while independent insights can expire", async () => {
  await db.transaction(async (raw) => {
    const tx = raw as unknown as AppTxExecutor;
    const id = randomUUID();
    await tx.execute(
      sql`INSERT INTO intelligence_evidence VALUES(${workspace}::uuid,${id}::uuid,1,NULL)`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_evidence_revisions VALUES(${workspace}::uuid,${id}::uuid,1,CURRENT_TIMESTAMP-interval '366 days')`,
    );
    await insight(tx);
    expect(
      await repo.expireRetainedContent(tx, {
        ...callbacks,
        canExpireEvidence: false,
      }),
    ).toEqual({ evidenceExpired: 0, insightsExpired: 1 });
    expect(await repo.expiredRetainedContentSummary(tx)).toEqual({
      expiredEvidencePending: 1,
      expiredInsightsPending: 0,
    });
    expect(
      (
        await raw.execute(
          sql`SELECT redacted_at FROM intelligence_evidence WHERE id=${id}::uuid`,
        )
      ).rows,
    ).toEqual([{ redacted_at: null }]);
  });
});
it("bounds content to ten and rolls back text/outbox if same-transaction audit fails", async () => {
  await db.transaction(async (raw) => {
    for (let n = 0; n < 11; n++) await insight(raw as unknown as AppTxExecutor);
  });
  await expect(
    db.transaction(async (raw) =>
      repo.expireRetainedContent(raw as unknown as AppTxExecutor, {
        ...callbacks,
        onExpired: async () => {
          throw Error("audit rejected");
        },
      }),
    ),
  ).rejects.toThrow("audit rejected");
  expect(
    (
      await client.query(
        "SELECT count(*)::int n FROM intelligence_insights WHERE body='Private body'",
      )
    ).rows,
  ).toEqual([{ n: 11 }]);
  expect(
    (
      await client.query(
        "SELECT count(*)::int n FROM intelligence_invalidation_outbox",
      )
    ).rows,
  ).toEqual([{ n: 0 }]);
  await db.transaction(async (raw) => {
    const tx = raw as unknown as AppTxExecutor;
    expect(await repo.expireRetainedContent(tx, callbacks)).toEqual({
      evidenceExpired: 0,
      insightsExpired: 10,
    });
    expect(await repo.expiredRetainedContentSummary(tx)).toEqual({
      expiredEvidencePending: 0,
      expiredInsightsPending: 1,
    });
    expect(
      await repo.expireRetainedContent(tx, {
        ...callbacks,
        shouldContinue: () => false,
      }),
    ).toEqual({ evidenceExpired: 0, insightsExpired: 0 });
  });
});
it("clears only expired exact ordinary operations and their exact associations, preserving all originals", async () => {
  await db.transaction(async (raw) => {
    const tx = raw as unknown as AppTxExecutor;
    for (const operation of [
      ...ORDINARY_RECEIPT_OPERATIONS,
      "competitor.create",
      "competitor.archive",
      "research.create",
      "research.cancel",
      "unknown.future",
    ]) {
      await tx.execute(
        sql`INSERT INTO intelligence_mutation_receipts VALUES(${workspace}::uuid,${actor}::uuid,${operation},'same-key',CURRENT_TIMESTAMP,'committed','opaque-proof','{"id":"opaque"}'::jsonb)`,
      );
      await tx.execute(
        sql`INSERT INTO intelligence_receipt_sources(workspace_id,actor_id,operation,key,evidence_id) VALUES(${workspace}::uuid,${actor}::uuid,${operation},'same-key',${randomUUID()}::uuid)`,
      );
    }
    await tx.execute(
      sql`INSERT INTO intelligence_mutation_receipts VALUES(${workspace}::uuid,${actor}::uuid,'evidence.create','young',CURRENT_TIMESTAMP+interval '1 microsecond','committed','opaque','{}'::jsonb)`,
    );
    expect(await repo.expiredOrdinaryReceiptCount(tx)).toBe(12);
    expect(await repo.clearExpiredOrdinaryReceipts(tx, callbacks)).toBe(10);
    expect(await repo.expiredOrdinaryReceiptCount(tx)).toBe(2);
    expect(await repo.clearExpiredOrdinaryReceipts(tx, callbacks)).toBe(2);
    expect(await repo.expiredOrdinaryReceiptCount(tx)).toBe(0);
    const remaining = (
      await raw.execute(
        sql`SELECT operation,key,input_digest FROM intelligence_mutation_receipts ORDER BY operation`,
      )
    ).rows;
    expect(remaining).toHaveLength(6);
    expect(
      remaining
        .filter((r) => r.key === "same-key")
        .every((r) => r.input_digest === "opaque-proof"),
    ).toBe(true);
  });
});
it("rolls back ordinary receipt and child removals when audit fails", async () => {
  await client.query(
    "INSERT INTO intelligence_mutation_receipts VALUES($1,$2,'evidence.create','rollback',now()-interval '1 second','committed','digest','{}')",
    [workspace, actor],
  );
  await client.query(
    "INSERT INTO intelligence_receipt_sources(workspace_id,actor_id,operation,key,evidence_id) VALUES($1,$2,'evidence.create','rollback',$3)",
    [workspace, actor, randomUUID()],
  );
  await expect(
    db.transaction(async (raw) =>
      repo.clearExpiredOrdinaryReceipts(raw as unknown as AppTxExecutor, {
        ...callbacks,
        onCleared: async () => {
          throw Error("audit rejected");
        },
      }),
    ),
  ).rejects.toThrow("audit rejected");
  expect(
    (
      await client.query(
        "SELECT count(*)::int n FROM intelligence_receipt_sources",
      )
    ).rows,
  ).toEqual([{ n: 1 }]);
  expect(
    (
      await client.query(
        "SELECT count(*)::int n FROM intelligence_mutation_receipts",
      )
    ).rows,
  ).toEqual([{ n: 1 }]);
});
