import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { vector } from "@electric-sql/pglite-pgvector";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { createCreativePilotStorageEvidenceBinding } from "@/modules/creative/infrastructure/media/pilot-storage-evidence";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import { createCreativePilotGeneratedOutputEvidenceBinding } from "@/modules/creative/infrastructure/pilot-generated-output-evidence";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import type {
  GeneratedOutputClaim,
  GeneratedOutputTerminalProof,
} from "../application/generated-output-terminal";
import { beginPilotEnrollmentInTransaction } from "../application/pilot-service";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";
import { createBillingPilotGeneratedOutputQuota } from "./pilot-generated-output-quota";
import {
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
} from "./pilot-repository";
import { createBillingPilotStorageQuota } from "./pilot-storage-quota";

vi.mock("server-only", () => ({}));

describe("Pilot generated-output hold on shared storage.bytes usage", () => {
  const client = new PGlite({ extensions: { vector, pgcrypto } });
  const db = drizzle(client);
  const quota = createBillingPilotGeneratedOutputQuota(
    createCreativePilotGeneratedOutputEvidenceBinding(),
  );
  let terminalProof: GeneratedOutputTerminalProof | null = null;
  type FixtureReceipt = {
    id: string;
    type: string;
    attempt: string | null;
    providerKey: string | null;
    clientRef: string | null;
    externalId: string | null;
    objectKey: string | null;
    objectVersion: string | null;
    providerRequestId: string | null;
    payload: Record<string, unknown>;
    hash: string;
    sequence: number;
  };
  const fixtureReceipts = new Map<string, FixtureReceipt[]>();
  let nextFixtureReceiptSequence = 0;
  const terminalQuota = createBillingPilotGeneratedOutputQuota(
    createCreativePilotGeneratedOutputEvidenceBinding(),
    {
      lockTerminal: async (tx, _capability, claim, outcome) => {
        if (!terminalProof)
          throw new Error("terminal proof fixture unavailable");
        if (terminalProof.claim.jobId !== claim.jobId)
          throw new Error("claim mismatch in terminal test fixture");
        void outcome;
        const proof = terminalProof;
        const provider = "provider" in proof ? proof.provider : null;
        const object = "object" in proof ? proof.object : null;
        await (tx as unknown as AppTx).execute(sql`
          UPDATE creative_jobs SET reservation_id=${proof.billingOperationId},
            claim_fence=${claim.fence},lease_token=${claim.leaseToken},
            lease_until=clock_timestamp()+interval '1 hour',
            provider_key=${"provider" in proof ? proof.provider.provider : null},
            provider_external_id=${"provider" in proof ? proof.provider.providerJobId : null}
          WHERE workspace_id=${proof.intent.workspaceId} AND id=${proof.intent.jobId}
        `);
        const key = `${proof.intent.workspaceId}:${proof.intent.jobId}`;
        const sourceRows = [...(fixtureReceipts.get(key) ?? [])];
        const newRows: FixtureReceipt[] = [];
        const sourceBase = {
          workspaceId: proof.intent.workspaceId,
          jobId: proof.intent.jobId,
          actorId: proof.intent.actorId,
          inputHash: proof.intent.inputHash,
          operation: proof.intent.operation,
        };
        if (proof.kind === "never_dispatched" && sourceRows.length === 0) {
          newRows.push({
            id: proof.dispatchExclusionReceiptId,
            type: "never_dispatched",
            attempt: null,
            providerKey: null,
            clientRef: null,
            externalId: null,
            objectKey: null,
            objectVersion: null,
            providerRequestId: null,
            payload: sourceBase,
            hash: "",
            sequence: 0,
          });
        } else if (provider) {
          const dispatchId = randomUUID();
          if (!sourceRows.some((row) => row.type === "dispatch_intent")) {
            newRows.push({
              id: dispatchId,
              type: "dispatch_intent",
              attempt: "dispatch:1",
              providerKey: provider.provider,
              clientRef: provider.clientReference,
              externalId: null,
              objectKey: null,
              objectVersion: null,
              providerRequestId: null,
              payload: {
                ...sourceBase,
                clientReference: provider.clientReference,
                modelVersion: provider.modelVersion,
              },
              hash: "",
              sequence: 0,
            });
            newRows.push({
              id: provider.receiptId,
              type: "provider_observation",
              attempt: "provider:terminal:1",
              providerKey: provider.provider,
              clientRef: provider.clientReference,
              externalId: provider.providerJobId,
              objectKey: null,
              objectVersion: null,
              providerRequestId: provider.providerJobId,
              payload: {
                ...sourceBase,
                authenticated: true,
                modelVersion: provider.modelVersion,
                status:
                  proof.kind === "terminal_no_output" ? "failed" : "succeeded",
                outputCount: proof.kind === "terminal_no_output" ? 0 : 1,
                observedAt: "2026-11-05T00:00:00.000Z",
              },
              hash: "",
              sequence: 0,
            });
          }
          if (
            object &&
            !sourceRows.some((row) => row.type === "output_put_confirmed")
          ) {
            const intentId = randomUUID();
            const attemptKey = `put:${proof.intent.jobId}:1`;
            newRows.push({
              id: intentId,
              type: "output_put_intent",
              attempt: attemptKey,
              providerKey: null,
              clientRef: null,
              externalId: null,
              objectKey: object.objectKey,
              objectVersion: null,
              providerRequestId: null,
              payload: {
                ...sourceBase,
                assetId: object.assetId,
                objectKey: object.objectKey,
                checksumSha256: object.checksumSha256,
                byteSize: Number(object.byteSize),
                writeAttemptKey: attemptKey,
              },
              hash: "",
              sequence: 0,
            });
            newRows.push({
              id: object.writeReceiptId,
              type: "output_put_confirmed",
              attempt: attemptKey,
              providerKey: null,
              clientRef: null,
              externalId: null,
              objectKey: object.objectKey,
              objectVersion: object.objectVersion,
              providerRequestId: null,
              payload: {
                ...sourceBase,
                intentReceiptId: intentId,
                assetId: object.assetId,
                checksumSha256: object.checksumSha256,
                byteSize: Number(object.byteSize),
                writeAttemptKey: attemptKey,
              },
              hash: "",
              sequence: 0,
            });
          }
          if (proof.kind === "deleted_output" && object) {
            const attemptKey = `put:${proof.intent.jobId}:1`;
            const deleteIntentId = randomUUID();
            const deleteId = proof.deletionReceiptIds[0];
            newRows.push({
              id: deleteIntentId,
              type: "output_delete_intent",
              attempt: attemptKey,
              providerKey: null,
              clientRef: null,
              externalId: null,
              objectKey: object.objectKey,
              objectVersion: object.objectVersion,
              providerRequestId: null,
              payload: {
                ...sourceBase,
                objectKey: object.objectKey,
                objectVersion: object.objectVersion,
              },
              hash: "",
              sequence: 0,
            });
            newRows.push({
              id: deleteId,
              type: "output_delete_confirmed",
              attempt: attemptKey,
              providerKey: null,
              clientRef: null,
              externalId: null,
              objectKey: object.objectKey,
              objectVersion: object.objectVersion,
              providerRequestId: `delete:${deleteId}`,
              payload: {
                ...sourceBase,
                deleteIntentReceiptId: deleteIntentId,
                outcome: "deleted",
              },
              hash: "",
              sequence: 0,
            });
          }
        }
        for (const row of newRows) {
          nextFixtureReceiptSequence += 1;
          row.sequence = nextFixtureReceiptSequence;
          row.hash =
            row.type === "provider_observation" && provider
              ? provider.receiptHash
              : nextFixtureReceiptSequence.toString(16).padStart(64, "0");
          await (tx as unknown as AppTx).execute(sql`
            INSERT INTO creative_generation_receipts(
              id,workspace_id,job_id,receipt_type,attempt_key,claim_fence,claim_token,
              provider_key,provider_client_ref,provider_external_id,object_key,object_version,
              provider_request_id,payload,receipt_hash,receipt_sequence
            ) VALUES (
              ${row.id},${proof.intent.workspaceId},${proof.intent.jobId},${row.type},${row.attempt},
              ${proof.receiptFence},${proof.claim.leaseToken},${row.providerKey},${row.clientRef},
              ${row.externalId},${row.objectKey},${row.objectVersion},${row.providerRequestId},
              ${JSON.stringify(row.payload)}::jsonb,${row.hash},${row.sequence}
            ) ON CONFLICT(id) DO NOTHING
          `);
        }
        sourceRows.push(...newRows);
        sourceRows.sort((left, right) => left.sequence - right.sequence);
        fixtureReceipts.set(key, sourceRows);
        const sourceReceiptHashes = sourceRows.map((row) => row.hash);
        const terminalPayload = {
          kind: proof.kind,
          outcome:
            proof.kind === "captured_output"
              ? "captured"
              : proof.kind === "deleted_output"
                ? "storage_deleted"
                : "released",
          workspaceId: proof.intent.workspaceId,
          jobId: proof.intent.jobId,
          actorId: proof.intent.actorId,
          inputHash: proof.intent.inputHash,
          operation: proof.intent.operation,
          billingOperationId: proof.billingOperationId,
          outputReservationId: proof.intent.reservationId,
          dispatchReceiptId:
            sourceRows.find((row) => row.type === "dispatch_intent")?.id ??
            null,
          providerReceiptId: provider?.receiptId ?? null,
          outputReceiptId: object?.writeReceiptId ?? null,
          provider: provider ?? null,
          providerKey: provider?.provider ?? null,
          providerJobId: provider?.providerJobId ?? null,
          clientReference: provider?.clientReference ?? null,
          modelVersion: provider?.modelVersion ?? null,
          dispatchExclusionReceiptId:
            proof.kind === "never_dispatched"
              ? proof.dispatchExclusionReceiptId
              : null,
          deletionReceiptIds:
            "deletionReceiptIds" in proof ? proof.deletionReceiptIds : [],
          sourceReceiptIds: sourceRows.map((row) => row.id),
          sourceReceiptHashes,
          object: object ?? null,
        };
        await (tx as unknown as AppTx).execute(sql`
          INSERT INTO creative_generation_receipts(
            id,workspace_id,job_id,receipt_type,attempt_key,claim_fence,claim_token,
            provider_key,provider_client_ref,provider_external_id,object_key,
            object_version,provider_request_id,payload,receipt_hash,receipt_sequence
          ) VALUES (
            ${proof.receiptId},${proof.intent.workspaceId},${proof.intent.jobId},'terminal_proof',
            ${`terminal:${terminalPayload.outcome}:${proof.kind}`},
            ${claim.fence},${proof.claim.leaseToken},
            ${provider?.provider ?? null},${provider?.clientReference ?? null},
            ${provider?.providerJobId ?? null},${object?.objectKey ?? null},
            ${object?.objectVersion ?? null},${provider?.providerJobId ?? null},
            ${JSON.stringify(terminalPayload)}::jsonb,${proof.receiptHash},${++nextFixtureReceiptSequence}
          ) ON CONFLICT(workspace_id,job_id,id) DO NOTHING
        `);
        return terminalProof;
      },
      projectTerminal: async (tx, proof, state) => {
        await (tx as unknown as AppTx).execute(sql`
          UPDATE creative_jobs SET output_quota_state=${state}
          WHERE workspace_id=${proof.intent.workspaceId} AND id=${proof.intent.jobId}
        `);
      },
    },
  );
  const uploadQuota = createBillingPilotStorageQuota(
    createCreativePilotStorageEvidenceBinding(),
  );
  function makeActor(): Actor {
    const userId = randomUUID();
    return {
      userId,
      clerkUserId: `generated-output-${userId}`,
      sessionId: "pilot-generated-output-fixture",
    } as Actor;
  }

  beforeAll(async () => {
    const migrationsFolder = fileURLToPath(
      new URL("../../../../drizzle/", import.meta.url),
    );
    const journal = JSON.parse(
      await readFile(`${migrationsFolder}/meta/_journal.json`, "utf8"),
    ) as { entries: { tag: string }[] };
    const terminalIndex = journal.entries.findIndex(
      (entry) => entry.tag === "0020_generated_output_terminal",
    );
    if (terminalIndex < 0)
      throw new Error(
        "Canonical generated-output terminal migration is missing",
      );
    // This focused Billing fixture intentionally stops at 0019, before the real
    // Creative receipt guards in 0020. The fallback below installs a documented
    // trusted-producer boundary mock for Billing-only quota behavior.
    for (const entry of journal.entries.slice(0, terminalIndex))
      await client.exec(
        await readFile(`${migrationsFolder}/${entry.tag}.sql`, "utf8"),
      );
    const terminalDdlInstalled = await client.query<{ present: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='billing_pilot_generated_output_terminal_receipt_fk') AS present`,
    );
    if (!terminalDdlInstalled.rows[0]?.present) {
      // Isolated Billing fixture: Creative terminal-receipt DDL is intentionally
      // mocked here, but the worker claim fields read by Billing's SQL guard are real.
      await client.exec(`
        ALTER TABLE creative_jobs
          ADD COLUMN IF NOT EXISTS claim_fence bigint NOT NULL DEFAULT 0
            CHECK (claim_fence >= 0);
        DO $$ BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname='creative_jobs_terminal_fixture_lease_pair_check'
          ) THEN
            ALTER TABLE creative_jobs
              ADD CONSTRAINT creative_jobs_terminal_fixture_lease_pair_check
              CHECK ((lease_token IS NULL) = (lease_until IS NULL));
          END IF;
        END $$;
      `);
      const receiptTable = await client.query<{ present: boolean }>(
        `SELECT to_regclass('creative_generation_receipts') IS NOT NULL AS present`,
      );
      if (!receiptTable.rows[0]?.present)
        await client.exec(`
          CREATE TABLE creative_generation_receipts(
            id uuid NOT NULL, workspace_id uuid NOT NULL, job_id uuid NOT NULL,
            receipt_type varchar(32) NOT NULL, attempt_key text,
            claim_fence bigint NOT NULL, claim_token text NOT NULL,
            provider_key text, provider_client_ref text, provider_external_id text,
            object_key text, object_version text, provider_request_id text,
            payload jsonb NOT NULL, receipt_hash varchar(64) NOT NULL,
            receipt_sequence bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY(id), UNIQUE(workspace_id,job_id,id),
            CHECK(receipt_hash ~ '^[0-9a-f]{64}$')
          )
        `);
      await client.exec(
        await readFile(
          fileURLToPath(
            new URL("./pilot-generated-output-terminal.sql", import.meta.url),
          ),
          "utf8",
        ),
      );
    }
    expect(
      (
        await client.query<{ present: boolean }>(
          "SELECT to_regclass('billing_pilot_generated_output_allocations') IS NOT NULL AS present",
        )
      ).rows[0]?.present,
    ).toBe(true);
    await db.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );
  }, 60000);

  afterAll(async () => {
    await client.close();
  });

  async function workspace(enrollWorkspace = true, unavailableOpening = false) {
    const owner = makeActor();
    const id = randomUUID();
    await client.query(
      `INSERT INTO users(id,email,clerk_user_id) VALUES ($1,$2,$3)`,
      [
        owner.userId,
        `${owner.userId}@generated-output.invalid`,
        owner.clerkUserId,
      ],
    );
    await client.exec(
      `BEGIN; INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES ('${id}','Generated output fixture','${owner.userId}'); INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${id}','${owner.userId}'); COMMIT`,
    );
    if (!enrollWorkspace) return { id, owner };
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const enrollmentLock = await beginPilotEnrollmentInTransaction(
        appTx,
        owner,
      );
      const ownerContext = await requireWorkspaceInTransaction(
        appTx,
        owner,
        id,
        "owner",
      );
      const operationId = randomUUID();
      await recordPilotOwnerEnrollmentIntentInTransaction(
        appTx,
        owner,
        id,
        operationId,
        {
          policyVersion: PILOT_POLICY_VERSION,
          policyHash: PILOT_POLICY_HASH,
          disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
        },
      );
      await grantPilotWorkspaceInTransaction(
        appTx,
        ownerContext,
        { source: "owner_enrollment", operationId },
        enrollmentLock,
        {
          "storage.bytes": unavailableOpening
            ? {
                ...createCreativePilotStorageOpeningCollector(),
                async collectInTransaction() {
                  throw new Error("opening evidence unavailable");
                },
              }
            : createCreativePilotStorageOpeningCollector(),
        },
      );
    });
    return { id, owner };
  }

  async function job(
    workspace: { id: string; owner: Actor },
    input: {
      operation?: "image" | "video";
      actorId?: string;
      inputHash?: string;
    } = {},
  ) {
    const jobId = randomUUID();
    const quoteId = randomUUID();
    const ownerId = input.actorId ?? workspace.owner.userId;
    const operation = input.operation ?? "image";
    const inputHash = input.inputHash ?? "a".repeat(64);
    const inputSnapshot = JSON.stringify({ prompt: "fixture" });
    await client.query(
      `INSERT INTO creative_quotes(id,workspace_id,actor_id,operation,input_snapshot,input_hash,billing_quote_id,price,capability_version,expires_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,'{}'::jsonb,'fixture',now()+interval '1 day')`,
      [
        quoteId,
        workspace.id,
        ownerId,
        operation,
        inputSnapshot,
        inputHash,
        `billing-${quoteId}`,
      ],
    );
    await client.query(
      `INSERT INTO creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,execution_state,settlement_state,provider_client_ref,reservation_id) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,'queued','reserved',$10,$11)`,
      [
        jobId,
        workspace.id,
        ownerId,
        quoteId,
        operation,
        inputSnapshot,
        inputHash,
        `fixture:${jobId}`,
        "b".repeat(64),
        `creative:${jobId}`,
        `credit-${jobId}`,
      ],
    );
    return jobId;
  }

  function outputProof(
    workspaceId: string,
    jobId: string,
    actorId: string,
    claim: GeneratedOutputClaim,
    reservationId: string,
    byteSize = "2048",
  ): GeneratedOutputTerminalProof {
    return {
      authority: "creative_generated_output_receipt_v1",
      kind: "captured_output",
      intent: {
        workspaceId,
        jobId,
        actorId,
        inputHash: "a".repeat(64),
        operation: "image",
        executionState: "output_verified",
        settlementState: "capture_pending",
        reservationId,
        reservationKey: `creative:pilot-output:${jobId}`,
        reservationBytes: "10485760",
        quotaState: "reserved",
      },
      claim,
      billingOperationId: randomUUID(),
      receiptId: randomUUID(),
      receiptHash: "b".repeat(64),
      receiptFence: claim.fence,
      provider: {
        provider: "fixture-provider",
        providerJobId: randomUUID(),
        clientReference: `creative:${jobId}`,
        modelVersion: "fixture-model@1",
        receiptId: randomUUID(),
        receiptHash: "c".repeat(64),
      },
      object: {
        assetId: randomUUID(),
        objectKey: `creative/private/${workspaceId}/generated/${jobId}/attempt-1`,
        objectVersion: "version-1",
        checksumSha256: "d".repeat(64),
        byteSize,
        writeReceiptId: randomUUID(),
      },
    };
  }

  function neverDispatchedProof(
    workspaceId: string,
    jobId: string,
    actorId: string,
    claim: GeneratedOutputClaim,
    reservationId: string,
  ): GeneratedOutputTerminalProof {
    return {
      authority: "creative_generated_output_receipt_v1",
      kind: "never_dispatched",
      intent: {
        workspaceId,
        jobId,
        actorId,
        inputHash: "a".repeat(64),
        operation: "image",
        executionState: "failed_definitive",
        settlementState: "release_pending",
        reservationId,
        reservationKey: `creative:pilot-output:${jobId}`,
        reservationBytes: "10485760",
        quotaState: "reserved",
      },
      claim,
      billingOperationId: randomUUID(),
      receiptId: randomUUID(),
      receiptHash: "e".repeat(64),
      receiptFence: claim.fence,
      dispatchExclusionReceiptId: randomUUID(),
    };
  }

  function terminalNoOutputProof(
    workspaceId: string,
    jobId: string,
    actorId: string,
    claim: GeneratedOutputClaim,
    reservationId: string,
  ): GeneratedOutputTerminalProof {
    const success = outputProof(
      workspaceId,
      jobId,
      actorId,
      claim,
      reservationId,
    );
    if (!("provider" in success))
      throw new Error("successful output fixture lost provider evidence");
    return {
      authority: success.authority,
      kind: "terminal_no_output",
      intent: {
        ...success.intent,
        executionState: "failed_definitive",
        settlementState: "release_pending",
      },
      claim,
      billingOperationId: success.billingOperationId,
      receiptId: randomUUID(),
      receiptHash: "f".repeat(64),
      receiptFence: claim.fence,
      provider: success.provider,
      deletionReceiptIds: [],
    };
  }

  function deletedOutputProof(
    success: Extract<GeneratedOutputTerminalProof, { kind: "captured_output" }>,
  ): GeneratedOutputTerminalProof {
    return {
      authority: success.authority,
      kind: "deleted_output",
      intent: { ...success.intent, settlementState: "storage_delete_pending" },
      claim: success.claim,
      billingOperationId: success.billingOperationId,
      receiptId: randomUUID(),
      receiptHash: "9".repeat(64),
      receiptFence: success.receiptFence,
      provider: success.provider,
      object: success.object,
      deletionReceiptIds: [randomUUID()],
    };
  }

  async function hold(
    workspace: { id: string; owner: Actor },
    jobId: string,
    member = workspace.owner,
  ) {
    return db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const context = await requireWorkspaceInTransaction(
        appTx,
        member,
        workspace.id,
        "member",
      );
      return quota.holdInTransaction(appTx, context, {
        workspaceId: workspace.id,
        jobId,
      });
    });
  }

  async function media(workspaceId: string, owner: Actor, bytes = 1048576) {
    const mediaId = randomUUID();
    await client.query(
      `INSERT INTO creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at) VALUES ($1,$2,$3,$4,'library',$5,now()+interval '1 day')`,
      [
        mediaId,
        workspaceId,
        owner.userId,
        `creative/private/${workspaceId}/uploads/${mediaId}`,
        bytes,
      ],
    );
    return { workspaceId, mediaId };
  }

  async function holdUpload(
    workspace: { id: string; owner: Actor },
    locator: { workspaceId: string; mediaId: string },
    member = workspace.owner,
  ) {
    return db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const context = await requireWorkspaceInTransaction(
        appTx,
        member,
        workspace.id,
        "member",
      );
      return uploadQuota.hold(appTx, context, locator);
    });
  }

  it("installs the generated-output current-effect FK as deferred in PostgreSQL", async () => {
    const result = await client.query<{
      condeferrable: boolean;
      condeferred: boolean;
    }>(`
      SELECT condeferrable,condeferred FROM pg_constraint
      WHERE conname='billing_pilot_generated_output_current_effect_fk'
    `);
    expect(result.rows).toEqual([{ condeferrable: true, condeferred: true }]);
  });

  it("conserves old upload holds and generated-output holds in either insertion order", async () => {
    for (const uploadFirst of [true, false]) {
      const fixture = await workspace();
      const jobId = await job(fixture);
      const upload = await media(fixture.id, fixture.owner);
      if (uploadFirst) await holdUpload(fixture, upload);
      await hold(fixture, jobId);
      if (!uploadFirst) await holdUpload(fixture, upload);
      const [usage] = (
        await client.query<{ used: string; held: string }>(
          `SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
          [fixture.id],
        )
      ).rows;
      expect(usage).toEqual({ used: "0", held: "11534336" });
      const [projection] = (
        await client.query<{ upload_used: string; upload_held: string }>(
          `SELECT (SELECT coalesce(sum(g.quantity) FILTER(WHERE g.state='used'),0) FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation WHERE a.workspace_id=$1 AND a.meter='storage.bytes')::text AS upload_used, (SELECT coalesce(sum(g.quantity) FILTER(WHERE g.state='held'),0) FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation WHERE a.workspace_id=$1 AND a.meter='storage.bytes')::text AS upload_held`,
          [fixture.id],
        )
      ).rows;
      const [jobHold] = (
        await client.query<{ held: string }>(
          `SELECT coalesce(sum(requested_bytes) FILTER(WHERE state='held'),0)::text AS held FROM billing_pilot_generated_output_allocations WHERE workspace_id=$1`,
          [fixture.id],
        )
      ).rows;
      expect(BigInt(projection.upload_held) + BigInt(jobHold.held)).toBe(
        BigInt(usage.held),
      );
    }
  });

  it("fails closed when Pilot authority is absent or the storage baseline is unavailable", async () => {
    const missing = await workspace(false);
    const missingJob = await job(missing);
    await expect(hold(missing, missingJob)).rejects.toThrow(
      /authority unavailable/i,
    );
    const unavailable = await workspace(false);
    await expect(workspace(true, true)).rejects.toThrow(
      /opening evidence unavailable/,
    );
    const unavailableJob = await job(unavailable);
    await expect(hold(unavailable, unavailableJob)).rejects.toThrow(
      /authority unavailable/i,
    );
  });

  it("rejects a member whose membership was revoked before the hold", async () => {
    const fixture = await workspace();
    const member = makeActor();
    await client.query(
      `INSERT INTO users(id,email,clerk_user_id) VALUES ($1,$2,$3)`,
      [member.userId, `${member.userId}@fixture.invalid`, member.clerkUserId],
    );
    await client.query(
      `INSERT INTO identity_memberships(workspace_id,user_id) VALUES ($1,$2)`,
      [fixture.id, member.userId],
    );
    const jobId = await job(fixture, { actorId: member.userId });
    await client.query(
      `DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2`,
      [fixture.id, member.userId],
    );
    await expect(hold(fixture, jobId, member)).rejects.toThrow();
  });

  it("reserves the persisted image bound once and replays the same Pilot allocation", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture);
    const first = await hold(fixture, jobId);
    const replay = await hold(fixture, jobId);
    expect(first).toEqual({
      reservationId: replay.reservationId,
      workspaceId: fixture.id,
      jobId,
      requestedBytes: "10485760",
      state: "held",
    });
    const usage = await client.query<{ used: string; held: string }>(
      `SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
      [fixture.id],
    );
    expect(usage.rows[0]).toEqual({ used: "0", held: "10485760" });
    const allocation = await client.query(
      `SELECT job_id,requested_bytes::text,state FROM billing_pilot_generated_output_allocations WHERE job_id=$1`,
      [jobId],
    );
    expect(allocation.rows).toEqual([
      { job_id: jobId, requested_bytes: "10485760", state: "held" },
    ]);
  });

  it("rejects a foreign actor, workspace, missing job, and changed replay binding", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture);
    const foreignActorId = randomUUID();
    await client.query(
      `INSERT INTO users(id,email,clerk_user_id) VALUES ($1,$2,$3)`,
      [
        foreignActorId,
        `${foreignActorId}@fixture.invalid`,
        `actor-${foreignActorId}`,
      ],
    );
    await client.query(
      `INSERT INTO identity_memberships(workspace_id,user_id) VALUES ($1,$2)`,
      [fixture.id, foreignActorId],
    );
    await expect(
      hold(fixture, jobId, {
        ...fixture.owner,
        userId: foreignActorId,
      } as Actor),
    ).rejects.toThrow();
    await expect(
      hold({ ...fixture, id: randomUUID() }, jobId),
    ).rejects.toThrow();
    await expect(hold(fixture, randomUUID())).rejects.toThrow();
    await hold(fixture, jobId);
    await expect(
      client.query(`UPDATE creative_jobs SET input_hash=$2 WHERE id=$1`, [
        jobId,
        "c".repeat(64),
      ]),
    ).rejects.toThrow(/projection/i);
  });

  it("rejects terminal states and fabricated output or no-output receipts", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture);
    await hold(fixture, jobId);
    const [row] = (
      await client.query<{
        allocation_id: string;
        reservation_id: string;
        workspace_id: string;
        grant_id: string;
        job_id: string;
        actor_id: string;
        input_hash: string;
        operation: string;
        requested_bytes: string;
        binding_hash: string;
        previous_effect_id: string;
      }>(
        `SELECT a.id AS allocation_id,a.reservation_id,a.workspace_id,a.grant_id,a.job_id,a.actor_id,a.input_hash,a.operation,a.requested_bytes::text,a.binding_hash,a.current_effect_id AS previous_effect_id FROM billing_pilot_generated_output_allocations a WHERE a.job_id=$1`,
        [jobId],
      )
    ).rows;
    expect(row).toBeDefined();

    await expect(
      client.query(
        `UPDATE billing_pilot_generated_output_allocations SET state='used',actual_bytes=1,version=version+1 WHERE id=$1`,
        [row.allocation_id],
      ),
    ).rejects.toThrow();
    await expect(
      client.query(
        `UPDATE billing_pilot_generated_output_allocations SET state='released',version=version+1 WHERE id=$1`,
        [row.allocation_id],
      ),
    ).rejects.toThrow();

    for (const kind of ["capture", "release_held"] as const) {
      const auditId = randomUUID();
      const effectId = randomUUID();
      await client.query(
        `INSERT INTO identity_audit_events(id,workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata) VALUES ($1,$2,NULL,'system','billing.pilot.generated_output_transition','job',$3,$4::jsonb)`,
        [auditId, fixture.id, jobId, JSON.stringify({ transition: kind })],
      );
      const terminal = kind === "capture";
      await expect(
        client.query(
          `INSERT INTO billing_pilot_generated_output_effects(id,allocation_id,reservation_id,workspace_id,grant_id,job_id,actor_id,input_hash,operation,kind,before_state,after_state,requested_bytes,actual_bytes,binding_hash,object_key,object_version,checksum_sha256,output_effect_id,no_output_effect_id,deletion_effect_id,provider_request_id,evidence_revision,job_fence,previous_effect_id,previous_version,audit_id,result_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'held',$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,1,$23,1,$24,$14)`,
          [
            effectId,
            row.allocation_id,
            row.reservation_id,
            row.workspace_id,
            row.grant_id,
            row.job_id,
            row.actor_id,
            row.input_hash,
            row.operation,
            kind,
            terminal ? "used" : "released",
            row.requested_bytes,
            terminal ? 1 : null,
            row.binding_hash,
            terminal ? "creative/private/fake-output" : null,
            terminal ? "fake-version" : null,
            terminal ? "a".repeat(64) : null,
            terminal ? randomUUID() : null,
            terminal ? null : randomUUID(),
            terminal ? null : randomUUID(),
            terminal ? "fake-provider-request" : null,
            "fabricated-effect-revision",
            row.previous_effect_id,
            auditId,
          ],
        ),
      ).rejects.toThrow(
        /verified aggregate receipt|billing_pilot_generated_output_effects_transition_check/i,
      );
    }

    for (const metadata of [{}, { transition: null }]) {
      const auditId = randomUUID();
      await client.query(
        `INSERT INTO identity_audit_events(id,workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata) VALUES ($1,$2,NULL,'system','billing.pilot.generated_output_transition','job',$3,$4::jsonb)`,
        [auditId, fixture.id, jobId, JSON.stringify(metadata)],
      );
      await expect(
        client.query(
          `INSERT INTO billing_pilot_generated_output_effects(id,allocation_id,reservation_id,workspace_id,grant_id,job_id,actor_id,input_hash,operation,kind,before_state,after_state,requested_bytes,actual_bytes,binding_hash,object_key,object_version,checksum_sha256,output_effect_id,provider_request_id,evidence_revision,job_fence,previous_effect_id,previous_version,audit_id,result_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'capture','held','used',$10,1,$11,'creative/private/fake-output','fake-version',$12,$13,'fake-provider-request','fabricated-effect-revision',1,$14,1,$15,$11)`,
          [
            randomUUID(),
            row.allocation_id,
            row.reservation_id,
            row.workspace_id,
            row.grant_id,
            row.job_id,
            row.actor_id,
            row.input_hash,
            row.operation,
            row.requested_bytes,
            row.binding_hash,
            "a".repeat(64),
            randomUUID(),
            row.previous_effect_id,
            auditId,
          ],
        ),
      ).rejects.toThrow(/effect is not bound to persisted Pilot job evidence/i);
    }
  });

  it("rejects missing, cleared, or drifted Creative reservation projection on replay", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture);
    await expect(
      client.query(
        `UPDATE creative_jobs SET output_quota_key='unexpected',output_quota_bytes=10485760 WHERE id=$1`,
        [jobId],
      ),
    ).rejects.toThrow(/without Pilot allocation/i);

    const held = await hold(fixture, jobId);
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`
          UPDATE creative_jobs SET output_quota_reservation_id=NULL,
            output_quota_key=NULL,output_quota_bytes=NULL,output_quota_state='none'
          WHERE id=${jobId}
        `);
      }),
    ).rejects.toThrow(
      /projection does not match its held generated-output allocation/i,
    );
    const [afterRollback] = (
      await client.query<{ output_quota_reservation_id: string }>(
        `SELECT output_quota_reservation_id FROM creative_jobs WHERE id=$1`,
        [jobId],
      )
    ).rows;
    expect(afterRollback.output_quota_reservation_id).toBe(held.reservationId);

    await expect(
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        await tx.execute(sql`
          UPDATE creative_jobs SET output_quota_bytes=1 WHERE id=${jobId}
        `);
        const context = await requireWorkspaceInTransaction(
          appTx,
          fixture.owner,
          fixture.id,
          "member",
        );
        await quota.holdInTransaction(appTx, context, {
          workspaceId: fixture.id,
          jobId,
        });
      }),
    ).rejects.toThrow(/replay changed job binding/i);
    await expect(
      client.query(
        `UPDATE creative_jobs SET output_quota_bytes=1 WHERE id=$1`,
        [jobId],
      ),
    ).rejects.toThrow(
      /projection does not match its held generated-output allocation/i,
    );
    expect(await hold(fixture, jobId)).toEqual(held);
  });

  it("rolls back the reservation, effect, job binding, and usage together", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture);
    await expect(
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const context = await requireWorkspaceInTransaction(
          appTx,
          fixture.owner,
          fixture.id,
          "member",
        );
        await quota.holdInTransaction(appTx, context, {
          workspaceId: fixture.id,
          jobId,
        });
        throw new Error("rollback-after-hold");
      }),
    ).rejects.toThrow("rollback-after-hold");
    const rows = await client.query<{
      allocations: number;
      effects: number;
      held: string;
      state: string;
    }>(
      `
      SELECT (SELECT count(*)::int FROM billing_pilot_generated_output_allocations WHERE job_id=$1) allocations,
             (SELECT count(*)::int FROM billing_pilot_generated_output_effects WHERE job_id=$1) effects,
             (SELECT held::text FROM billing_pilot_usage WHERE workspace_id=$2 AND meter='storage.bytes') held,
             (SELECT output_quota_state FROM creative_jobs WHERE id=$1) state`,
      [jobId, fixture.id],
    );
    expect(rows.rows[0]).toEqual({
      allocations: 0,
      effects: 0,
      held: "0",
      state: "none",
    });
  });

  async function holdSequentialPreloadWithClockRetry(
    fixture: { id: string; owner: Actor },
    jobId: string,
    completed: number,
  ) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await hold(fixture, jobId);
      } catch (error) {
        let cause: unknown = error;
        let exactGuardFailure = false;
        for (
          let depth = 0;
          depth < 8 && cause && typeof cause === "object";
          depth += 1
        ) {
          if (
            "code" in cause &&
            cause.code === "40001" &&
            "message" in cause &&
            cause.message ===
              "pilot usage identity or compare-and-swap version changed"
          )
            exactGuardFailure = true;
          cause = "cause" in cause ? cause.cause : null;
        }
        if (!exactGuardFailure || attempt === 2) throw error;
        // hold() rejects only after the real driver has rolled its transaction back.
        // Check the exact untouched original artifacts before any SQL-only retry.
        const witness = (
          await client.query<{
            used: string;
            held: string;
            state: string;
            reservation_id: string | null;
            reservation_key: string | null;
            reservation_bytes: string | null;
            allocations: number;
            effects: number;
            reservations: number;
            audits: number;
            regressed: boolean;
            committed_updated_at: string;
            backend_now: string;
          }>(
            `WITH actual_clock AS MATERIALIZED (SELECT clock_timestamp() AS now)
          SELECT u.used::text,u.held::text,j.output_quota_state AS state,
            j.output_quota_reservation_id AS reservation_id,j.output_quota_key AS reservation_key,j.output_quota_bytes::text AS reservation_bytes,
            (SELECT count(*)::int FROM billing_pilot_generated_output_allocations WHERE job_id=$2) AS allocations,
            (SELECT count(*)::int FROM billing_pilot_generated_output_effects WHERE job_id=$2) AS effects,
            (SELECT count(*)::int FROM billing_pilot_reservations WHERE workspace_id=$1 AND job_or_resource_id=$2::text) AS reservations,
            (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=$1 AND target_id=$2::text AND action='billing.pilot.generated_output_transition') AS audits,
            u.updated_at>actual_clock.now AS regressed,u.updated_at::text AS committed_updated_at,actual_clock.now::text AS backend_now
          FROM billing_pilot_usage u JOIN creative_jobs j ON j.workspace_id=u.workspace_id AND j.id=$2
          CROSS JOIN actual_clock WHERE u.workspace_id=$1 AND u.meter='storage.bytes'`,
            [fixture.id, jobId],
          )
        ).rows[0];
        if (!witness?.regressed) throw error;
        expect(witness).toMatchObject({
          used: "0",
          held: String(BigInt(completed) * BigInt("10485760")),
          state: "none",
          reservation_id: null,
          reservation_key: null,
          reservation_bytes: null,
          allocations: 0,
          effects: 0,
          reservations: 0,
          audits: 0,
        });
        console.info(
          "PGLITE_SEQUENTIAL_PRELOAD_CLOCK_ROLLBACK",
          JSON.stringify({ attempt: attempt + 1, completed, witness }),
        );
        // Original concurrent holds below never use this helper. A rollback must
        // also wait for the actual backend clock, bounded by real elapsed time.
        const until = performance.now() + 3000;
        let caughtUp = false;
        while (performance.now() < until) {
          const row = (
            await client.query<{ ready: boolean }>(
              `SELECT clock_timestamp()>=updated_at AS ready FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
              [fixture.id],
            )
          ).rows[0];
          if (row?.ready) {
            caughtUp = true;
            break;
          }
          await new Promise<void>((resolve) =>
            setTimeout(
              resolve,
              Math.min(25, Math.max(1, until - performance.now())),
            ),
          );
        }
        if (!caughtUp) throw error;
      }
    }
    throw new Error("sequential preload retry exhausted");
  }

  it("serializes near-cap holds so two simultaneous jobs cannot overbook Pilot storage", async () => {
    const fixture = await workspace();
    for (let index = 0; index < 101; index += 1) {
      const jobId = await job(fixture);
      await holdSequentialPreloadWithClockRetry(fixture, jobId, index);
    }
    const jobs = [await job(fixture), await job(fixture)];
    const results = await Promise.allSettled(
      jobs.map((jobId) => hold(fixture, jobId)),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    const usage = await client.query<{ used: string; held: string }>(
      `SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
      [fixture.id],
    );
    expect(BigInt(usage.rows[0]?.held ?? "0")).toBeLessThanOrEqual(
      BigInt("1073741824"),
    );
  });

  it("captures exact measured bytes, frees the unused hold, and replays only identical receipts", async () => {
    vi.stubEnv("INTERNAL_JOB_TOKEN", "a".repeat(32));
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    const capability = serviceCapabilityForCli("creative.jobs.run");
    const fixture = await workspace();
    const uploadLocator = await media(fixture.id, fixture.owner, 1048576);
    await holdUpload(fixture, uploadLocator);
    const jobId = await job(fixture);
    const held = await hold(fixture, jobId);
    const claim: GeneratedOutputClaim = {
      workspaceId: fixture.id,
      jobId,
      leaseToken: randomUUID(),
      fence: 1,
    };
    const successfulProof = outputProof(
      fixture.id,
      jobId,
      fixture.owner.userId,
      claim,
      held.reservationId,
    );
    terminalProof = successfulProof;
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      await terminalQuota.lockScopeInTransaction(appTx, capability, claim);
      await terminalQuota.captureInTransaction(appTx, capability, claim);
    });
    const usage = await client.query<{ used: string; held: string }>(
      `SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
      [fixture.id],
    );
    expect(usage.rows[0]).toEqual({ used: "2048", held: "1048576" });
    const allocation = await client.query<{
      state: string;
      actual_bytes: string;
    }>(
      `SELECT state,actual_bytes::text FROM billing_pilot_generated_output_allocations WHERE job_id=$1`,
      [jobId],
    );
    expect(allocation.rows[0]).toEqual({ state: "used", actual_bytes: "2048" });
    const line = await client.query<{
      held: string;
      committed: string;
      released: string;
    }>(
      `SELECT held::text,committed::text,released::text FROM billing_pilot_reservation_lines WHERE reservation_id=$1 AND meter='storage.bytes'`,
      [held.reservationId],
    );
    expect(line.rows[0]).toEqual({
      held: "0",
      committed: "2048",
      released: "10483712",
    });
    await expect(
      db.transaction((tx) =>
        terminalQuota.captureInTransaction(
          tx as unknown as AppTx,
          capability,
          claim,
        ),
      ),
    ).resolves.toMatchObject({ state: "used", actualBytes: "2048" });
    terminalProof = {
      ...successfulProof,
      receiptHash: "f".repeat(64),
    };
    await expect(
      db.transaction((tx) =>
        terminalQuota.captureInTransaction(
          tx as unknown as AppTx,
          capability,
          claim,
        ),
      ),
    ).rejects.toThrow(/Conflicting generated-output terminal evidence/);
    terminalProof = successfulProof;
    await expect(
      db.transaction((tx) =>
        terminalQuota.releaseInTransaction(
          tx as unknown as AppTx,
          capability,
          claim,
        ),
      ),
    ).rejects.toThrow(/Successful output evidence cannot release/);
    vi.unstubAllEnvs();
  });

  it("releases a held output only with durable never-dispatched proof", async () => {
    vi.stubEnv("INTERNAL_JOB_TOKEN", "b".repeat(32));
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    const capability = serviceCapabilityForCli("creative.jobs.run");
    const fixture = await workspace();
    const jobId = await job(fixture);
    const held = await hold(fixture, jobId);
    const claim: GeneratedOutputClaim = {
      workspaceId: fixture.id,
      jobId,
      leaseToken: randomUUID(),
      fence: 1,
    };
    terminalProof = neverDispatchedProof(
      fixture.id,
      jobId,
      fixture.owner.userId,
      claim,
      held.reservationId,
    );
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      await terminalQuota.releaseInTransaction(appTx, capability, claim);
    });
    const usage = await client.query<{ used: string; held: string }>(
      `SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
      [fixture.id],
    );
    expect(usage.rows[0]).toEqual({ used: "0", held: "0" });
    const effect = await client.query<{ kind: string; after_state: string }>(
      `SELECT kind,after_state FROM billing_pilot_generated_output_effects WHERE job_id=$1 ORDER BY created_at DESC LIMIT 1`,
      [jobId],
    );
    expect(effect.rows[0]).toEqual({
      kind: "release_held",
      after_state: "released",
    });
    await expect(
      db.transaction((tx) =>
        terminalQuota.releaseInTransaction(
          tx as unknown as AppTx,
          capability,
          claim,
        ),
      ),
    ).resolves.toMatchObject({ state: "released" });
    await expect(
      db.transaction((tx) =>
        terminalQuota.captureInTransaction(
          tx as unknown as AppTx,
          capability,
          claim,
        ),
      ),
    ).rejects.toThrow(/Conflicting generated-output terminal evidence/);
    vi.unstubAllEnvs();
  });

  it("releases a held reservation after authenticated failed-provider evidence", async () => {
    vi.stubEnv("INTERNAL_JOB_TOKEN", "c".repeat(32));
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    const capability = serviceCapabilityForCli("creative.jobs.run");
    const fixture = await workspace();
    const jobId = await job(fixture);
    const held = await hold(fixture, jobId);
    const claim: GeneratedOutputClaim = {
      workspaceId: fixture.id,
      jobId,
      leaseToken: randomUUID(),
      fence: 1,
    };
    terminalProof = terminalNoOutputProof(
      fixture.id,
      jobId,
      fixture.owner.userId,
      claim,
      held.reservationId,
    );
    await db.transaction((tx) =>
      terminalQuota.releaseInTransaction(
        tx as unknown as AppTx,
        capability,
        claim,
      ),
    );
    const effect = await client.query<{
      kind: string;
      provider_request_id: string | null;
    }>(
      `SELECT kind,provider_request_id FROM billing_pilot_generated_output_effects WHERE job_id=$1 AND kind='release_held'`,
      [jobId],
    );
    expect(effect.rows[0]).toEqual({
      kind: "release_held",
      provider_request_id: (
        terminalProof as Extract<
          GeneratedOutputTerminalProof,
          { kind: "terminal_no_output" }
        >
      ).provider.providerJobId,
    });
    const usage = await client.query<{ used: string; held: string }>(
      `SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
      [fixture.id],
    );
    expect(usage.rows[0]).toEqual({ used: "0", held: "0" });
    await expect(
      db.transaction((tx) =>
        terminalQuota.releaseInTransaction(
          tx as unknown as AppTx,
          capability,
          claim,
        ),
      ),
    ).resolves.toMatchObject({ state: "released" });
    await expect(
      db.transaction((tx) =>
        terminalQuota.captureInTransaction(
          tx as unknown as AppTx,
          capability,
          claim,
        ),
      ),
    ).rejects.toThrow(/Conflicting generated-output terminal evidence/);
    vi.unstubAllEnvs();
  });

  it("releases captured bytes only after the exact immutable output version is deleted", async () => {
    vi.stubEnv("INTERNAL_JOB_TOKEN", "d".repeat(32));
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    const capability = serviceCapabilityForCli("creative.jobs.run");
    const fixture = await workspace();
    const jobId = await job(fixture);
    const held = await hold(fixture, jobId);
    const claim: GeneratedOutputClaim = {
      workspaceId: fixture.id,
      jobId,
      leaseToken: randomUUID(),
      fence: 1,
    };
    const captured = outputProof(
      fixture.id,
      jobId,
      fixture.owner.userId,
      claim,
      held.reservationId,
      "4096",
    );
    terminalProof = captured;
    await db.transaction((tx) =>
      terminalQuota.captureInTransaction(
        tx as unknown as AppTx,
        capability,
        claim,
      ),
    );
    await client.query(
      `UPDATE creative_jobs SET settlement_state='captured' WHERE id=$1`,
      [jobId],
    );
    terminalProof = deletedOutputProof(
      captured as Extract<
        GeneratedOutputTerminalProof,
        { kind: "captured_output" }
      >,
    );
    await db.transaction((tx) =>
      terminalQuota.releaseInTransaction(
        tx as unknown as AppTx,
        capability,
        claim,
      ),
    );
    const usage = await client.query<{ used: string; held: string }>(
      `SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
      [fixture.id],
    );
    expect(usage.rows[0]).toEqual({ used: "0", held: "0" });
    const line = await client.query<{
      held: string;
      committed: string;
      released: string;
    }>(
      `SELECT held::text,committed::text,released::text FROM billing_pilot_reservation_lines WHERE reservation_id=$1 AND meter='storage.bytes'`,
      [held.reservationId],
    );
    expect(line.rows[0]).toEqual({
      held: "0",
      committed: "0",
      released: "10485760",
    });
    await expect(
      db.transaction((tx) =>
        terminalQuota.releaseInTransaction(
          tx as unknown as AppTx,
          capability,
          claim,
        ),
      ),
    ).resolves.toMatchObject({ state: "released", actualBytes: "4096" });
    await expect(
      db.transaction((tx) =>
        terminalQuota.captureInTransaction(
          tx as unknown as AppTx,
          capability,
          claim,
        ),
      ),
    ).rejects.toThrow(/Conflicting generated-output terminal evidence/);
    vi.unstubAllEnvs();
  });
});
