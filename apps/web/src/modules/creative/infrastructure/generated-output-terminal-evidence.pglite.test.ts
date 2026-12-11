import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { GeneratedOutputTerminalProof } from "@/modules/billing/application/generated-output-terminal";
import {
  appendCreativeGenerationReceipt,
  createCreativeGeneratedOutputTerminalEvidenceBinding,
  finalizeCreativeGeneratedOutputTerminalInTransaction,
  generationAggregateReceiptHash,
  generationReceiptHash,
} from "./generated-output-terminal-evidence";
import type { CreativeSqlTransaction } from "./postgres-creative-repository";

vi.mock("server-only", () => ({}));

const baseSchema = fileURLToPath(
  new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
);
const terminalSchema = fileURLToPath(
  new URL("./generated-output-terminal.sql", import.meta.url),
);

describe("Creative generated-output receipt foundation", () => {
  let database: PGlite | undefined;
  afterEach(async () => {
    await database?.close();
    database = undefined;
    vi.unstubAllEnvs();
  });

  it("increments claim fences and rejects stale or mutable append-only receipts", async () => {
    database = new PGlite();
    await database.exec(await readFile(baseSchema, "utf8"));
    await database.exec(`
      ALTER TABLE creative_media ADD COLUMN quota_ledger_family varchar(8);
      ALTER TABLE creative_media ADD CONSTRAINT creative_media_quota_ledger_family_check
        CHECK (quota_ledger_family IS NULL OR quota_ledger_family IN ('legacy','pilot'));
    `);
    await database.exec(await readFile(terminalSchema, "utf8"));
    // This historical receipt fixture has no deletion admissions. A false-only
    // prerequisite keeps archived captured cleanup unavailable; canonical 0045
    // tests exercise the actual affirmative admission/lineage predicate.
    await database.exec(`CREATE FUNCTION creative_generated_output_deletion_is_bound(uuid,uuid)
      RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$`);

    const workspaceId = "00000000-0000-4000-8000-000000000101";
    const actorId = "00000000-0000-4000-8000-000000000102";
    const leaseToken = "00000000-0000-4000-8000-000000000103";
    const staleToken = "00000000-0000-4000-8000-000000000104";
    const variantId = "00000000-0000-4000-8000-000000000107";
    const {
      rows: [quote],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,capability_version,expires_at)
       VALUES ($1,$2,'image','{}'::jsonb,repeat('a',64),'immutable-version',now()+interval '1 hour') RETURNING id`,
      [workspaceId, actorId],
    );
    const {
      rows: [job],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_jobs(workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,
        idempotency_key,request_hash,provider_client_ref,reservation_id,settlement_state)
       VALUES ($1,$2,$3,'image',$4::jsonb,repeat('a',64),'one','request','creative:job','credit-op','reserved') RETURNING id`,
      [
        workspaceId,
        actorId,
        quote.id,
        JSON.stringify({ model: "image-v1", variantId }),
      ],
    );
    const {
      rows: [creative],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_creatives(workspace_id,created_by,updated_by,title,format_key,mode_key)
       VALUES ($1,$2,$2,'Terminal regression','feature.mp4','ai:image') RETURNING id`,
      [workspaceId, actorId],
    );
    const {
      rows: [variant],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_variants(id,workspace_id,creative_id,created_by,lifecycle,submitted_input,input_hash)
       VALUES ($1,$2,$3,$4,'queued',$5::jsonb,repeat('a',64)) RETURNING id`,
      [
        variantId,
        workspaceId,
        creative.id,
        actorId,
        JSON.stringify({ model: "image-v1", variantId }),
      ],
    );
    await database.query(
      `UPDATE creative_jobs SET lease_token=$3,lease_until=now()+interval '1 minute',claim_fence=claim_fence+1
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id, leaseToken],
    );
    const transaction = {
      async unsafe<T extends Record<string, unknown>>(
        query: string,
        values: readonly unknown[] = [],
      ) {
        const result = await database!.query<T>(query, [...values]);
        return result.rows;
      },
    } as CreativeSqlTransaction;
    const receipt = {
      workspaceId,
      jobId: job.id,
      receiptType: "dispatch_intent" as const,
      claimFence: 1,
      leaseToken,
      providerKey: "replicate",
      providerClientRef: "creative:job",
      payload: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "a".repeat(64),
        operation: "image",
        clientReference: "creative:job",
        model: "image-v1",
        modelVersion: "immutable-version",
      },
    };
    await expect(
      appendCreativeGenerationReceipt(transaction, {
        ...receipt,
        payload: {
          ...receipt.payload,
          modelVersion: "same-model-key-wrong-quote-pin",
        },
      }),
    ).rejects.toThrow("differs from the locked job snapshot");
    const first = await appendCreativeGenerationReceipt(transaction, receipt);
    await expect(
      appendCreativeGenerationReceipt(transaction, receipt),
    ).resolves.toEqual(first);
    await expect(
      appendCreativeGenerationReceipt(transaction, {
        ...receipt,
        payload: { ...receipt.payload, modelVersion: "different-version" },
      }),
    ).rejects.toThrow("conflicts with prior evidence");
    await expect(
      appendCreativeGenerationReceipt(transaction, {
        ...receipt,
        leaseToken: staleToken,
      }),
    ).rejects.toThrow("claim is stale");
    await expect(
      appendCreativeGenerationReceipt(transaction, {
        workspaceId,
        jobId: job.id,
        receiptType: "never_dispatched",
        claimFence: 1,
        leaseToken,
        payload: {
          workspaceId,
          jobId: job.id,
          actorId,
          inputHash: "a".repeat(64),
          operation: "image",
        },
      }),
    ).rejects.toThrow("Never-dispatched proof conflicts");
    await expect(
      appendCreativeGenerationReceipt(transaction, {
        ...receipt,
        payload: { ...receipt.payload },
      }),
    ).resolves.toEqual(first);
    const observation = {
      ...receipt,
      receiptType: "provider_observation" as const,
      attemptKey: "poll:1",
      providerExternalId: "provider-job-1",
      payload: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "a".repeat(64),
        operation: "image",
        modelVersion: "immutable-version",
        status: "running",
        authenticated: true,
        observedAt: "2026-11-05T00:00:00.000Z",
        outputCount: 0,
      },
    };
    await expect(
      appendCreativeGenerationReceipt(transaction, observation),
    ).resolves.toMatchObject({ id: expect.any(String) });
    const providerSuccess = await appendCreativeGenerationReceipt(transaction, {
      ...observation,
      attemptKey: "poll:2",
      payload: {
        ...observation.payload,
        status: "succeeded",
        outputCount: 1,
        observedAt: "2026-11-05T00:00:01.000Z",
      },
    });
    await expect(Promise.resolve(providerSuccess)).resolves.toMatchObject({
      id: expect.any(String),
    });
    await database.query(
      `UPDATE creative_jobs SET output_quota_reservation_id='byte-op',
        output_quota_key='creative:pilot-output:job-one',output_quota_bytes=10485760,output_quota_state='reserved'
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id],
    );
    const writeAttemptKey = `write:${job.id}:one`;
    const objectKey = `creative/generated/${workspaceId}/${job.id}/${writeAttemptKey}`;
    const checksumSha256 = "c".repeat(64);
    const writeIntent = await appendCreativeGenerationReceipt(transaction, {
      ...receipt,
      receiptType: "output_put_intent",
      attemptKey: writeAttemptKey,
      objectKey,
      payload: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "a".repeat(64),
        operation: "image",
        writeAttemptKey,
        assetId: "00000000-0000-4000-8000-000000000105",
        objectKey,
        checksumSha256,
        byteSize: 32,
      },
    });
    const unknown = await appendCreativeGenerationReceipt(transaction, {
      ...receipt,
      receiptType: "output_put_unknown",
      attemptKey: writeAttemptKey,
      objectKey,
      payload: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "a".repeat(64),
        operation: "image",
        intentReceiptId: writeIntent.id,
        outcome: "unknown",
      },
    });
    await expect(
      appendCreativeGenerationReceipt(transaction, {
        ...receipt,
        receiptType: "output_put_intent",
        attemptKey: `write:${job.id}:replacement`,
        objectKey: `${objectKey}-replacement`,
        payload: {
          workspaceId,
          jobId: job.id,
          actorId,
          inputHash: "a".repeat(64),
          operation: "image",
          writeAttemptKey: `write:${job.id}:replacement`,
          assetId: "00000000-0000-4000-8000-000000000106",
          objectKey: `${objectKey}-replacement`,
          checksumSha256,
          byteSize: 32,
        },
      }),
    ).rejects.toThrow("earlier PUT attempt is unresolved");
    const confirmed = await appendCreativeGenerationReceipt(transaction, {
      ...receipt,
      receiptType: "output_put_confirmed",
      attemptKey: writeAttemptKey,
      objectKey,
      objectVersion: "version-1",
      payload: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "a".repeat(64),
        operation: "image",
        intentReceiptId: writeIntent.id,
        assetId: "00000000-0000-4000-8000-000000000105",
        checksumSha256,
        byteSize: 32,
        resolvesReceiptIds: [unknown.id],
      },
    });
    expect(confirmed.id).toEqual(expect.any(String));
    await database.query(
      `UPDATE creative_jobs SET provider_key='replicate',provider_external_id='provider-job-1'
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id],
    );
    const captureSources = await database.query<{
      id: string;
      receipt_hash: string;
    }>(
      `SELECT id,receipt_hash FROM creative_generation_receipts WHERE workspace_id=$1 AND job_id=$2
        AND receipt_type <> 'terminal_proof' ORDER BY receipt_sequence`,
      [workspaceId, job.id],
    );
    const object = {
      assetId: "00000000-0000-4000-8000-000000000105",
      objectKey,
      objectVersion: "version-1",
      checksumSha256,
      byteSize: "32",
      writeReceiptId: confirmed.id,
    };
    const aggregateInsert = (
      attemptKey: string,
      payload: Record<string, unknown>,
    ) =>
      database!.query<{ id: string }>(
        `INSERT INTO creative_generation_receipts
          (workspace_id,job_id,receipt_type,attempt_key,claim_fence,claim_token,payload,receipt_hash)
         VALUES ($1,$2,'terminal_proof',$3,1,$4,$5::jsonb,$6) RETURNING id`,
        [
          workspaceId,
          job.id,
          attemptKey,
          leaseToken,
          JSON.stringify(payload),
          generationAggregateReceiptHash(payload),
        ],
      );
    const provider = {
      provider: "replicate",
      providerJobId: "provider-job-1",
      clientReference: "creative:job",
      modelVersion: "immutable-version",
      receiptId: providerSuccess.id,
      receiptHash: providerSuccess.receiptHash,
    };
    const capturedPayload = {
      outcome: "captured",
      kind: "captured_output",
      workspaceId,
      jobId: job.id,
      actorId,
      inputHash: "a".repeat(64),
      operation: "image",
      billingOperationId: "credit-op",
      outputReservationId: "byte-op",
      dispatchReceiptId: first.id,
      providerReceiptId: providerSuccess.id,
      outputReceiptId: confirmed.id,
      provider,
      providerKey: "replicate",
      providerJobId: "provider-job-1",
      clientReference: "creative:job",
      modelVersion: "immutable-version",
      dispatchExclusionReceiptId: null,
      deletionReceiptIds: [],
      sourceReceiptIds: captureSources.rows.map((row) => row.id),
      sourceReceiptHashes: captureSources.rows.map((row) => row.receipt_hash),
      object,
    };
    await database.query(
      `UPDATE creative_jobs SET settlement_state='capture_pending',execution_state='output_verified',
        result_manifest=$3::jsonb WHERE workspace_id=$1 AND id=$2`,
      [
        workspaceId,
        job.id,
        JSON.stringify({
          objects: [
            {
              assetId: object.assetId,
              objectKey: object.objectKey,
              objectVersion: object.objectVersion,
              checksumSha256: object.checksumSha256,
              byteSize: 32,
              mime: "image/png",
              width: 1,
              height: 1,
              durationMs: null,
              sourceJobId: job.id,
              reservationId: "byte-op",
            },
          ],
        }),
      ],
    );
    const capturedAggregate = await aggregateInsert(
      "terminal:captured:captured_output",
      capturedPayload,
    );
    await database.query(
      `UPDATE creative_jobs SET settlement_state='captured',output_quota_state='committed'
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id],
    );
    const terminalProof: GeneratedOutputTerminalProof = {
      intent: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "a".repeat(64),
        operation: "image",
        executionState: "output_verified",
        settlementState: "captured",
        reservationId: "byte-op",
        reservationKey: "creative:pilot-output:job-one",
        reservationBytes: "10485760",
        quotaState: "committed",
      },
      claim: { workspaceId, jobId: job.id, leaseToken, fence: 1 },
      billingOperationId: "credit-op",
      receiptId: capturedAggregate.rows[0]!.id,
      receiptHash: generationAggregateReceiptHash(capturedPayload),
      receiptFence: 1,
      authority: "creative_generated_output_receipt_v1",
      kind: "captured_output",
      provider,
      object,
    };
    const appTx = drizzle(database) as unknown as AppTx;
    await finalizeCreativeGeneratedOutputTerminalInTransaction(
      appTx,
      terminalProof,
      "captured",
    );
    await finalizeCreativeGeneratedOutputTerminalInTransaction(
      appTx,
      terminalProof,
      "captured",
    );
    const readyVariant = await database.query<{
      lifecycle: string;
      input_hash: string;
      result_manifest: Record<string, unknown>;
    }>(
      `SELECT lifecycle,input_hash,result_manifest FROM creative_variants WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, variant.id],
    );
    expect(readyVariant.rows[0]?.lifecycle).toBe("ready");
    expect(readyVariant.rows[0]?.input_hash).toBe("a".repeat(64));
    expect(readyVariant.rows[0]?.result_manifest).toEqual({
      objects: [
        expect.objectContaining({
          sourceJobId: job.id,
          assetId: object.assetId,
        }),
      ],
    });
    await database.query(
      `UPDATE creative_variants SET result_manifest='{"objects":[]}'::jsonb
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, variant.id],
    );
    await expect(
      finalizeCreativeGeneratedOutputTerminalInTransaction(
        appTx,
        terminalProof,
        "captured",
      ),
    ).rejects.toThrow("Approved Creative variant snapshot changed");
    const deleteIntent = await appendCreativeGenerationReceipt(transaction, {
      ...receipt,
      receiptType: "output_delete_intent",
      attemptKey: writeAttemptKey,
      objectKey,
      objectVersion: "version-1",
      payload: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "a".repeat(64),
        operation: "image",
        deleteAttemptKey: writeAttemptKey,
        objectVersion: "version-1",
      },
    });
    const deletion = await appendCreativeGenerationReceipt(transaction, {
      ...receipt,
      receiptType: "output_delete_confirmed",
      attemptKey: writeAttemptKey,
      objectKey,
      objectVersion: "version-1",
      providerRequestId: "delete-request-1",
      payload: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "a".repeat(64),
        operation: "image",
        deleteIntentReceiptId: deleteIntent.id,
        outcome: "deleted",
      },
    });
    const sources = await database.query<{
      id: string;
      receipt_hash: string;
    }>(
      `SELECT id,receipt_hash FROM creative_generation_receipts WHERE workspace_id=$1 AND job_id=$2
        AND receipt_type <> 'terminal_proof' ORDER BY receipt_sequence`,
      [workspaceId, job.id],
    );
    const deletedPayload = {
      outcome: "storage_deleted",
      kind: "deleted_output",
      workspaceId,
      jobId: job.id,
      actorId,
      inputHash: "a".repeat(64),
      operation: "image",
      billingOperationId: "credit-op",
      outputReservationId: "byte-op",
      dispatchReceiptId: first.id,
      providerReceiptId: providerSuccess.id,
      outputReceiptId: confirmed.id,
      provider,
      providerKey: "replicate",
      providerJobId: "provider-job-1",
      clientReference: "creative:job",
      modelVersion: "immutable-version",
      dispatchExclusionReceiptId: null,
      deletionReceiptIds: [deletion.id],
      sourceReceiptIds: sources.rows.map((row) => row.id),
      sourceReceiptHashes: sources.rows.map((row) => row.receipt_hash),
      object,
    };
    await expect(
      aggregateInsert(
        "terminal:storage_deleted:deleted_output",
        deletedPayload,
      ),
    ).resolves.toBeDefined();
    const noOutputPayload = {
      outcome: "released",
      kind: "terminal_no_output",
      workspaceId,
      jobId: job.id,
      actorId,
      inputHash: "a".repeat(64),
      operation: "image",
      billingOperationId: "credit-op",
      outputReservationId: "byte-op",
      dispatchReceiptId: first.id,
      providerReceiptId: providerSuccess.id,
      outputReceiptId: null,
      provider: {
        provider: "replicate",
        providerJobId: "provider-job-1",
        clientReference: "creative:job",
        modelVersion: "immutable-version",
        receiptId: providerSuccess.id,
        receiptHash: providerSuccess.receiptHash,
      },
      providerKey: "replicate",
      providerJobId: "provider-job-1",
      clientReference: "creative:job",
      modelVersion: "immutable-version",
      dispatchExclusionReceiptId: null,
      deletionReceiptIds: [deletion.id],
      sourceReceiptIds: sources.rows.map((row) => row.id),
      sourceReceiptHashes: sources.rows.map((row) => row.receipt_hash),
      object: null,
    };
    await expect(
      aggregateInsert("terminal:released:terminal_no_output", noOutputPayload),
    ).rejects.toThrow("no-output state");
    await expect(
      database.query(
        `UPDATE creative_generation_receipts SET payload='{}'::jsonb WHERE id=$1`,
        [first.id],
      ),
    ).rejects.toThrow("append-only");
    await expect(
      database.query(
        `UPDATE creative_jobs SET claim_fence=0 WHERE workspace_id=$1 AND id=$2`,
        [workspaceId, job.id],
      ),
    ).rejects.toThrow("claim fence");
    await expect(
      database.query(
        `UPDATE creative_jobs SET lease_token=$3 WHERE workspace_id=$1 AND id=$2`,
        [workspaceId, job.id, staleToken],
      ),
    ).rejects.toThrow("claim fence");
    await expect(
      database.query(
        `UPDATE creative_jobs SET lease_until=NULL WHERE workspace_id=$1 AND id=$2`,
        [workspaceId, job.id],
      ),
    ).rejects.toThrow("lease_pair");
    await database.query(
      `UPDATE creative_jobs SET lease_until=clock_timestamp()-interval '1 second'
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id],
    );
    await expect(
      appendCreativeGenerationReceipt(transaction, {
        ...receipt,
        receiptType: "provider_observation",
        attemptKey: "poll:expired",
        providerExternalId: "provider-job-1",
        payload: {
          ...observation.payload,
          observedAt: "2026-11-05T00:00:02.000Z",
        },
      }),
    ).rejects.toThrow("claim is stale");
    expect(generationReceiptHash(receipt)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("allows generated-family media classification without treating it as an upload ledger", async () => {
    database = new PGlite();
    await database.exec(await readFile(baseSchema, "utf8"));
    await database.exec(`
      ALTER TABLE creative_media ADD COLUMN quota_ledger_family varchar(8);
      ALTER TABLE creative_media ADD CONSTRAINT creative_media_quota_ledger_family_check
        CHECK (quota_ledger_family IS NULL OR quota_ledger_family IN ('legacy','pilot'));
    `);
    await database.exec(await readFile(terminalSchema, "utf8"));
    const column = await database.query<{ character_maximum_length: number }>(
      `SELECT character_maximum_length FROM information_schema.columns
        WHERE table_name='creative_media' AND column_name='quota_ledger_family'`,
    );
    expect(column.rows[0]?.character_maximum_length).toBe(16);
  });

  it("settles authenticated rejected provider output with a durable no-output proof", async () => {
    database = new PGlite();
    await database.exec(await readFile(baseSchema, "utf8"));
    await database.exec(`
      ALTER TABLE creative_media ADD COLUMN quota_ledger_family varchar(8);
      ALTER TABLE creative_media ADD CONSTRAINT creative_media_quota_ledger_family_check
        CHECK (quota_ledger_family IS NULL OR quota_ledger_family IN ('legacy','pilot'));
    `);
    await database.exec(await readFile(terminalSchema, "utf8"));
    const workspaceId = "00000000-0000-4000-8000-000000000251";
    const actorId = "00000000-0000-4000-8000-000000000252";
    const leaseToken = "00000000-0000-4000-8000-000000000253";
    const {
      rows: [quote],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,capability_version,expires_at)
       VALUES ($1,$2,'image','{"model":"image-v1"}'::jsonb,repeat('b',64),'pinned-v1',now()+interval '1 hour') RETURNING id`,
      [workspaceId, actorId],
    );
    const {
      rows: [job],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_jobs(workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,
        idempotency_key,request_hash,provider_client_ref,reservation_id,settlement_state,
        output_quota_reservation_id,output_quota_key,output_quota_bytes,output_quota_state)
       VALUES ($1,$2,$3,'image','{"model":"image-v1"}'::jsonb,repeat('b',64),'reject','request',
        'creative:reject','credit-op-reject','reserved','byte-op-reject','creative:pilot-output:reject',10485760,'reserved') RETURNING id`,
      [workspaceId, actorId, quote.id],
    );
    await database.query(
      `UPDATE creative_jobs SET lease_token=$3,lease_until=clock_timestamp()+interval '1 minute',claim_fence=claim_fence+1
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id, leaseToken],
    );
    const transaction = {
      async unsafe<T extends Record<string, unknown>>(
        query: string,
        values: readonly unknown[] = [],
      ) {
        const result = await database!.query<T>(query, [...values]);
        return result.rows;
      },
    } as CreativeSqlTransaction;
    const base = {
      workspaceId,
      jobId: job.id,
      claimFence: 1,
      leaseToken,
      providerKey: "replicate",
      providerClientRef: "creative:reject",
      payload: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "b".repeat(64),
        operation: "image",
      },
    };
    const dispatch = await appendCreativeGenerationReceipt(transaction, {
      ...base,
      receiptType: "dispatch_intent",
      payload: {
        ...base.payload,
        clientReference: "creative:reject",
        model: "image-v1",
        modelVersion: "pinned-v1",
      },
    });
    await database.query(
      `UPDATE creative_jobs SET provider_key='replicate',provider_external_id='provider-reject-1',execution_state='running'
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id],
    );
    const observation = await appendCreativeGenerationReceipt(transaction, {
      ...base,
      receiptType: "provider_observation",
      attemptKey: "provider:reject:1",
      providerExternalId: "provider-reject-1",
      payload: {
        ...base.payload,
        modelVersion: "pinned-v1",
        status: "succeeded",
        authenticated: true,
        observedAt: "2026-11-05T00:00:00.000Z",
        outputCount: 1,
      },
    });
    await expect(
      appendCreativeGenerationReceipt(transaction, {
        ...base,
        receiptType: "output_rejected",
        attemptKey: "output-rejection:forged-source",
        providerExternalId: "provider-reject-1",
        payload: {
          ...base.payload,
          providerObservationReceiptId: "00000000-0000-4000-8000-000000000299",
          modelVersion: "pinned-v1",
          outputCount: 1,
          reasonCode: "OUTPUT_URL_INVALID",
        },
      }),
    ).rejects.toThrow("does not bind authenticated successful output evidence");
    const rejection = await appendCreativeGenerationReceipt(transaction, {
      ...base,
      receiptType: "output_rejected",
      attemptKey: "output-rejection:provider-reject-1",
      providerExternalId: "provider-reject-1",
      payload: {
        ...base.payload,
        providerObservationReceiptId: observation.id,
        modelVersion: "pinned-v1",
        outputCount: 1,
        reasonCode: "OUTPUT_URL_INVALID",
      },
    });
    await expect(
      appendCreativeGenerationReceipt(transaction, {
        ...base,
        receiptType: "output_put_intent",
        attemptKey: "write-after-rejection",
        objectKey: `creative/generated/${workspaceId}/${job.id}/write-after-rejection`,
        payload: {
          ...base.payload,
          writeAttemptKey: "write-after-rejection",
          assetId: "00000000-0000-4000-8000-000000000254",
          objectKey: `creative/generated/${workspaceId}/${job.id}/write-after-rejection`,
          checksumSha256: "c".repeat(64),
          byteSize: 32,
        },
      }),
    ).rejects.toThrow("rejected provider output blocks every later");
    await database.query(
      `UPDATE creative_jobs SET settlement_state='release_pending'
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id],
    );
    const sources = await database.query<{ id: string; receipt_hash: string }>(
      `SELECT id,receipt_hash FROM creative_generation_receipts
        WHERE workspace_id=$1 AND job_id=$2 AND receipt_type<>'terminal_proof' ORDER BY receipt_sequence`,
      [workspaceId, job.id],
    );
    const provider = {
      provider: "replicate",
      providerJobId: "provider-reject-1",
      clientReference: "creative:reject",
      modelVersion: "pinned-v1",
      receiptId: observation.id,
      receiptHash: observation.receiptHash,
    };
    const payload = {
      outcome: "released",
      kind: "terminal_no_output",
      workspaceId,
      jobId: job.id,
      actorId,
      inputHash: "b".repeat(64),
      operation: "image",
      billingOperationId: "credit-op-reject",
      outputReservationId: "byte-op-reject",
      dispatchReceiptId: dispatch.id,
      providerReceiptId: observation.id,
      outputRejectedReceiptId: rejection.id,
      outputReceiptId: null,
      provider,
      providerKey: "replicate",
      providerJobId: "provider-reject-1",
      clientReference: "creative:reject",
      modelVersion: "pinned-v1",
      dispatchExclusionReceiptId: null,
      deletionReceiptIds: [],
      sourceReceiptIds: sources.rows.map((row) => row.id),
      sourceReceiptHashes: sources.rows.map((row) => row.receipt_hash),
      object: null,
    };
    await expect(
      database.query(
        `INSERT INTO creative_generation_receipts
          (workspace_id,job_id,receipt_type,attempt_key,claim_fence,claim_token,payload,receipt_hash)
         VALUES ($1,$2,'terminal_proof','terminal:released:terminal_no_output',1,$3,$4::jsonb,$5)`,
        [
          workspaceId,
          job.id,
          leaseToken,
          JSON.stringify(payload),
          generationAggregateReceiptHash(payload),
        ],
      ),
    ).resolves.toBeDefined();
  });

  it("accepts a causally complete no-dispatch aggregate and rejects fabricated source IDs", async () => {
    database = new PGlite();
    await database.exec(await readFile(baseSchema, "utf8"));
    await database.exec(`
      ALTER TABLE creative_media ADD COLUMN quota_ledger_family varchar(8);
      ALTER TABLE creative_media ADD CONSTRAINT creative_media_quota_ledger_family_check
        CHECK (quota_ledger_family IS NULL OR quota_ledger_family IN ('legacy','pilot'));
    `);
    await database.exec(await readFile(terminalSchema, "utf8"));
    const workspaceId = "00000000-0000-4000-8000-000000000201";
    const actorId = "00000000-0000-4000-8000-000000000202";
    const leaseToken = "00000000-0000-4000-8000-000000000203";
    const {
      rows: [quote],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,capability_version,expires_at)
       VALUES ($1,$2,'image','{}'::jsonb,repeat('b',64),'never-dispatched-v1',now()+interval '1 hour') RETURNING id`,
      [workspaceId, actorId],
    );
    const {
      rows: [job],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_jobs(workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,
        idempotency_key,request_hash,provider_client_ref,reservation_id,settlement_state,
        output_quota_reservation_id,output_quota_key,output_quota_bytes,output_quota_state)
       VALUES ($1,$2,$3,'image','{}'::jsonb,repeat('b',64),'two','request','creative:job-two',
        'credit-op','reserved','byte-op','creative:pilot-output:job-two',10485760,'reserved') RETURNING id`,
      [workspaceId, actorId, quote.id],
    );
    await database.query(
      `UPDATE creative_jobs SET lease_token=$3,lease_until=clock_timestamp()+interval '1 minute',claim_fence=claim_fence+1
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id, leaseToken],
    );
    const transaction = {
      async unsafe<T extends Record<string, unknown>>(
        query: string,
        values: readonly unknown[] = [],
      ) {
        const result = await database!.query<T>(query, [...values]);
        return result.rows;
      },
    } as CreativeSqlTransaction;
    const excluded = await appendCreativeGenerationReceipt(transaction, {
      workspaceId,
      jobId: job.id,
      receiptType: "never_dispatched",
      claimFence: 1,
      leaseToken,
      payload: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "b".repeat(64),
        operation: "image",
      },
    });
    await expect(
      database.query(
        `INSERT INTO creative_generation_receipts
          (workspace_id,job_id,receipt_type,claim_fence,claim_token,provider_key,
           provider_client_ref,payload,receipt_hash)
         VALUES ($1,$2,'dispatch_intent',1,$3,'replicate','creative:job-two','{}'::jsonb,repeat('d',64))`,
        [workspaceId, job.id, leaseToken],
      ),
    ).rejects.toThrow("dispatch exclusion");
    await database.query(
      `UPDATE creative_jobs SET settlement_state='release_pending'
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id],
    );
    const payload = {
      outcome: "released",
      kind: "never_dispatched",
      workspaceId,
      jobId: job.id,
      actorId,
      inputHash: "b".repeat(64),
      operation: "image",
      billingOperationId: "credit-op",
      outputReservationId: "byte-op",
      dispatchReceiptId: null,
      providerReceiptId: null,
      outputReceiptId: null,
      provider: null,
      providerKey: null,
      providerJobId: null,
      clientReference: null,
      modelVersion: null,
      dispatchExclusionReceiptId: excluded.id,
      deletionReceiptIds: [],
      sourceReceiptIds: [excluded.id],
      sourceReceiptHashes: [excluded.receiptHash],
      object: null,
    };
    const insertAggregate = (
      aggregatePayload: Record<string, unknown>,
      attemptKey = "terminal:released:never_dispatched",
    ) =>
      database!.query(
        `INSERT INTO creative_generation_receipts
          (workspace_id,job_id,receipt_type,attempt_key,claim_fence,claim_token,payload,receipt_hash)
         VALUES ($1,$2,'terminal_proof',$3,1,$4,$5::jsonb,$6)`,
        [
          workspaceId,
          job.id,
          attemptKey,
          leaseToken,
          JSON.stringify(aggregatePayload),
          generationAggregateReceiptHash(aggregatePayload),
        ],
      );
    await expect(insertAggregate(payload)).resolves.toBeDefined();
    await expect(
      insertAggregate({
        ...payload,
        sourceReceiptIds: ["00000000-0000-4000-8000-000000000299"],
      }),
    ).rejects.toThrow("aggregate source reference");

    const rogueWorkspaceId = "00000000-0000-4000-8000-000000000211";
    const rogueActorId = "00000000-0000-4000-8000-000000000212";
    const rogueToken = "00000000-0000-4000-8000-000000000213";
    const {
      rows: [rogueQuote],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,capability_version,expires_at)
       VALUES ($1,$2,'image','{"model":"image-v1"}'::jsonb,repeat('f',64),'pinned-v1',clock_timestamp()+interval '1 hour') RETURNING id`,
      [rogueWorkspaceId, rogueActorId],
    );
    const {
      rows: [rogueJob],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_jobs(workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,
        idempotency_key,request_hash,provider_client_ref,provider_key,provider_external_id,reservation_id,
        settlement_state,execution_state,output_quota_reservation_id,output_quota_key,output_quota_bytes,
        output_quota_state,result_manifest)
       VALUES ($1,$2,$3,'image','{"model":"image-v1"}'::jsonb,repeat('f',64),'four','request',
        'creative:rogue','replicate','provider-rogue','credit-op-rogue','capture_pending','output_verified',
        'byte-op-rogue','creative:pilot-output:rogue',10485760,'reserved','{"objects":[]}'::jsonb) RETURNING id`,
      [rogueWorkspaceId, rogueActorId, rogueQuote.id],
    );
    await database.query(
      `UPDATE creative_jobs SET lease_token=$3,lease_until=clock_timestamp()+interval '1 minute',claim_fence=claim_fence+1
        WHERE workspace_id=$1 AND id=$2`,
      [rogueWorkspaceId, rogueJob.id, rogueToken],
    );
    const rogueObservation = await database.query<{ id: string }>(
      `INSERT INTO creative_generation_receipts
        (workspace_id,job_id,receipt_type,attempt_key,claim_fence,claim_token,provider_key,
         provider_client_ref,provider_external_id,payload,receipt_hash)
       VALUES ($1,$2,'provider_observation','poll:rogue',1,$3,'replicate','creative:rogue','provider-rogue',
        jsonb_build_object('workspaceId',$1::uuid::text,'jobId',$2::uuid::text,'actorId',$4::uuid::text,'inputHash',repeat('f',64),
          'operation','image','modelVersion','pinned-v1','status','succeeded','authenticated',true,
          'observedAt','2026-11-05T00:00:00.000Z','outputCount',1),repeat('f',64)) RETURNING id`,
      [rogueWorkspaceId, rogueJob.id, rogueToken, rogueActorId],
    );
    const rogueObject = {
      assetId: "00000000-0000-4000-8000-000000000214",
      objectKey: `creative/generated/${rogueWorkspaceId}/${rogueJob.id}/put:rogue`,
      objectVersion: "version-rogue",
      checksumSha256: "f".repeat(64),
      byteSize: "16",
    };
    const rogueOutput = await database.query<{ id: string }>(
      `INSERT INTO creative_generation_receipts
        (workspace_id,job_id,receipt_type,attempt_key,claim_fence,claim_token,object_key,object_version,payload,receipt_hash)
       VALUES ($1,$2,'output_put_confirmed','put:rogue',1,$3,$4,$5,
        jsonb_build_object('workspaceId',$1::uuid::text,'jobId',$2::uuid::text,'actorId',$6::uuid::text,'inputHash',repeat('f',64),
          'operation','image','intentReceiptId','00000000-0000-4000-8000-000000000299',
          'assetId',$7::uuid::text,'checksumSha256',repeat('f',64),'byteSize',16),repeat('a',64)) RETURNING id`,
      [
        rogueWorkspaceId,
        rogueJob.id,
        rogueToken,
        rogueObject.objectKey,
        rogueObject.objectVersion,
        rogueActorId,
        rogueObject.assetId,
      ],
    );
    const rogueSources = await database.query<{
      id: string;
      receipt_hash: string;
    }>(
      `SELECT id,receipt_hash FROM creative_generation_receipts WHERE workspace_id=$1 AND job_id=$2
        AND receipt_type <> 'terminal_proof' ORDER BY receipt_sequence`,
      [rogueWorkspaceId, rogueJob.id],
    );
    const forgedCapture = {
      outcome: "captured",
      kind: "captured_output",
      workspaceId: rogueWorkspaceId,
      jobId: rogueJob.id,
      actorId: rogueActorId,
      inputHash: "f".repeat(64),
      operation: "image",
      billingOperationId: "credit-op-rogue",
      outputReservationId: "byte-op-rogue",
      dispatchReceiptId: null,
      providerReceiptId: rogueObservation.rows[0]?.id,
      outputReceiptId: rogueOutput.rows[0]?.id,
      provider: {
        provider: "replicate",
        providerJobId: "provider-rogue",
        clientReference: "creative:rogue",
        modelVersion: "pinned-v1",
        receiptId: rogueObservation.rows[0]?.id,
        receiptHash: "f".repeat(64),
      },
      providerKey: "replicate",
      providerJobId: "provider-rogue",
      clientReference: "creative:rogue",
      modelVersion: "pinned-v1",
      dispatchExclusionReceiptId: null,
      deletionReceiptIds: [],
      sourceReceiptIds: rogueSources.rows.map((row) => row.id),
      sourceReceiptHashes: rogueSources.rows.map((row) => row.receipt_hash),
      object: { ...rogueObject, writeReceiptId: rogueOutput.rows[0]?.id },
    };
    await expect(
      database.query(
        `INSERT INTO creative_generation_receipts
          (workspace_id,job_id,receipt_type,attempt_key,claim_fence,claim_token,payload,receipt_hash)
         VALUES ($1,$2,'terminal_proof','terminal:captured:forged',1,$3,$4::jsonb,$5)`,
        [
          rogueWorkspaceId,
          rogueJob.id,
          rogueToken,
          JSON.stringify(forgedCapture),
          generationAggregateReceiptHash(forgedCapture),
        ],
      ),
    ).rejects.toThrow("provider binding is invalid");
  });

  it("reprojects a matching historical quota effect under the current claim fence", async () => {
    database = new PGlite();
    await database.exec(await readFile(baseSchema, "utf8"));
    await database.exec(`
      ALTER TABLE creative_media ADD COLUMN quota_ledger_family varchar(8);
      ALTER TABLE creative_media ADD CONSTRAINT creative_media_quota_ledger_family_check
        CHECK (quota_ledger_family IS NULL OR quota_ledger_family IN ('legacy','pilot'));
    `);
    await database.exec(await readFile(terminalSchema, "utf8"));
    await database.exec(`
      CREATE TABLE billing_pilot_generated_output_allocations (
        id uuid PRIMARY KEY, reservation_id text NOT NULL, workspace_id uuid NOT NULL,
        job_id uuid NOT NULL, actor_id uuid NOT NULL, input_hash text NOT NULL,
        state text NOT NULL, current_effect_id uuid NOT NULL
      );
      CREATE TABLE billing_pilot_generated_output_effects (
        id uuid PRIMARY KEY, allocation_id uuid NOT NULL, kind text NOT NULL,
        terminal_receipt_id uuid NOT NULL, terminal_receipt_hash text NOT NULL, job_fence bigint NOT NULL
      );
    `);
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      "test-internal-job-token-012345678901234567890",
    );
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    const workspaceId = "00000000-0000-4000-8000-000000000301";
    const actorId = "00000000-0000-4000-8000-000000000302";
    const firstToken = "00000000-0000-4000-8000-000000000303";
    const currentToken = "00000000-0000-4000-8000-000000000304";
    const {
      rows: [quote],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,capability_version,expires_at)
       VALUES ($1,$2,'image','{}'::jsonb,repeat('e',64),'no-dispatch-v1',clock_timestamp()+interval '1 hour') RETURNING id`,
      [workspaceId, actorId],
    );
    const {
      rows: [job],
    } = await database.query<{ id: string }>(
      `INSERT INTO creative_jobs(workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,
        idempotency_key,request_hash,provider_client_ref,reservation_id,settlement_state,
        output_quota_reservation_id,output_quota_key,output_quota_bytes,output_quota_state)
       VALUES ($1,$2,$3,'image','{}'::jsonb,repeat('e',64),'three','request','creative:job-three',
        'credit-op-three','reserved','byte-op-three','creative:pilot-output:job-three',10485760,'reserved') RETURNING id`,
      [workspaceId, actorId, quote.id],
    );
    await database.query(
      `UPDATE creative_jobs SET lease_token=$3,lease_until=clock_timestamp()+interval '1 minute',claim_fence=claim_fence+1
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id, firstToken],
    );
    const transaction = {
      async unsafe<T extends Record<string, unknown>>(
        query: string,
        values: readonly unknown[] = [],
      ) {
        const result = await database!.query<T>(query, [...values]);
        return result.rows;
      },
    } as CreativeSqlTransaction;
    const excluded = await appendCreativeGenerationReceipt(transaction, {
      workspaceId,
      jobId: job.id,
      receiptType: "never_dispatched",
      claimFence: 1,
      leaseToken: firstToken,
      payload: {
        workspaceId,
        jobId: job.id,
        actorId,
        inputHash: "e".repeat(64),
        operation: "image",
      },
    });
    await database.query(
      `UPDATE creative_jobs SET settlement_state='release_pending'
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id],
    );
    const drizzleDb = drizzle(database);
    const appTx = drizzleDb as unknown as AppTx;
    const capability = serviceCapabilityForCli("creative.jobs.run");
    const binding = createCreativeGeneratedOutputTerminalEvidenceBinding();
    const firstClaim = {
      workspaceId,
      jobId: job.id,
      leaseToken: firstToken,
      fence: 1,
    };
    const firstProof = await binding.lockTerminal(
      appTx,
      capability,
      firstClaim,
      "release",
    );
    const allocationId = "00000000-0000-4000-8000-000000000305";
    const effectId = "00000000-0000-4000-8000-000000000306";
    await database.query(
      `INSERT INTO billing_pilot_generated_output_allocations
        (id,reservation_id,workspace_id,job_id,actor_id,input_hash,state,current_effect_id)
       VALUES ($1,'byte-op-three',$2,$3,$4,repeat('e',64),'released',$5)`,
      [allocationId, workspaceId, job.id, actorId, effectId],
    );
    await database.query(
      `INSERT INTO billing_pilot_generated_output_effects
        (id,allocation_id,kind,terminal_receipt_id,terminal_receipt_hash,job_fence)
       VALUES ($1,$2,'release_held',$3,$4,1)`,
      [effectId, allocationId, firstProof.receiptId, firstProof.receiptHash],
    );
    await database.query(
      `UPDATE creative_jobs SET lease_token=$3,lease_until=clock_timestamp()+interval '1 minute',claim_fence=claim_fence+1
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id, currentToken],
    );
    const currentClaim = {
      workspaceId,
      jobId: job.id,
      leaseToken: currentToken,
      fence: 2,
    };
    const currentProof = await binding.lockTerminal(
      appTx,
      capability,
      currentClaim,
      "release",
    );
    expect(currentProof.receiptId).toBe(firstProof.receiptId);
    await binding.projectTerminal(appTx, currentProof, "released");
    const projected = await database.query<{ output_quota_state: string }>(
      `SELECT output_quota_state FROM creative_jobs WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, job.id],
    );
    expect(projected.rows[0]?.output_quota_state).toBe("released");
    await database.query(
      `UPDATE billing_pilot_generated_output_effects SET job_fence=3 WHERE id=$1`,
      [effectId],
    );
    await expect(
      binding.projectTerminal(appTx, currentProof, "released"),
    ).rejects.toThrow("does not match its terminal effect and receipt");
    expect(excluded.id).toEqual(expect.any(String));
  });
});
