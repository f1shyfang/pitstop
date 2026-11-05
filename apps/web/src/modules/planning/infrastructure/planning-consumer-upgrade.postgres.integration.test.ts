import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { describe, expect, it } from "vitest";

const testUrl = process.env.TEST_DATABASE_URL;
if (testUrl && testUrl === process.env.DATABASE_URL) {
  throw new Error(
    "TEST_DATABASE_URL must be isolated and cannot equal DATABASE_URL.",
  );
}
if (testUrl) {
  const parsed = new URL(testUrl);
  const databaseName = decodeURIComponent(
    parsed.pathname.slice(1),
  ).toLowerCase();
  const allowedHost = new Set([
    "localhost",
    "127.0.0.1",
    "::1",
    "postgres",
    "db",
  ]);
  if (
    !allowedHost.has(parsed.hostname) ||
    !/(^|[_-])(test|tests|testing)([_-]|$)/u.test(databaseName) ||
    process.env.SLOWLANE_TEST_DATABASE_MARKER !== "planning-consumer-upgrade"
  ) {
    throw new Error(
      "TEST_DATABASE_URL requires an allowlisted local/CI host, isolated test database name, and explicit marker.",
    );
  }
}

describe.skipIf(!testUrl)(
  "Planning consumer migration staging draft (native isolated PostgreSQL)",
  () => {
    it("upgrades legacy rows without trusting holds and enforces scoped v1 receipts and live outbox claims", async () => {
      const client = postgres(testUrl as string, { max: 1, idle_timeout: 1 });
      const schema = `planning_upgrade_${randomUUID().replaceAll("-", "")}`;
      try {
        await client.unsafe(`CREATE SCHEMA ${schema}`);
        await client.unsafe(`SET search_path TO ${schema}, public`);
        await client.unsafe(`
        CREATE EXTENSION IF NOT EXISTS pgcrypto;
        CREATE FUNCTION planning_canonical_jsonb(value jsonb) RETURNS text
          LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT value::text $$;
        CREATE TABLE planning_requests (
          id uuid NOT NULL, workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
          input_hash varchar(64) NOT NULL, brand_snapshot jsonb,
          brand_snapshot_hash varchar(64), brand_knowledge_revision integer,
          PRIMARY KEY(id,workspace_id)
        );
        CREATE TABLE planning_request_attempts (
          id uuid NOT NULL, workspace_id uuid NOT NULL, request_id uuid NOT NULL,
          ordinal integer NOT NULL, lease_token uuid NOT NULL, phase varchar(24) NOT NULL,
          billing_reservation_id varchar(200), settlement_state varchar(24) NOT NULL DEFAULT 'not_reserved', delivery_reference varchar(200), billable_units numeric(18,6), brand_snapshot jsonb,
          brand_snapshot_hash varchar(64), brand_knowledge_revision integer,
          PRIMARY KEY(id,workspace_id), UNIQUE(workspace_id,request_id,ordinal),
          CHECK(ordinal BETWEEN 1 AND 3), CHECK(phase IN ('prepared','dispatch_possible','completed','confirmed_no_execution','unknown')),
          CHECK(settlement_state IN ('not_reserved','reserved','capture_pending','captured','release_pending','released','unknown')),
          FOREIGN KEY(request_id,workspace_id) REFERENCES planning_requests(id,workspace_id)
        );
        CREATE TABLE planning_billing_settlement_outbox (
          id uuid NOT NULL, workspace_id uuid NOT NULL, request_id uuid NOT NULL,
          attempt_id uuid NOT NULL, reservation_id varchar(200) NOT NULL,
          action varchar(16) NOT NULL CHECK(action IN ('capture','release','retain')),
          delivery_reference varchar(200), units numeric(18,6), idempotency_key varchar(200) NOT NULL,
          state varchar(16) NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','succeeded','unknown')), lease_token uuid,
          lease_expires_at timestamptz, PRIMARY KEY(id,workspace_id), UNIQUE(workspace_id,attempt_id,action), UNIQUE(workspace_id,idempotency_key),
          CHECK(action<>'capture' OR (delivery_reference IS NOT NULL AND units IS NOT NULL AND units>=0)),
          FOREIGN KEY(attempt_id,workspace_id) REFERENCES planning_request_attempts(id,workspace_id),
          FOREIGN KEY(request_id,workspace_id) REFERENCES planning_requests(id,workspace_id)
        );
      `);
        const request = randomUUID();
        const workspace = randomUUID();
        const actor = randomUUID();
        const legacyAttempt = randomUUID();
        const legacyReservedAttempt = randomUUID();
        const legacyReservedRequest = randomUUID();
        const legacyOutbox = randomUUID();
        await client`INSERT INTO planning_requests(id,workspace_id,actor_id,input_hash) VALUES(${request},${workspace},${actor},${"a".repeat(64)})`;
        await client`INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,billing_reservation_id) VALUES(${legacyAttempt},${workspace},${request},1,${randomUUID()},'unknown','legacy-hold')`;
        await client`INSERT INTO planning_requests(id,workspace_id,actor_id,input_hash) VALUES(${legacyReservedRequest},${workspace},${actor},${"e".repeat(64)})`;
        await client`INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,billing_reservation_id,settlement_state) VALUES(${legacyReservedAttempt},${workspace},${legacyReservedRequest},3,${randomUUID()},'completed','legacy-reserved-hold','reserved')`;
        await client`INSERT INTO planning_billing_settlement_outbox(id,workspace_id,request_id,attempt_id,reservation_id,action,idempotency_key,state) VALUES(${legacyOutbox},${workspace},${request},${legacyAttempt},'legacy-hold','retain','legacy-key','unknown')`;

        const migration = await readFile(
          fileURLToPath(
            new URL(
              "../../../../../../.codex/planning-consumer-migration-draft.sql",
              import.meta.url,
            ),
          ),
          "utf8",
        );
        await client.unsafe(migration);
        const [legacy] = await client<
          {
            protocol_version: number;
            attempt_fence: number;
            billing_reservation_id: string;
            settlement_state: string;
          }[]
        >`
        SELECT protocol_version,attempt_fence,billing_reservation_id,settlement_state FROM planning_request_attempts WHERE id=${legacyAttempt}`;
        expect(legacy).toEqual({
          protocol_version: 0,
          attempt_fence: 0,
          billing_reservation_id: "legacy-hold",
          settlement_state: "not_reserved",
        });
        const [legacyReserved] = await client<
          {
            protocol_version: number;
            attempt_fence: number;
            billing_reservation_id: string;
            settlement_state: string;
          }[]
        >`
          SELECT protocol_version,attempt_fence,billing_reservation_id,settlement_state FROM planning_request_attempts WHERE id=${legacyReservedAttempt}`;
        expect(legacyReserved).toEqual({
          protocol_version: 0,
          attempt_fence: 0,
          billing_reservation_id: "legacy-reserved-hold",
          settlement_state: "reserved",
        });
        await expect(
          client`UPDATE planning_request_attempts SET settlement_state='released' WHERE id=${legacyReservedAttempt}`,
        ).rejects.toThrow(/legacy Billing holds/i);
        const [legacyCommand] = await client<
          {
            attempt_fence: number;
            outbox_fence: string;
            proof_receipt_id: string | null;
          }[]
        >`
        SELECT attempt_fence,outbox_fence::text,proof_receipt_id FROM planning_billing_settlement_outbox WHERE id=${legacyOutbox}`;
        expect(legacyCommand).toEqual({
          attempt_fence: 0,
          outbox_fence: "0",
          proof_receipt_id: null,
        });
        await expect(
          client`UPDATE planning_request_attempts SET protocol_version=1 WHERE id=${legacyAttempt}`,
        ).rejects.toThrow(/legacy|check constraint/i);

        const attempt = randomUUID();
        const quote = randomUUID();
        const operation = randomUUID();
        const attemptToken = randomUUID();
        await client`INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,protocol_version,attempt_fence) VALUES(${attempt},${workspace},${request},2,${attemptToken},'prepared',1,2)`;
        await client`UPDATE planning_request_attempts SET billing_reservation_id=${operation},billing_quote_id=${quote},billing_action='planning.relay',billing_catalog_version='catalog-v1',billing_units=1,billing_input='{}'::jsonb,billing_input_hash=${"b".repeat(64)},request_input_hash=${"a".repeat(64)},billing_idempotency_key='request-attempt-idempotency',settlement_state='reserved' WHERE id=${attempt}`;
        await client`UPDATE planning_request_attempts SET phase='dispatch_possible',dispatch_lease_token=${attemptToken} WHERE id=${attempt}`;
        await expect(
          client`UPDATE planning_request_attempts SET billing_units=2 WHERE id=${attempt}`,
        ).rejects.toThrow(/immutable/i);
        const incomplete = randomUUID();
        const incompleteRequest = randomUUID();
        await client`INSERT INTO planning_requests(id,workspace_id,actor_id,input_hash) VALUES(${incompleteRequest},${workspace},${actor},${"e".repeat(64)})`;
        await client`INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,protocol_version,attempt_fence) VALUES(${incomplete},${workspace},${incompleteRequest},1,${randomUUID()},'prepared',1,1)`;
        await expect(
          client`UPDATE planning_request_attempts SET billing_reservation_id=${randomUUID()},billing_quote_id=${randomUUID()},billing_action='planning.relay',billing_catalog_version='catalog-v1',billing_input='{}'::jsonb,billing_input_hash=${"b".repeat(64)},request_input_hash=${"e".repeat(64)},billing_idempotency_key='incomplete-bind',settlement_state='reserved' WHERE id=${incomplete}`,
        ).rejects.toThrow(/check constraint/i);
        const receipt = randomUUID();
        await client`INSERT INTO planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence,kind,dispatch_lease_token,client_operation_id,request_input_hash,causal_receipt_count,causal_set_hash,receipt_hash,evidence_hash) VALUES(${receipt},${workspace},${request},${attempt},2,1,'dispatch_intent',${attemptToken},${`${request}:2`},${"a".repeat(64)},0,encode(digest('[]','sha256'),'hex'),${"c".repeat(64)},${"d".repeat(64)})`;
        await expect(
          client`INSERT INTO planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence,kind,causal_receipt_count,causal_set_hash,receipt_hash,evidence_hash) VALUES(${randomUUID()},${workspace},${request},${attempt},2,2,'dispatch_exclusion',0,encode(digest('[]','sha256'),'hex'),${"e".repeat(64)},${"f".repeat(64)})`,
        ).rejects.toThrow(/coexist/i);
        await expect(
          client`UPDATE planning_relay_receipts SET provider_status='changed' WHERE id=${receipt}`,
        ).rejects.toThrow(/append-only/i);
        await expect(
          client`DELETE FROM planning_relay_receipts WHERE id=${receipt}`,
        ).rejects.toThrow(/append-only/i);
        await expect(client`TRUNCATE planning_relay_receipts`).rejects.toThrow(
          /append-only/i,
        );
        await expect(
          client`TRUNCATE planning_relay_receipt_links`,
        ).rejects.toThrow(/append-only/i);
        await expect(
          client`INSERT INTO planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence,kind,causal_receipt_count,causal_set_hash,receipt_hash,evidence_hash) VALUES(${randomUUID()},${workspace},${request},${attempt},2,2,'unknown',1,${"e".repeat(64)},${"f".repeat(64)},${"1".repeat(64)})`,
        ).rejects.toThrow(/causal closure/i);
        await expect(
          client`INSERT INTO planning_billing_settlement_outbox(id,workspace_id,request_id,attempt_id,attempt_fence,reservation_id,action,idempotency_key) VALUES(${randomUUID()},${workspace},${request},${attempt},99,${operation},'capture','wrong-fence')`,
        ).rejects.toThrow();
        await expect(
          client`INSERT INTO planning_billing_settlement_outbox(id,workspace_id,request_id,attempt_id,attempt_fence,reservation_id,action,idempotency_key) VALUES(${randomUUID()},${workspace},${randomUUID()},${attempt},2,${operation},'capture','cross-request')`,
        ).rejects.toThrow();
        const exclusionReceipt = randomUUID();
        const settlementAttempt = randomUUID();
        const settlementOperation = randomUUID();
        await client`INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,protocol_version,attempt_fence) VALUES(${settlementAttempt},${workspace},${request},3,${randomUUID()},'prepared',1,3)`;
        await client`UPDATE planning_request_attempts SET billing_reservation_id=${settlementOperation},billing_quote_id=${randomUUID()},billing_action='planning.relay',billing_catalog_version='catalog-v1',billing_units=1,billing_input='{}'::jsonb,billing_input_hash=${"b".repeat(64)},request_input_hash=${"a".repeat(64)},billing_idempotency_key='request-attempt-release',settlement_state='reserved' WHERE id=${settlementAttempt}`;
        await client`INSERT INTO planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence,kind,causal_receipt_count,causal_set_hash,receipt_hash,evidence_hash) VALUES(${exclusionReceipt},${workspace},${request},${settlementAttempt},3,1,'dispatch_exclusion',0,encode(digest('[]','sha256'),'hex'),${"3".repeat(64)},${"4".repeat(64)})`;
        const command = randomUUID();
        await client`INSERT INTO planning_billing_settlement_outbox(id,workspace_id,request_id,attempt_id,attempt_fence,reservation_id,action,idempotency_key,state,proof_receipt_id) VALUES(${command},${workspace},${request},${settlementAttempt},3,${settlementOperation},'release','v1-release','pending',${exclusionReceipt})`;
        const staleToken = randomUUID();
        const currentToken = randomUUID();
        await client`UPDATE planning_billing_settlement_outbox SET state='running',outbox_fence=1,lease_token=${staleToken},lease_expires_at=clock_timestamp()+interval '100 milliseconds' WHERE id=${command}`;
        await new Promise((resolve) => setTimeout(resolve, 150));
        await client`UPDATE planning_billing_settlement_outbox SET outbox_fence=2,lease_token=${currentToken},lease_expires_at=clock_timestamp()+interval '1 minute' WHERE id=${command}`;
        const staleCompletion =
          await client`UPDATE planning_billing_settlement_outbox SET state='succeeded' WHERE id=${command} AND lease_token=${staleToken} RETURNING id`;
        expect(staleCompletion).toHaveLength(0);
        await client`UPDATE planning_billing_settlement_outbox SET state='succeeded',lease_token=NULL,lease_expires_at=NULL WHERE id=${command} AND lease_token=${currentToken} AND outbox_fence=2`;
        const [completed] = await client<
          { state: string; outbox_fence: string; lease_token: string | null }[]
        >`
          SELECT state,outbox_fence::text,lease_token FROM planning_billing_settlement_outbox WHERE id=${command}`;
        expect(completed).toEqual({
          state: "succeeded",
          outbox_fence: "2",
          lease_token: null,
        });
        const retainedCommand = randomUUID();
        await client`INSERT INTO planning_billing_settlement_outbox(id,workspace_id,request_id,attempt_id,attempt_fence,reservation_id,action,idempotency_key,state) VALUES(${retainedCommand},${workspace},${request},${attempt},2,${operation},'retain','v1-retain','unknown')`;
        await expect(
          client`UPDATE planning_billing_settlement_outbox SET state='running',outbox_fence=1,lease_token=${randomUUID()},lease_expires_at=clock_timestamp()+interval '1 minute' WHERE id=${retainedCommand}`,
        ).rejects.toThrow(/state|claim/i);
      } finally {
        await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await client.end();
      }
    });
  },
);
