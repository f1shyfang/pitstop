import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import type { AppTx } from "@/lib/db";
import { applyAdvertisingCancellationColumns } from "@/test/advertising-cancellation-columns";
import { updateCampaign } from "./repository";
import * as schema from "./schema";

const wid = "00000000-0000-4000-8000-000000000001";
const actor = "00000000-0000-4000-8000-000000000002";
const connection = "00000000-0000-4000-8000-000000000003";
const account = "00000000-0000-4000-8000-000000000004";
const campaign = "00000000-0000-4000-8000-000000000005";
const review = "00000000-0000-4000-8000-000000000006";
const operation = "00000000-0000-4000-8000-000000000007";

async function seededDb() {
  const client = new PGlite();
  const migration = await readFile(
    new URL("../../../../drizzle/0008_advertising.sql", import.meta.url),
    "utf8",
  );
  await client.exec(migration);
  await applyAdvertisingCancellationColumns(client);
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
      await expect(
        client.exec(`
        INSERT INTO advertising_reviews (id, workspace_id, campaign_id, actor_id, campaign_revision, canonical_snapshot, snapshot_hash, dependency_versions, expires_at)
        VALUES ('00000000-0000-4000-8000-000000000008', '${wid}', '${campaign}', '${actor}', 1, '{}'::jsonb, repeat('d', 64), '{}'::jsonb, now() + interval '10 minutes');
        INSERT INTO advertising_operations (workspace_id, campaign_id, review_id, actor_id, request_key, request_hash, snapshot, snapshot_hash, account_revision, connection_revision, state)
        VALUES ('${wid}', '${campaign}', '00000000-0000-4000-8000-000000000008', '${actor}', 'request-key-000001', repeat('e', 64), '{}'::jsonb, repeat('d', 64), 1, 1, 'queued');
      `),
      ).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  it("enforces one consumed launch operation per workspace review", async () => {
    const client = await seededDb();
    try {
      await expect(
        client.exec(`
        INSERT INTO advertising_operations (workspace_id, campaign_id, review_id, actor_id, request_key, request_hash, snapshot, snapshot_hash, account_revision, connection_revision, state)
        VALUES ('${wid}', '${campaign}', '${review}', '00000000-0000-4000-8000-000000000009', 'another-request-key', repeat('e', 64), '{}'::jsonb, repeat('a', 64), 1, 1, 'queued');
      `),
      ).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  it("rejects mutation of immutable review, operation and step request evidence", async () => {
    const client = await seededDb();
    try {
      await expect(
        client.exec(
          `UPDATE advertising_reviews SET canonical_snapshot = '{"changed":true}' WHERE id = '${review}'`,
        ),
      ).rejects.toThrow(/immutable/);
      await expect(
        client.exec(
          `UPDATE advertising_operations SET snapshot = '{"changed":true}' WHERE id = '${operation}'`,
        ),
      ).rejects.toThrow(/immutable/);
      await expect(
        client.exec(
          `UPDATE advertising_operation_steps SET request = '{"changed":true}' WHERE operation_id = '${operation}'`,
        ),
      ).rejects.toThrow(/immutable/);
      const rows = await client.query<{ state: string; request: object }>(
        `SELECT s.state, s.request FROM advertising_operation_steps s WHERE s.operation_id = '${operation}'`,
      );
      expect(rows.rows[0]).toMatchObject({ state: "prepared", request: {} });
    } finally {
      await client.close();
    }
  });

  it("invalidates a pending review when the campaign revision changes", async () => {
    const client = await seededDb();
    try {
      const db = drizzle({ client, schema });
      const reviewRows = await client.query<{ id: string }>(
        `SELECT id FROM advertising_reviews WHERE id = '${review}'`,
      );
      expect(reviewRows.rows[0]?.id).toBe(review);
      await db.transaction((tx) =>
        updateCampaign(tx as unknown as AppTx, wid, campaign, 1, {
          name: "Changed after review",
          budgetMode: "daily",
          amount: "1.00",
          currency: "USD",
        }),
      );
      const rows = await client.query<{ invalidated_at: Date | null }>(
        `SELECT invalidated_at FROM advertising_reviews WHERE id = '${review}'`,
      );
      expect(rows.rows[0]?.invalidated_at).toBeInstanceOf(Date);
    } finally {
      await client.close();
    }
  });

  it("enforces one unresolved activation operation per campaign", async () => {
    const client = await seededDb();
    try {
      await client.exec(`
        UPDATE advertising_operations SET state = 'accepted', accepted_at = now() WHERE id = '${operation}';
        UPDATE advertising_campaigns SET lifecycle = 'accepted', accepted_operation_id = '${operation}' WHERE id = '${campaign}';
        INSERT INTO advertising_reviews (id, workspace_id, campaign_id, kind, creation_operation_id, actor_id, campaign_revision, canonical_snapshot, snapshot_hash, dependency_versions, provider_inventory, provider_fingerprint, provider_observed_at, expires_at)
        VALUES ('00000000-0000-4000-8000-000000000108', '${wid}', '${campaign}', 'activate', '${operation}', '${actor}', 1, '{}'::jsonb, repeat('d', 64), '{}'::jsonb, '{"adSetIds":["set"],"adIds":["ad"]}'::jsonb, repeat('e', 64), now(), now() + interval '10 minutes');
        INSERT INTO advertising_operations (id, workspace_id, campaign_id, review_id, kind, creation_operation_id, actor_id, request_key, request_hash, snapshot, snapshot_hash, account_revision, connection_revision, state)
        VALUES ('00000000-0000-4000-8000-000000000109', '${wid}', '${campaign}', '00000000-0000-4000-8000-000000000108', 'activate', '${operation}', '${actor}', 'activate-first-key', repeat('f', 64), '{}'::jsonb, repeat('d', 64), 1, 1, 'queued');
        UPDATE advertising_campaigns SET activation_state = 'submitting', accepted_activation_operation_id = '00000000-0000-4000-8000-000000000109' WHERE id = '${campaign}';
        INSERT INTO advertising_reviews (id, workspace_id, campaign_id, kind, creation_operation_id, actor_id, campaign_revision, canonical_snapshot, snapshot_hash, dependency_versions, provider_inventory, provider_fingerprint, provider_observed_at, expires_at)
        VALUES ('00000000-0000-4000-8000-000000000110', '${wid}', '${campaign}', 'activate', '${operation}', '00000000-0000-4000-8000-000000000111', 1, '{}'::jsonb, repeat('a', 64), '{}'::jsonb, '{"adSetIds":["set"],"adIds":["ad"]}'::jsonb, repeat('b', 64), now(), now() + interval '10 minutes');
      `);
      await expect(
        client.exec(`
        INSERT INTO advertising_operations (workspace_id, campaign_id, review_id, kind, creation_operation_id, actor_id, request_key, request_hash, snapshot, snapshot_hash, account_revision, connection_revision, state)
        VALUES ('${wid}', '${campaign}', '00000000-0000-4000-8000-000000000110', 'activate', '${operation}', '00000000-0000-4000-8000-000000000111', 'activate-second-key', repeat('c', 64), '{}'::jsonb, repeat('a', 64), 1, 1, 'queued');
      `),
      ).rejects.toThrow();
    } finally {
      await client.close();
    }
  });
});
