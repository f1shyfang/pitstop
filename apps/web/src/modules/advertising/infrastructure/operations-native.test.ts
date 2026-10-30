import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  claimAdvertisingOperation,
  recordAdvertisingStepResult,
  renewAdvertisingLease,
  reserveAdvertisingStep,
} from "./operations-repository";
import * as advertisingSchema from "./schema";

const nativeUrl = process.env.TEST_DATABASE_URL;
const expectedDatabase = process.env.TEST_DATABASE_NAME;
const enabled = Boolean(nativeUrl && expectedDatabase);

const wid = "00000000-0000-4000-8000-000000000101";
const actor = "00000000-0000-4000-8000-000000000102";
const connection = "00000000-0000-4000-8000-000000000103";
const account = "00000000-0000-4000-8000-000000000104";
const campaign = "00000000-0000-4000-8000-000000000105";
const review = "00000000-0000-4000-8000-000000000106";
const operation = "00000000-0000-4000-8000-000000000107";

describe.skipIf(!enabled)(
  "advertising durable runner on explicitly supplied TEST_DATABASE_URL",
  () => {
    let admin: ReturnType<typeof postgres>;
    let clientA: ReturnType<typeof postgres>;
    let clientB: ReturnType<typeof postgres>;
    let dbA: ReturnType<typeof drizzle<typeof schema>>;
    let dbB: ReturnType<typeof drizzle<typeof schema>>;
    let schemaName: string;

    const transaction = async <T>(
      db: typeof dbA,
      work: (tx: AppTx) => Promise<T>,
    ) =>
      db.transaction(async (tx) => {
        await tx.execute(
          sql.raw(`SET LOCAL search_path TO ${schemaName}, public`),
        );
        await tx.execute(
          sql`SELECT id FROM identity_workspaces WHERE id = ${wid} FOR UPDATE`,
        );
        return work(tx as unknown as AppTx);
      });

    beforeAll(async () => {
      if (!nativeUrl || !expectedDatabase)
        throw new Error(
          "Set TEST_DATABASE_URL and TEST_DATABASE_NAME explicitly; DATABASE_URL is never used by this suite.",
        );
      if (
        !/^(?:slowlane_test_[a-z0-9_]+|slowlane_backend_[0-9]{8}|test_[a-z0-9_]+)$/i.test(
          expectedDatabase,
        )
      )
        throw new Error(
          "TEST_DATABASE_NAME must identify an isolated test database.",
        );
      const testHost = new URL(nativeUrl).hostname;
      if (!new Set(["localhost", "127.0.0.1", "::1"]).has(testHost))
        throw new Error(
          "Native advertising tests accept only an explicitly named local test database.",
        );
      admin = postgres(nativeUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        idle_timeout: 5,
      });
      const identity = await admin`select current_database() as name`;
      if (identity[0]?.name !== expectedDatabase)
        throw new Error(
          `TEST_DATABASE_URL resolved to ${identity[0]?.name ?? "unknown"}, not TEST_DATABASE_NAME.`,
        );
      schemaName = `advertising_ops_test_${randomBytes(8).toString("hex")}`;
      await admin.unsafe(`CREATE SCHEMA ${schemaName}`);
      const migration = await readFile(
        new URL("../../../../drizzle/0008_advertising.sql", import.meta.url),
        "utf8",
      );
      await admin.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL search_path TO ${schemaName}, public`);
        await tx.unsafe(migration);
        await tx.unsafe(
          "CREATE TABLE identity_workspaces (id uuid PRIMARY KEY, owner_user_id uuid NOT NULL)",
        );
        await tx.unsafe(
          "CREATE TABLE identity_memberships (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, user_id uuid NOT NULL)",
        );
        await tx.unsafe(
          `INSERT INTO identity_workspaces VALUES ('${wid}', '${actor}')`,
        );
        await tx.unsafe(
          `INSERT INTO identity_memberships (workspace_id, user_id) VALUES ('${wid}', '${actor}')`,
        );
      });
      clientA = postgres(nativeUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        idle_timeout: 5,
      });
      clientB = postgres(nativeUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        idle_timeout: 5,
      });
      dbA = drizzle(clientA, { schema: { ...schema, ...advertisingSchema } });
      dbB = drizzle(clientB, { schema: { ...schema, ...advertisingSchema } });
      const insertFixture = async (client: typeof clientA) =>
        client.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schemaName}, public`);
          await tx.unsafe(`
        INSERT INTO advertising_connections (id, workspace_id, provider, provider_connection_subject, state)
        VALUES ('${connection}', '${wid}', 'meta', 'native-operations', 'connected');
        INSERT INTO advertising_accounts (id, workspace_id, connection_id, provider, external_account_id, name, currency, minor_unit_exponent, provider_timezone, state, verified_at)
        VALUES ('${account}', '${wid}', '${connection}', 'meta', 'act_101', 'Test', 'USD', 2, 'UTC', 'connected', now());
        INSERT INTO advertising_campaigns (id, workspace_id, account_id, name, lifecycle)
        VALUES ('${campaign}', '${wid}', '${account}', 'Native test', 'submitting');
        INSERT INTO advertising_reviews (id, workspace_id, campaign_id, actor_id, campaign_revision, canonical_snapshot, snapshot_hash, dependency_versions, expires_at, consumed_at)
        VALUES ('${review}', '${wid}', '${campaign}', '${actor}', 1, '{}'::jsonb, repeat('a', 64), '{}'::jsonb, now() + interval '10 minutes', now());
        INSERT INTO advertising_operations (id, workspace_id, campaign_id, review_id, actor_id, request_key, request_hash, snapshot, snapshot_hash, account_revision, connection_revision, state)
        VALUES ('${operation}', '${wid}', '${campaign}', '${review}', '${actor}', 'native-request-0001', repeat('b', 64), '{}'::jsonb, repeat('a', 64), 1, 1, 'queued');
        INSERT INTO advertising_operation_steps (workspace_id, operation_id, ordinal, kind, stable_provider_key, request_hash, request, state, fence)
        VALUES ('${wid}', '${operation}', 0, 'campaign', 'campaign:c1', repeat('c', 64), '{"ordinal":0}'::jsonb, 'prepared', 1);
      `);
        });
      await insertFixture(clientA);
    }, 60_000);

    afterAll(async () => {
      if (clientA) await clientA.end();
      if (clientB) await clientB.end();
      if (admin) {
        if (schemaName)
          await admin.unsafe(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
        await admin.end();
      }
    });

    it("serializes claims across two postgres.js clients and fences late provider results", async () => {
      const now = new Date();
      const [a, b] = await Promise.all([
        transaction(dbA, (tx) =>
          claimAdvertisingOperation(tx, {
            workspaceId: wid,
            workerId: "worker-a",
            now,
            leaseMs: 60_000,
          }),
        ),
        transaction(dbB, (tx) =>
          claimAdvertisingOperation(tx, {
            workspaceId: wid,
            workerId: "worker-b",
            now,
            leaseMs: 60_000,
          }),
        ),
      ]);
      const claimed = [a, b].filter(Boolean);
      expect(claimed).toHaveLength(1);
      const winner = claimed[0]!;
      const owner = winner.operation.leaseOwner as string;
      const renewed = await transaction(
        owner === "worker-a" ? dbA : dbB,
        (tx) =>
          renewAdvertisingLease(tx, {
            workspaceId: wid,
            operationId: operation,
            workerId: owner,
            fence: winner.operation.fence,
            now: new Date(),
            leaseMs: 60_000,
          }),
      );
      expect(renewed).toBe(true);
      const reserved = await transaction(
        owner === "worker-a" ? dbA : dbB,
        (tx) =>
          reserveAdvertisingStep(tx, {
            workspaceId: wid,
            operationId: operation,
            actorId: actor,
            ordinal: 0,
            workerId: owner,
            fence: winner.operation.fence,
            now: new Date(),
          }),
      );
      expect(reserved.step.state).toBe("dispatching");
      const stale = await transaction(owner === "worker-a" ? dbB : dbA, (tx) =>
        recordAdvertisingStepResult(tx, {
          workspaceId: wid,
          operationId: operation,
          ordinal: 0,
          workerId: "stale-worker",
          fence: winner.operation.fence - 1,
          result: { state: "confirmed", providerId: "late-id" },
          now: new Date(),
        }),
      );
      expect(stale.acceptedByFence).toBe(false);
      const evidence =
        await admin`select state, provider_id from ${admin(schemaName)}.advertising_operation_steps where operation_id = ${operation}`;
      expect(evidence[0]).toMatchObject({
        state: "dispatching",
        provider_id: null,
      });
      await admin.unsafe(
        `UPDATE ${schemaName}.identity_workspaces SET owner_user_id = '00000000-0000-4000-8000-000000000199' WHERE id = '${wid}'`,
      );
      await expect(
        transaction(owner === "worker-a" ? dbA : dbB, (tx) =>
          reserveAdvertisingStep(tx, {
            workspaceId: wid,
            operationId: operation,
            actorId: actor,
            ordinal: 0,
            workerId: owner,
            fence: winner.operation.fence,
            now: new Date(),
          }),
        ),
      ).rejects.toThrow(/owner authorization/);
    }, 60_000);
  },
);
