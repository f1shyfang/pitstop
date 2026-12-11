import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";

const testUrl = process.env.TEST_DATABASE_URL;
const marker = "PLANNING_CONSUMER_CANONICAL_UPGRADE_MARKER";
if (testUrl) {
  const parsed = new URL(testUrl);
  const databaseName = decodeURIComponent(
    parsed.pathname.slice(1),
  ).toLowerCase();
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) ||
    !/(^|[_-])test([_-]|$)/u.test(databaseName) ||
    testUrl === process.env.DATABASE_URL ||
    process.env[marker] !== "create-owned-temp0-database"
  ) {
    throw new Error(
      "Canonical Planning upgrade test requires a marked loopback TEST_DATABASE_URL distinct from DATABASE_URL.",
    );
  }
}

const migrationsFolder = fileURLToPath(
  new URL("../../../../drizzle/", import.meta.url),
);
const stagingDraftPath = fileURLToPath(
  new URL(
    "../../../../../../.codex/planning-consumer-migration-draft.sql",
    import.meta.url,
  ),
);
const approvedStagingHash =
  "9a81f24b56d8a3142ce4e51fbea390deaca3db00b134c147d92c8464bf56c301";
const seedUnits = 13;

async function seedBaseRows(client: ReturnType<typeof postgres>) {
  const workspaceId = randomUUID();
  const ownerId = randomUUID();
  const actorId = randomUUID();
  const threadId = randomUUID();
  const legacyRequestId = randomUUID();
  const legacyAttemptId = randomUUID();
  const legacyOperationId = randomUUID();
  const legacyLotId = randomUUID();
  const legacyOutboxId = randomUUID();
  const input = { prompt: "Legacy request preserved by upgrade" };
  const inputHash = "a".repeat(64);
  const accountId = randomUUID();
  const catalogVersion = `legacy-upgrade-${randomUUID()}`;
  const catalogSnapshot = {
    features: { planning_relay: true },
    pricedActions: {
      "planning.relay": {
        feature: "planning_relay",
        units: seedUnits,
        inputSchema: {
          type: "object",
          properties: {
            prompt: { type: "string", minLength: 1, maxLength: 1000 },
          },
          required: ["prompt"],
          additionalProperties: false,
        },
        outputPolicy: { mode: "fixed", outputCount: 1 },
      },
    },
  };

  await client`INSERT INTO users(id,email) VALUES
    (${ownerId},${`${ownerId}@canonical-upgrade.test.invalid`}),
    (${actorId},${`${actorId}@canonical-upgrade.test.invalid`})`;
  await client.begin(async (tx) => {
    await tx`INSERT INTO identity_workspaces(id,name,owner_user_id)
      VALUES(${workspaceId},'Canonical upgrade fixture',${ownerId})`;
    await tx`INSERT INTO identity_memberships(workspace_id,user_id)
      VALUES(${workspaceId},${ownerId}),(${workspaceId},${actorId})`;
  });
  await client`INSERT INTO billing_accounts(id,owner_actor_id,state)
    VALUES(${accountId},${ownerId},'active')`;
  await client`INSERT INTO billing_workspace_links(account_id,workspace_id,ownership_version,state)
    VALUES(${accountId},${workspaceId},${ownerId},'active')`;
  await client`INSERT INTO billing_catalog_versions
    (version,snapshot,source_hash,approved_by,approved_at,enabled_at)
    VALUES(${catalogVersion},${JSON.stringify(catalogSnapshot)}::jsonb,${"b".repeat(64)},${ownerId},now(),now())`;
  await client`INSERT INTO billing_subscriptions
    (account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
    VALUES(${accountId},'canonical-upgrade-fixture','active',${catalogVersion},
      clock_timestamp()-interval '1 day',clock_timestamp()+interval '30 days')`;
  await client`INSERT INTO billing_credit_lots
    (id,account_id,origin_kind,origin_key,grant_period,units,available,reserved)
    VALUES(${legacyLotId},${accountId},'test_grant',${legacyRequestId},'legacy',100,87,${seedUnits})`;
  await client`INSERT INTO billing_operations
    (id,account_id,workspace_id,actor_id,action,idempotency_key,payload_hash,state,units)
    VALUES(${legacyOperationId},${accountId},${workspaceId},${actorId},'planning.relay',
      ${`${legacyRequestId}:legacy`},${inputHash},'reserved',${seedUnits})`;
  await client`INSERT INTO billing_allocations(operation_id,lot_id,account_id,workspace_id,units,state)
    VALUES(${legacyOperationId},${legacyLotId},${accountId},${workspaceId},${seedUnits},'reserved')`;
  await client`INSERT INTO billing_ledger(account_id,workspace_id,operation_id,lot_id,event_kind,source_key,units)
    VALUES(${accountId},${workspaceId},${legacyOperationId},${legacyLotId},'reserve',
      ${`${legacyOperationId}:reserve:${legacyLotId}`},${seedUnits})`;

  await client`INSERT INTO planning_threads(id,workspace_id,title,created_by)
    VALUES(${threadId},${workspaceId},'Legacy upgrade thread',${actorId})`;
  await client`INSERT INTO planning_requests
    (id,workspace_id,actor_id,created_by,kind,thread_id,state,input,input_hash)
    VALUES(${legacyRequestId},${workspaceId},${actorId},${actorId},'angle_suggestion',${threadId},
      'failed',${JSON.stringify(input)}::jsonb,${inputHash})`;
  await client`INSERT INTO planning_request_attempts
    (id,workspace_id,request_id,ordinal,lease_token,phase,billing_reservation_id,settlement_state)
    VALUES(${legacyAttemptId},${workspaceId},${legacyRequestId},1,${randomUUID()},'unknown',
      ${legacyOperationId},'unknown')`;
  await client`INSERT INTO planning_billing_settlement_outbox
    (id,workspace_id,request_id,attempt_id,reservation_id,action,idempotency_key,state,reason)
    VALUES(${legacyOutboxId},${workspaceId},${legacyRequestId},${legacyAttemptId},
      ${legacyOperationId},'retain',${`${legacyAttemptId}:retain`},'unknown','RECONCILIATION_REQUIRED')`;

  return {
    workspaceId,
    actorId,
    accountId,
    legacyRequestId,
    legacyAttemptId,
    legacyOperationId,
    legacyLotId,
    legacyOutboxId,
    inputHash,
    catalogVersion,
  };
}

describe.skipIf(!testUrl)(
  "Planning canonical journal upgrade with legacy Billing holds",
  () => {
    it("migrates the journaled old schema, applies the reviewed staging draft, and preserves protocol-zero holds", async () => {
      const adminUrl = new URL(testUrl as string);
      adminUrl.pathname = "/postgres";
      const admin = postgres(adminUrl.toString(), {
        max: 1,
        connect_timeout: 5,
        idle_timeout: 1,
        prepare: false,
      });
      const temporaryDatabase = `planning_upgrade_${randomUUID().replaceAll("-", "")}`;
      let ownedDatabaseCreated = false;
      let client: ReturnType<typeof postgres> | undefined;
      try {
        await admin.unsafe(
          `CREATE DATABASE ${temporaryDatabase} TEMPLATE template0`,
        );
        ownedDatabaseCreated = true;
        const databaseUrl = new URL(testUrl as string);
        databaseUrl.pathname = `/${temporaryDatabase}`;
        client = postgres(databaseUrl.toString(), {
          max: 2,
          connect_timeout: 5,
          idle_timeout: 1,
          prepare: false,
        });
        const applicationDb = drizzle(client, { schema }) as unknown as AppDb;
        await migrate(applicationDb, { migrationsFolder });

        const fixture = await seedBaseRows(client);
        const [beforeUpgrade] = await client<
          { reserved: string; allocation_units: string; attempt_hold: string }[]
        >`
          SELECT (SELECT reserved::text FROM billing_credit_lots WHERE id=${fixture.legacyLotId}) AS reserved,
                 (SELECT units::text FROM billing_allocations WHERE operation_id=${fixture.legacyOperationId} AND lot_id=${fixture.legacyLotId}) AS allocation_units,
                 (SELECT billing_reservation_id FROM planning_request_attempts WHERE id=${fixture.legacyAttemptId}) AS attempt_hold`;
        expect(beforeUpgrade).toEqual({
          reserved: String(seedUnits),
          allocation_units: String(seedUnits),
          attempt_hold: fixture.legacyOperationId,
        });

        const stagingDraft = await readFile(stagingDraftPath, "utf8");
        const actualHash = createHash("sha256")
          .update(stagingDraft)
          .digest("hex");
        if (actualHash !== approvedStagingHash)
          throw new Error(
            "Planning staging draft changed after source approval",
          );
        await client.unsafe(stagingDraft);

        const [attemptAfter] = await client<
          {
            protocol_version: number;
            attempt_fence: number;
            billing_reservation_id: string;
            settlement_state: string;
          }[]
        >`
          SELECT protocol_version,attempt_fence,billing_reservation_id,settlement_state
            FROM planning_request_attempts WHERE id=${fixture.legacyAttemptId}`;
        expect(attemptAfter).toEqual({
          protocol_version: 0,
          attempt_fence: 0,
          billing_reservation_id: fixture.legacyOperationId,
          settlement_state: "unknown",
        });
        const [outboxAfter] = await client<
          {
            attempt_fence: number;
            outbox_fence: string;
            proof_receipt_id: string | null;
          }[]
        >`
          SELECT attempt_fence,outbox_fence::text,proof_receipt_id
            FROM planning_billing_settlement_outbox WHERE id=${fixture.legacyOutboxId}`;
        expect(outboxAfter).toEqual({
          attempt_fence: 0,
          outbox_fence: "0",
          proof_receipt_id: null,
        });
        const [holdAfter] = await client<
          { reserved: string; allocations: number; ledger_events: number }[]
        >`
          SELECT (SELECT reserved::text FROM billing_credit_lots WHERE id=${fixture.legacyLotId}) AS reserved,
                 (SELECT count(*)::integer FROM billing_allocations WHERE operation_id=${fixture.legacyOperationId} AND state='reserved') AS allocations,
                 (SELECT count(*)::integer FROM billing_ledger WHERE operation_id=${fixture.legacyOperationId} AND event_kind='reserve') AS ledger_events`;
        expect(holdAfter).toEqual({
          reserved: String(seedUnits),
          allocations: 1,
          ledger_events: 1,
        });
        await expect(
          client`UPDATE planning_request_attempts SET protocol_version=1 WHERE id=${fixture.legacyAttemptId}`,
        ).rejects.toThrow();
        await expect(
          client`INSERT INTO planning_relay_receipts(workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence,kind,causal_receipt_count,causal_set_hash,receipt_hash,evidence_hash) VALUES(${fixture.workspaceId},${fixture.legacyRequestId},${fixture.legacyAttemptId},0,1,'unknown',0,encode(digest('[]','sha256'),'hex'),${"c".repeat(64)},${"d".repeat(64)})`,
        ).rejects.toThrow();

        const [fundingLink] = await client<{ id: string }[]>`
          SELECT id FROM billing_workspace_links WHERE account_id=${fixture.accountId} AND workspace_id=${fixture.workspaceId}`;
        if (!fundingLink)
          throw new Error("Canonical Billing funding link missing");
        const v1Input = { prompt: "V1 settlement proof fixture" };
        const v1InputHash = createHash("sha256")
          .update(JSON.stringify(v1Input))
          .digest("hex");
        const v1QuoteId = randomUUID();
        const v1OperationId = randomUUID();
        const v1LotId = randomUUID();
        const v1AttemptId = randomUUID();
        const v1AttemptToken = randomUUID();
        await client`INSERT INTO billing_quotes
          (id,account_id,workspace_id,link_id,actor_id,action,input_hash,catalog_version,units,expires_at)
          VALUES(${v1QuoteId},${fixture.accountId},${fixture.workspaceId},${fundingLink.id},${fixture.actorId},
            'planning.relay',${v1InputHash},${fixture.catalogVersion},${seedUnits},clock_timestamp()+interval '10 minutes')`;
        await client`INSERT INTO billing_operations
          (id,account_id,workspace_id,actor_id,action,idempotency_key,payload_hash,state,quote_id,units)
          VALUES(${v1OperationId},${fixture.accountId},${fixture.workspaceId},${fixture.actorId},'planning.relay',
            ${`${v1AttemptId}:planning.relay`},${v1InputHash},'reserved',${v1QuoteId},${seedUnits})`;
        await client`UPDATE billing_quotes SET accepted_operation_id=${v1OperationId} WHERE id=${v1QuoteId}`;
        await client`INSERT INTO billing_credit_lots
          (id,account_id,origin_kind,origin_key,grant_period,units,available,reserved)
          VALUES(${v1LotId},${fixture.accountId},'test_grant',${v1AttemptId},'v1',${seedUnits},0,${seedUnits})`;
        await client`INSERT INTO billing_allocations(operation_id,lot_id,account_id,workspace_id,units,state)
          VALUES(${v1OperationId},${v1LotId},${fixture.accountId},${fixture.workspaceId},${seedUnits},'reserved')`;
        await client`INSERT INTO billing_ledger(account_id,workspace_id,operation_id,lot_id,event_kind,source_key,units)
          VALUES(${fixture.accountId},${fixture.workspaceId},${v1OperationId},${v1LotId},'reserve',
            ${`${v1OperationId}:reserve:${v1LotId}`},${seedUnits})`;
        await client`INSERT INTO planning_request_attempts
          (id,workspace_id,request_id,ordinal,lease_token,phase,billing_reservation_id,protocol_version,attempt_fence,
           billing_quote_id,billing_action,billing_catalog_version,billing_units,billing_input,billing_input_hash,
           request_input_hash,billing_idempotency_key,settlement_state)
          VALUES(${v1AttemptId},${fixture.workspaceId},${fixture.legacyRequestId},2,${v1AttemptToken},'prepared',
            NULL,1,2,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'not_reserved')`;
        await client`UPDATE planning_request_attempts
          SET billing_reservation_id=${v1OperationId},billing_quote_id=${v1QuoteId},billing_action='planning.relay',
              billing_catalog_version=${fixture.catalogVersion},billing_units=${seedUnits},billing_input=${JSON.stringify(v1Input)}::jsonb,
              billing_input_hash=${v1InputHash},request_input_hash=${fixture.inputHash},
              billing_idempotency_key=${`${v1AttemptId}:planning.relay`},settlement_state='reserved'
          WHERE id=${v1AttemptId}`;
        const proofReceiptId = randomUUID();
        await client`INSERT INTO planning_relay_receipts
          (id,workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence,kind,causal_receipt_count,
           causal_set_hash,receipt_hash,evidence_hash)
          VALUES(${proofReceiptId},${fixture.workspaceId},${fixture.legacyRequestId},${v1AttemptId},2,1,
            'dispatch_exclusion',0,encode(digest('[]','sha256'),'hex'),${"e".repeat(64)},${"f".repeat(64)})`;
        const v1OutboxId = randomUUID();
        await client`INSERT INTO planning_billing_settlement_outbox
          (id,workspace_id,request_id,attempt_id,attempt_fence,reservation_id,action,idempotency_key,state,proof_receipt_id)
          VALUES(${v1OutboxId},${fixture.workspaceId},${fixture.legacyRequestId},${v1AttemptId},2,
            ${v1OperationId},'release',${`${v1AttemptId}:release`},'pending',${proofReceiptId})`;
        await expect(
          client`UPDATE planning_request_attempts SET billing_units=1 WHERE id=${v1AttemptId}`,
        ).rejects.toThrow(/immutable/i);
        await expect(
          client`UPDATE planning_relay_receipts SET receipt_hash=${"1".repeat(64)} WHERE id=${proofReceiptId}`,
        ).rejects.toThrow(/append-only/i);
        await expect(
          client`UPDATE planning_billing_settlement_outbox SET proof_receipt_id=NULL WHERE id=${v1OutboxId}`,
        ).rejects.toThrow(/proof receipt is immutable/i);
        const [newHold] = await client<
          { reserved: string; operation_state: string; proof: string }[]
        >`
          SELECT (SELECT reserved::text FROM billing_credit_lots WHERE id=${v1LotId}) AS reserved,
                 (SELECT state FROM billing_operations WHERE id=${v1OperationId}) AS operation_state,
                 (SELECT proof_receipt_id::text FROM planning_billing_settlement_outbox WHERE id=${v1OutboxId}) AS proof`;
        expect(newHold).toEqual({
          reserved: String(seedUnits),
          operation_state: "reserved",
          proof: proofReceiptId,
        });
      } finally {
        await client?.end({ timeout: 5 });
        await admin.end({ timeout: 5 });
        if (ownedDatabaseCreated) {
          const cleanup = postgres(adminUrl.toString(), {
            max: 1,
            connect_timeout: 5,
            idle_timeout: 1,
            prepare: false,
          });
          try {
            await cleanup.unsafe(`DROP DATABASE ${temporaryDatabase}`);
          } finally {
            await cleanup.end({ timeout: 5 });
          }
        }
      }
    }, 120_000);
  },
);
