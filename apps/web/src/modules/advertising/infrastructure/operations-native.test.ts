import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  claimAdvertisingOperation,
  recordAdvertisingStepResult,
  renewAdvertisingLease,
  reserveAdvertisingStep,
} from "./operations-repository";
import { createAdvertisingCampaignWithPilotInTransaction } from "./pilot-campaign-lifecycle";
import * as advertisingSchema from "./schema";

const nativeUrl = process.env.TEST_DATABASE_URL;
const expectedDatabase = process.env.TEST_DATABASE_NAME;
const enabled = Boolean(nativeUrl && expectedDatabase);

let wid: string;
let actor: string;
const connection = "00000000-0000-4000-8000-000000000103";
const account = "00000000-0000-4000-8000-000000000104";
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
    let fixture: ResearchFixture;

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
      if (new URL(nativeUrl).pathname.slice(1) !== expectedDatabase)
        throw new Error("TEST_DATABASE_NAME must match the allocated URL");
      fixture = await openResearchFixture(nativeUrl);
      admin = fixture.client;
      schemaName = fixture.namespace;
      const owner = await fixture.ownerFixture({ includeAdvertising: true });
      wid = owner.workspaceId;
      actor = owner.actor.userId;
      const [identity] = await admin`SELECT current_database() AS name`;
      if (identity.name !== expectedDatabase)
        throw new Error("Native fixture database identity mismatch");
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
      await admin`INSERT INTO advertising_connections (id, workspace_id, provider, provider_connection_subject, state)
        VALUES (${connection}, ${wid}, 'meta', 'native-operations', 'connected')`;
      await admin`INSERT INTO advertising_accounts (id, workspace_id, connection_id, provider, external_account_id, name, currency, minor_unit_exponent, provider_timezone, state, verified_at)
        VALUES (${account}, ${wid}, ${connection}, 'meta', 'act_101', 'Test', 'USD', 2, 'UTC', 'connected', now())`;
      const { id: campaign } = await withWorkspaceMutationInDb(
        fixture.db,
        owner.owner.actor,
        wid,
        "owner",
        (tx, current) =>
          createAdvertisingCampaignWithPilotInTransaction(
            tx,
            current,
            randomUUID(),
            { name: "Native test", accountId: account },
          ),
      );
      // Seed the queued command after campaign creation and its allocation
      // commit. The two clients claim and reserve through the real repository.
      await admin.begin(async (tx) => {
        await tx`UPDATE advertising_campaigns SET lifecycle = 'submitting' WHERE id = ${campaign} AND workspace_id = ${wid}`;
        await tx`INSERT INTO advertising_reviews (id, workspace_id, campaign_id, actor_id, campaign_revision, canonical_snapshot, snapshot_hash, dependency_versions, expires_at, consumed_at)
          VALUES (${review}, ${wid}, ${campaign}, ${actor}, 1, '{}'::jsonb, repeat('a', 64), '{"advertisingExecution":{"accountRevision":1,"connectionRevision":1}}'::jsonb, now() + interval '10 minutes', now())`;
        await tx`INSERT INTO advertising_operations (id, workspace_id, campaign_id, review_id, actor_id, request_key, request_hash, snapshot, snapshot_hash, account_revision, connection_revision, state)
          VALUES (${operation}, ${wid}, ${campaign}, ${review}, ${actor}, 'native-request-0001', repeat('b', 64), '{}'::jsonb, repeat('a', 64), 1, 1, 'queued')`;
        await tx`INSERT INTO advertising_operation_steps (workspace_id, operation_id, ordinal, kind, stable_provider_key, request_hash, request, state, fence)
          VALUES (${wid}, ${operation}, 0, 'campaign', ${`campaign:${campaign}`}, repeat('c', 64), '{"ordinal":0}'::jsonb, 'prepared', 1)`;
      });
    }, 60_000);

    afterAll(async () => {
      if (clientA) await clientA.end();
      if (clientB) await clientB.end();
      if (fixture) await fixture.close();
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
      const winner = a ?? b;
      if (!winner) throw new Error("No worker claimed the operation");
      const owner = a ? "worker-a" : "worker-b";
      expect(winner.operation.leaseOwner).toBe(owner);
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
      const successor = await fixture.ownerFixture();
      await admin.begin(async (tx) => {
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${wid},${successor.actor.userId})`;
        await tx`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId} WHERE id=${wid}`;
      });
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
      const receipts = await admin`
        SELECT r.effect, r.actor_id
        FROM advertising_campaign_capacity_receipts r
        JOIN advertising_operations o ON o.workspace_id = r.workspace_id AND o.campaign_id = r.campaign_id
        WHERE o.workspace_id = ${wid} AND o.id = ${operation}`;
      expect(receipts).toEqual([{ effect: "create", actor_id: actor }]);
    }, 60_000);
  },
);
