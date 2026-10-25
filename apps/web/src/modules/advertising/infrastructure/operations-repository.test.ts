import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const wid = "00000000-0000-4000-8000-000000000001";
const actor = "00000000-0000-4000-8000-000000000002";
const connection = "00000000-0000-4000-8000-000000000003";
const account = "00000000-0000-4000-8000-000000000004";
const campaign = "00000000-0000-4000-8000-000000000005";
const review = "00000000-0000-4000-8000-000000000006";
const operation = "00000000-0000-4000-8000-000000000007";

async function seededDb() {
  const client = new PGlite();
  const migration = await readFile(new URL("../../../../drizzle/0008_advertising.sql", import.meta.url), "utf8");
  await client.exec(migration);
  await client.exec(`
    INSERT INTO advertising_connections (id, workspace_id, provider, provider_connection_subject, state)
    VALUES ('${connection}', '${wid}', 'meta', 'operations-test', 'connected');
    INSERT INTO advertising_accounts (id, workspace_id, connection_id, provider, external_account_id, name, currency, minor_unit_exponent, provider_timezone, state, verified_at)
    VALUES ('${account}', '${wid}', '${connection}', 'meta', 'act_100', 'Test', 'USD', 2, 'UTC', 'connected', now());
    INSERT INTO advertising_campaigns (id, workspace_id, account_id, name, lifecycle)
    VALUES ('${campaign}', '${wid}', '${account}', 'Test campaign', 'draft');
    INSERT INTO advertising_reviews (id, workspace_id, campaign_id, actor_id, campaign_revision, canonical_snapshot, snapshot_hash, dependency_versions, expires_at)
    VALUES ('${review}', '${wid}', '${campaign}', '${actor}', 1, '{}'::jsonb, repeat('a', 64), '{}'::jsonb, now() + interval '10 minutes');
    INSERT INTO advertising_operations (id, workspace_id, campaign_id, review_id, actor_id, request_key, request_hash, snapshot, snapshot_hash, account_revision, connection_revision, state)
    VALUES ('${operation}', '${wid}', '${campaign}', '${review}', '${actor}', 'request-key-000001', repeat('b', 64), '{}'::jsonb, repeat('a', 64), 1, 1, 'queued');
    INSERT INTO advertising_operation_steps (workspace_id, operation_id, ordinal, kind, stable_provider_key, request_hash, request, state, fence)
    VALUES ('${wid}', '${operation}', 0, 'campaign', 'campaign:c1', repeat('c', 64), '{}'::jsonb, 'prepared', 1);
  `);
  return client;
}

describe("advertising operation persistence constraints", () => {
  it("enforces one actor request key and one operation per review in PostgreSQL", async () => {
    const client = await seededDb();
    try {
      await expect(client.exec(`
        INSERT INTO advertising_reviews (id, workspace_id, campaign_id, actor_id, campaign_revision, canonical_snapshot, snapshot_hash, dependency_versions, expires_at)
        VALUES ('00000000-0000-4000-8000-000000000008', '${wid}', '${campaign}', '${actor}', 1, '{}'::jsonb, repeat('d', 64), '{}'::jsonb, now() + interval '10 minutes');
        INSERT INTO advertising_operations (workspace_id, campaign_id, review_id, actor_id, request_key, request_hash, snapshot, snapshot_hash, account_revision, connection_revision, state)
        VALUES ('${wid}', '${campaign}', '00000000-0000-4000-8000-000000000008', '${actor}', 'request-key-000001', repeat('e', 64), '{}'::jsonb, repeat('d', 64), 1, 1, 'queued');
      `)).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  it("rejects mutation of immutable review, operation and step request evidence", async () => {
    const client = await seededDb();
    try {
      await expect(client.exec(`UPDATE advertising_reviews SET canonical_snapshot = '{"changed":true}' WHERE id = '${review}'`)).rejects.toThrow(/immutable/);
      await expect(client.exec(`UPDATE advertising_operations SET snapshot = '{"changed":true}' WHERE id = '${operation}'`)).rejects.toThrow(/immutable/);
      await expect(client.exec(`UPDATE advertising_operation_steps SET request = '{"changed":true}' WHERE operation_id = '${operation}'`)).rejects.toThrow(/immutable/);
      const rows = await client.query<{ state: string; request: object }>(`SELECT s.state, s.request FROM advertising_operation_steps s WHERE s.operation_id = '${operation}'`);
      expect(rows.rows[0]).toMatchObject({ state: "prepared", request: {} });
    } finally {
      await client.close();
    }
  });
});
