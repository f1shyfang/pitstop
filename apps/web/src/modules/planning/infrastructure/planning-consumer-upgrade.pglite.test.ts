import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, describe, expect, it } from "vitest";

const database = new PGlite({ extensions: { pgcrypto } });
const schema = `planning_upgrade_${randomUUID().replaceAll("-", "")}`;

describe("Planning consumer migration draft on PGlite", () => {
  afterAll(async () => database.close());

  it("executes the staging SQL and preserves legacy holds while enforcing v1 bindings and settlement fences", async () => {
    await database.exec(
      `CREATE SCHEMA ${schema}; SET search_path TO ${schema}, public;`,
    );
    await database.exec(`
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
        ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 3), lease_token uuid NOT NULL,
        phase varchar(24) NOT NULL CHECK(phase IN ('prepared','dispatch_possible','completed','confirmed_no_execution','unknown')),
        billing_reservation_id varchar(200), settlement_state varchar(24) NOT NULL DEFAULT 'not_reserved' CHECK(settlement_state IN ('not_reserved','reserved','capture_pending','captured','release_pending','released','unknown')),
        delivery_reference varchar(200), billable_units numeric(18,6), brand_snapshot jsonb,
        brand_snapshot_hash varchar(64), brand_knowledge_revision integer,
        PRIMARY KEY(id,workspace_id), UNIQUE(workspace_id,request_id,ordinal),
        FOREIGN KEY(request_id,workspace_id) REFERENCES planning_requests(id,workspace_id)
      );
      CREATE TABLE planning_billing_settlement_outbox (
        id uuid NOT NULL, workspace_id uuid NOT NULL, request_id uuid NOT NULL,
        attempt_id uuid NOT NULL, reservation_id varchar(200) NOT NULL,
        action varchar(16) NOT NULL CHECK(action IN ('capture','release','retain')),
        delivery_reference varchar(200), units numeric(18,6), idempotency_key varchar(200) NOT NULL,
        state varchar(16) NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','succeeded','unknown')),
        lease_token uuid, lease_expires_at timestamptz,
        PRIMARY KEY(id,workspace_id), UNIQUE(workspace_id,attempt_id,action), UNIQUE(workspace_id,idempotency_key),
        CHECK(action<>'capture' OR (delivery_reference IS NOT NULL AND units IS NOT NULL AND units>=0)),
        FOREIGN KEY(attempt_id,workspace_id) REFERENCES planning_request_attempts(id,workspace_id),
        FOREIGN KEY(request_id,workspace_id) REFERENCES planning_requests(id,workspace_id)
      );
    `);

    const workspace = randomUUID();
    const request = randomUUID();
    const actor = randomUUID();
    const legacyAttempt = randomUUID();
    await database.query(
      "INSERT INTO planning_requests(id,workspace_id,actor_id,input_hash) VALUES($1,$2,$3,$4)",
      [request, workspace, actor, "a".repeat(64)],
    );
    await database.query(
      "INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,billing_reservation_id,settlement_state) VALUES($1,$2,$3,1,$4,'unknown','old-hold','reserved')",
      [legacyAttempt, workspace, request, randomUUID()],
    );

    const migration = await readFile(
      fileURLToPath(
        new URL(
          "../../../../../../.codex/planning-consumer-migration-draft.sql",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    await database.exec(migration);
    const legacy = await database.query(
      "SELECT protocol_version,attempt_fence,billing_reservation_id,settlement_state FROM planning_request_attempts WHERE id=$1",
      [legacyAttempt],
    );
    expect(legacy.rows[0]).toEqual({
      protocol_version: 0,
      attempt_fence: 0,
      billing_reservation_id: "old-hold",
      settlement_state: "reserved",
    });
    await expect(
      database.query(
        "UPDATE planning_request_attempts SET protocol_version=1 WHERE id=$1",
        [legacyAttempt],
      ),
    ).rejects.toThrow();

    const attempt = randomUUID();
    const attemptToken = randomUUID();
    const operation = randomUUID();
    await database.query(
      "INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,protocol_version,attempt_fence) VALUES($1,$2,$3,2,$4,'prepared',1,2)",
      [attempt, workspace, request, attemptToken],
    );
    await database.query(
      "UPDATE planning_request_attempts SET billing_reservation_id=$2,billing_quote_id=$3,billing_action='planning.relay',billing_catalog_version='catalog-v1',billing_units=1,billing_input='{}'::jsonb,billing_input_hash=$4,request_input_hash=$5,billing_idempotency_key='request-attempt',settlement_state='reserved' WHERE id=$1",
      [attempt, operation, randomUUID(), "b".repeat(64), "a".repeat(64)],
    );
    await database.query(
      "UPDATE planning_request_attempts SET phase='dispatch_possible',dispatch_lease_token=$2 WHERE id=$1",
      [attempt, attemptToken],
    );
    await expect(
      database.query(
        "UPDATE planning_request_attempts SET billing_units=2 WHERE id=$1",
        [attempt],
      ),
    ).rejects.toThrow(/immutable/i);

    const receipt = randomUUID();
    await database.query(
      "INSERT INTO planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence,kind,dispatch_lease_token,client_operation_id,request_input_hash,causal_receipt_count,causal_set_hash,receipt_hash,evidence_hash) VALUES($1,$2,$3,$4,2,1,'dispatch_intent',$5,$6,$7,0,encode(digest('[]','sha256'),'hex'),$8,$9)",
      [
        receipt,
        workspace,
        request,
        attempt,
        attemptToken,
        `${request}:2`,
        "a".repeat(64),
        "c".repeat(64),
        "d".repeat(64),
      ],
    );
    await expect(
      database.query(
        "INSERT INTO planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence,kind,causal_receipt_count,causal_set_hash,receipt_hash,evidence_hash) VALUES($1,$2,$3,$4,2,2,'dispatch_exclusion',0,encode(digest('[]','sha256'),'hex'),$5,$6)",
        [
          randomUUID(),
          workspace,
          request,
          attempt,
          "3".repeat(64),
          "4".repeat(64),
        ],
      ),
    ).rejects.toThrow(/coexist/i);
    await expect(
      database.query("TRUNCATE planning_relay_receipts CASCADE"),
    ).rejects.toThrow(/append-only/i);
    await expect(
      database.query("TRUNCATE planning_relay_receipt_links"),
    ).rejects.toThrow(/append-only/i);

    const settlementAttempt = randomUUID();
    const settlementOperation = randomUUID();
    await database.query(
      "INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,protocol_version,attempt_fence) VALUES($1,$2,$3,3,$4,'prepared',1,3)",
      [settlementAttempt, workspace, request, randomUUID()],
    );
    await database.query(
      "UPDATE planning_request_attempts SET billing_reservation_id=$2,billing_quote_id=$3,billing_action='planning.relay',billing_catalog_version='catalog-v1',billing_units=1,billing_input='{}'::jsonb,billing_input_hash=$4,request_input_hash=$5,billing_idempotency_key='request-attempt-release',settlement_state='reserved' WHERE id=$1",
      [
        settlementAttempt,
        settlementOperation,
        randomUUID(),
        "b".repeat(64),
        "a".repeat(64),
      ],
    );
    const exclusion = randomUUID();
    await database.query(
      "INSERT INTO planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence,kind,causal_receipt_count,causal_set_hash,receipt_hash,evidence_hash) VALUES($1,$2,$3,$4,3,1,'dispatch_exclusion',0,encode(digest('[]','sha256'),'hex'),$5,$6)",
      [
        exclusion,
        workspace,
        request,
        settlementAttempt,
        "e".repeat(64),
        "f".repeat(64),
      ],
    );
    await expect(
      database.query(
        "INSERT INTO planning_relay_receipts(id,workspace_id,request_id,attempt_id,attempt_fence,receipt_sequence,kind,client_operation_id,request_input_hash,causal_receipt_count,causal_set_hash,receipt_hash,evidence_hash) VALUES($1,$2,$3,$4,3,2,'dispatch_intent',$5,$6,0,encode(digest('[]','sha256'),'hex'),$7,$8)",
        [
          randomUUID(),
          workspace,
          request,
          settlementAttempt,
          `${request}:3`,
          "a".repeat(64),
          "1".repeat(64),
          "2".repeat(64),
        ],
      ),
    ).rejects.toThrow(/excluded|coexist/i);
    const command = randomUUID();
    await database.query(
      "INSERT INTO planning_billing_settlement_outbox(id,workspace_id,request_id,attempt_id,attempt_fence,reservation_id,action,idempotency_key,state,proof_receipt_id) VALUES($1,$2,$3,$4,3,$5,'release','release-key','pending',$6)",
      [
        command,
        workspace,
        request,
        settlementAttempt,
        settlementOperation,
        exclusion,
      ],
    );
    const oldToken = randomUUID();
    const newToken = randomUUID();
    await database.query(
      "UPDATE planning_billing_settlement_outbox SET state='running',outbox_fence=1,lease_token=$2,lease_expires_at=clock_timestamp()+interval '50 milliseconds' WHERE id=$1",
      [command, oldToken],
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await database.query(
      "UPDATE planning_billing_settlement_outbox SET outbox_fence=2,lease_token=$2,lease_expires_at=clock_timestamp()+interval '1 minute' WHERE id=$1",
      [command, newToken],
    );
    const stale = await database.query(
      "UPDATE planning_billing_settlement_outbox SET state='succeeded' WHERE id=$1 AND lease_token=$2 RETURNING id",
      [command, oldToken],
    );
    expect(stale.rows).toEqual([]);
    await database.query(
      "UPDATE planning_billing_settlement_outbox SET state='succeeded',lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND lease_token=$2 AND outbox_fence=2",
      [command, newToken],
    );
    const completed = await database.query(
      "SELECT state,outbox_fence::text,lease_token FROM planning_billing_settlement_outbox WHERE id=$1",
      [command],
    );
    expect(completed.rows[0]).toEqual({
      state: "succeeded",
      outbox_fence: "2",
      lease_token: null,
    });
  });
});
