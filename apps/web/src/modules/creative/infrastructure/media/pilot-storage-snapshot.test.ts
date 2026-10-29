import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  PilotOpeningCollectorRegistry,
  PilotOpeningScanPermit,
} from "@/modules/billing/application/pilot-ports";
import {
  beginPilotEnrollmentInTransaction,
  installPilotPolicyInTransaction,
} from "@/modules/billing/application/pilot-service";
import { grantPilotWorkspaceInTransaction as grantPilotWorkspace } from "@/modules/billing/infrastructure/pilot-repository";
import { mediaDeleteBindingSha256 } from "./media-quota-evidence";
import { createPilotStorageSnapshotCollector } from "./pilot-storage-snapshot";

const workspaceId = "00000000-0000-4000-8000-000000000201";
const actorId = "00000000-0000-4000-8000-000000000202";
const sourceOperationId = "00000000-0000-4000-8000-000000000203";
const billingAccountId = "60000000-0000-4000-8000-000000000001";
const archivedMediaId = "30000000-0000-4000-8000-000000000001";
const outputMediaId = "30000000-0000-4000-8000-000000000002";
const outputJobId = "40000000-0000-4000-8000-000000000001";
const heldJobId = "40000000-0000-4000-8000-000000000002";
const heldQuoteId = "41000000-0000-4000-8000-000000000002";
const heldReservationId = "42000000-0000-4000-8000-000000000002";
const effectId = "50000000-0000-4000-8000-000000000001";
const migrationRoot = fileURLToPath(
  new URL("../../../../../drizzle/", import.meta.url),
);
const pilotSchemaPath = fileURLToPath(
  new URL("../../../billing/infrastructure/pilot-schema.sql", import.meta.url),
);
const databases: PGlite[] = [];
vi.setConfig({ testTimeout: 30_000 });

function fingerprintRow(sourceRowJson: string) {
  return createHash("sha256").update(sourceRowJson, "utf8").digest("hex");
}

async function readMigration(name: string) {
  return readFile(`${migrationRoot}/${name}`, "utf8");
}

async function database() {
  const client = new PGlite({ extensions: { pgcrypto } });
  databases.push(client);
  await client.exec("CREATE EXTENSION IF NOT EXISTS pgcrypto");
  for (const name of [
    "0000_create_users.sql",
    "0001_sudden_salo.sql",
    "0002_identity_foundation.sql",
    "0003_brand.sql",
    "0004_intelligence.sql",
    "0005_planning.sql",
    "0006_creative.sql",
    "0007_publishing.sql",
    "0008_advertising.sql",
    "0009_performance.sql",
    "0010_billing.sql",
    "0011_provisioning.sql",
    "0012_billing_resource_allocation_workspace_id_unique.sql",
  ]) {
    await client.exec(await readMigration(name));
  }
  await client.exec(await readFile(pilotSchemaPath, "utf8"));
  return { client, orm: drizzle(client) };
}

async function seedOwner(client: PGlite) {
  await client.exec("BEGIN");
  try {
    await client.query(
      "INSERT INTO users(id,email,clerk_user_id) VALUES($1,$2,$3)",
      [actorId, null, `pilot-storage-${randomUUID()}`],
    );
    await client.query(
      "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,$2,$3)",
      [workspaceId, "Creative storage fixture", actorId],
    );
    await client.query(
      "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
      [workspaceId, actorId],
    );
    await client.query(
      "INSERT INTO identity_operations(actor_user_id,operation_id,payload_hash,result_workspace_id) VALUES($1,$2,$3,$4)",
      [
        actorId,
        sourceOperationId,
        createHash("sha256").update("pilot-storage-fixture").digest("hex"),
        workspaceId,
      ],
    );
    await client.exec("COMMIT");
  } catch (error) {
    await client.exec("ROLLBACK");
    throw error;
  }
}

async function capture(
  orm: ReturnType<typeof drizzle>,
  collector: ReturnType<typeof createPilotStorageSnapshotCollector>,
) {
  const actor = {
    userId: actorId,
    clerkUserId: "storage-test",
    sessionId: "storage-test",
  } as Actor;
  const registry = {
    "storage.bytes": collector,
  } as Partial<PilotOpeningCollectorRegistry>;
  return orm.transaction(async (tx) => {
    const appTx = tx as unknown as AppTx;
    const lock = await beginPilotEnrollmentInTransaction(appTx, actor);
    const owner = await requireWorkspaceInTransaction(
      appTx,
      actor,
      workspaceId,
      "owner",
    );
    return grantPilotWorkspace(
      appTx,
      owner,
      { operationId: sourceOperationId, source: "workspace_create" },
      lock,
      registry,
    );
  });
}

async function collector() {
  const adapterSource = await readFile(
    new URL("./pilot-storage-snapshot.ts", import.meta.url),
  );
  const sourceHash = createHash("sha256").update(adapterSource).digest("hex");
  return createPilotStorageSnapshotCollector(sourceHash);
}

async function insertQuotaMedia(
  client: PGlite,
  input: {
    mediaId: string;
    bytes: number;
    status: "ready" | "archived";
    sourceJobId?: string;
  },
) {
  const reservationId = randomUUID();
  const objectKey = `creative/private/${workspaceId}/objects/${input.mediaId}`;
  const reservationKey = `creative:upload:${input.mediaId}`;
  await client.query(
    `INSERT INTO billing_media_quota_reservations(id,workspace_id,actor_id,upload_id,reservation_key,account_id,requested_bytes,actual_bytes,state)
     VALUES($1,$2,$3,$4,$5,$6,$7,$7,'committed')`,
    [
      reservationId,
      workspaceId,
      actorId,
      input.mediaId,
      reservationKey,
      billingAccountId,
      input.bytes,
    ],
  );
  await client.query(
    `INSERT INTO creative_media(id,workspace_id,created_by,object_key,storage_version,source_job_id,reservation_id,context,declared_bytes,byte_size,mime,checksum_sha256,status,upload_state,quota_state,expires_at)
     VALUES($1,$2,$3,$4,'object-v1',$5,$6,'library',$7,$7,'image/png',repeat('a',64),$8,'complete','committed',now()+interval '1 day')`,
    [
      input.mediaId,
      workspaceId,
      actorId,
      objectKey,
      input.sourceJobId ?? null,
      reservationId,
      input.bytes,
      input.status,
    ],
  );
  return { reservationId, reservationKey, objectKey };
}

async function installPolicy(orm: ReturnType<typeof drizzle>) {
  await orm.transaction((tx) =>
    installPilotPolicyInTransaction(tx as unknown as AppTx),
  );
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((client) => client.close()));
});

describe("Creative storage opening capacity snapshot", () => {
  it("keeps legacy quota and matched deletion provenance unresolved while retaining measured bytes once", async () => {
    const { client, orm } = await database();
    await seedOwner(client);
    await client.query(
      "INSERT INTO billing_accounts(id,owner_actor_id) VALUES($1,$2)",
      [billingAccountId, actorId],
    );
    const archived = await insertQuotaMedia(client, {
      mediaId: archivedMediaId,
      bytes: 100,
      status: "archived",
    });
    const outputReservationId = randomUUID();
    const outputReservationKey = `creative:output:${outputJobId}`;
    const outputObjectKey = `creative/private/${workspaceId}/objects/${outputMediaId}`;
    const outputManifest = {
      jobId: outputJobId,
      objects: [
        {
          assetId: outputMediaId,
          reservationId: outputReservationId,
          sourceJobId: outputJobId,
          objectKey: outputObjectKey,
          objectVersion: "object-v1",
          mime: "image/png",
          byteSize: 50,
          checksumSha256: "e".repeat(64),
          width: null,
          height: null,
          durationMs: null,
        },
      ],
    };
    await client.query(
      `INSERT INTO billing_media_quota_reservations(id,workspace_id,actor_id,upload_id,reservation_key,account_id,requested_bytes,actual_bytes,state)
       VALUES($1,$2,$3,$4,$5,$6,50,50,'committed')`,
      [
        outputReservationId,
        workspaceId,
        actorId,
        outputJobId,
        outputReservationKey,
        billingAccountId,
      ],
    );
    const quoteId = randomUUID();
    await client.query(
      `INSERT INTO creative_quotes(id,workspace_id,actor_id,operation,input_snapshot,input_hash,expires_at)
       VALUES($1,$2,$3,'image','{}'::jsonb,repeat('b',64),now()+interval '1 day')`,
      [quoteId, workspaceId, actorId],
    );
    await client.query(
      `INSERT INTO creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,
         provider_client_ref,execution_state,settlement_state,output_quota_reservation_id,output_quota_key,output_quota_bytes,output_quota_state,result_manifest)
       VALUES($1,$2,$3,$4,'image','{}'::jsonb,repeat('c',64),'storage-test-idem','storage-test-request','creative:storage-test',
         'output_verified','captured',$5,$6,50,'committed',$7::jsonb)`,
      [
        outputJobId,
        workspaceId,
        actorId,
        quoteId,
        outputReservationId,
        outputReservationKey,
        JSON.stringify(outputManifest),
      ],
    );
    await client.query(
      `INSERT INTO billing_media_quota_reservations(id,workspace_id,actor_id,upload_id,reservation_key,account_id,requested_bytes,state)
       VALUES($1,$2,$3,$4,$5,$6,50,'held')`,
      [
        heldReservationId,
        workspaceId,
        actorId,
        heldJobId,
        `creative:output:${heldJobId}`,
        billingAccountId,
      ],
    );
    await client.query(
      `INSERT INTO creative_quotes(id,workspace_id,actor_id,operation,input_snapshot,input_hash,expires_at)
       VALUES($1,$2,$3,'image','{}'::jsonb,repeat('f',64),now()+interval '1 day')`,
      [heldQuoteId, workspaceId, actorId],
    );
    await client.query(
      `INSERT INTO creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,
         provider_client_ref,execution_state,settlement_state,output_quota_reservation_id,output_quota_key,output_quota_bytes,output_quota_state,result_manifest)
       VALUES($1,$2,$3,$4,'image','{"prompt":"private-job-prompt"}'::jsonb,repeat('1',64),'storage-held-idem','storage-held-request','creative:storage-held',
         'materializing','reserved',$5,$6,50,'reserved',NULL)`,
      [
        heldJobId,
        workspaceId,
        actorId,
        heldQuoteId,
        heldReservationId,
        `creative:output:${heldJobId}`,
      ],
    );
    await client.query(
      `INSERT INTO creative_media(id,workspace_id,created_by,object_key,storage_version,source_job_id,reservation_id,context,declared_bytes,byte_size,mime,checksum_sha256,status,upload_state,quota_state,expires_at)
       VALUES($1,$2,$3,$4,'object-v1',$5,$6,'generated_output',50,50,'image/png',repeat('e',64),'ready','complete','committed',now()+interval '1 day')`,
      [
        outputMediaId,
        workspaceId,
        actorId,
        outputObjectKey,
        outputJobId,
        outputReservationId,
      ],
    );
    await client.query(
      "INSERT INTO billing_occupancy(workspace_id,meter,used,reserved) VALUES($1,'storage_bytes',150,0)",
      [workspaceId],
    );
    const deleteProviderRequestId = "provider-delete-success-1";
    const deleteCommandBinding = mediaDeleteBindingSha256({
      workspaceId,
      uploadId: archivedMediaId,
      actorId,
      reservationKey: archived.reservationKey,
      objectKey: archived.objectKey,
      objectVersion: "object-v1",
    });
    await client.query(
      `INSERT INTO creative_media_effects(id,workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,object_version,provider_request_id,command_binding_sha256,outcome)
       VALUES($1,$2,$3,$4,'delete',$5,$6,'object-v1',$7,$8,'deleted')`,
      [
        effectId,
        workspaceId,
        archivedMediaId,
        actorId,
        archived.reservationKey,
        archived.objectKey,
        deleteProviderRequestId,
        deleteCommandBinding,
      ],
    );
    const sourceRowsBefore = await client.query(
      "SELECT (SELECT count(*) FROM creative_media)::text AS media,(SELECT count(*) FROM creative_media_effects)::text AS effects,(SELECT count(*) FROM creative_jobs)::text AS jobs,(SELECT count(*) FROM billing_media_quota_reservations)::text AS reservations",
    );

    await installPolicy(orm);
    const decision = await capture(orm, await collector());
    expect(decision.meters["storage.bytes"].totals).toEqual({
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: "50",
      knownHeldLowerBound: "0",
      reason: "reconciliation_required",
    });
    const entries = await client.query<{
      entry_ordinal: number;
      source_kind: string;
      source_id: string;
      classification: string;
      quantity: string | null;
      resource_id: string | null;
      known_used_lower_bound: string;
      known_held_lower_bound: string;
      source_fingerprint: string;
      backing_provenance: Record<string, string | null>;
    }>(
      "SELECT entry_ordinal,source_kind,source_id,classification,quantity::text,resource_id,known_used_lower_bound::text,known_held_lower_bound::text,source_fingerprint,backing_provenance FROM billing_pilot_opening_entries WHERE workspace_id=$1 AND meter='storage.bytes' ORDER BY entry_ordinal",
      [workspaceId],
    );
    expect(
      entries.rows.map(
        ({
          source_fingerprint: _fingerprint,
          backing_provenance: _backingProvenance,
          ...entry
        }) => entry,
      ),
    ).toEqual([
      {
        entry_ordinal: 0,
        source_kind: "creative_media",
        source_id: archivedMediaId,
        classification: "unresolved",
        quantity: null,
        resource_id: archivedMediaId,
        known_used_lower_bound: "0",
        known_held_lower_bound: "0",
      },
      {
        entry_ordinal: 1,
        source_kind: "creative_media",
        source_id: outputMediaId,
        classification: "unresolved",
        quantity: null,
        resource_id: outputMediaId,
        known_used_lower_bound: "50",
        known_held_lower_bound: "0",
      },
      {
        entry_ordinal: 2,
        source_kind: "creative_media_effect",
        source_id: effectId,
        classification: "unresolved",
        quantity: null,
        resource_id: archivedMediaId,
        known_used_lower_bound: "0",
        known_held_lower_bound: "0",
      },
      {
        entry_ordinal: 3,
        source_kind: "creative_job",
        source_id: outputJobId,
        classification: "unresolved",
        quantity: null,
        resource_id: outputMediaId,
        known_used_lower_bound: "0",
        known_held_lower_bound: "0",
      },
      {
        entry_ordinal: 4,
        source_kind: "creative_job",
        source_id: heldJobId,
        classification: "unresolved",
        quantity: null,
        resource_id: null,
        known_used_lower_bound: "0",
        known_held_lower_bound: "0",
      },
    ]);
    expect(entries.rows[2].backing_provenance).toMatchObject({
      protocol: "mvp-opening-backing-v1",
      kind: "unavailable",
      reason: "reconciliation_required",
      allocation_id: null,
      generation: null,
      reservation_id: null,
      opening_header_id: null,
      current_effect_id: null,
      backing_state: null,
      backing_quantity: null,
    });
    expect(
      (
        await client.query(
          "SELECT (SELECT count(*)::text FROM billing_pilot_resource_allocations WHERE workspace_id=$1) AS allocations,(SELECT count(*)::text FROM billing_pilot_allocation_generations WHERE workspace_id=$1) AS generations",
          [workspaceId],
        )
      ).rows,
    ).toEqual([{ allocations: "0", generations: "0" }]);
    const heldJobRow = await client.query<{ source_row_json: string }>(
      "SELECT to_jsonb(j)::text AS source_row_json FROM creative_jobs j WHERE j.id=$1",
      [heldJobId],
    );
    expect(entries.rows[4].source_fingerprint).toBe(
      fingerprintRow(heldJobRow.rows[0].source_row_json),
    );
    const outputJobRow = await client.query<{ source_row_json: string }>(
      "SELECT to_jsonb(j)::text AS source_row_json FROM creative_jobs j WHERE j.id=$1",
      [outputJobId],
    );
    expect(entries.rows[3].source_fingerprint).toBe(
      fingerprintRow(outputJobRow.rows[0].source_row_json),
    );
    expect(JSON.stringify(entries.rows[4])).not.toContain("private-job-prompt");
    expect(JSON.stringify(entries.rows[3])).not.toContain(outputObjectKey);
    expect(
      (
        await client.query(
          "SELECT state,actual_bytes::text FROM billing_media_quota_reservations WHERE id=$1",
          [outputReservationId],
        )
      ).rows,
    ).toEqual([{ state: "committed", actual_bytes: "50" }]);
    const sourceRowsAfter = await client.query(
      "SELECT (SELECT count(*) FROM creative_media)::text AS media,(SELECT count(*) FROM creative_media_effects)::text AS effects,(SELECT count(*) FROM creative_jobs)::text AS jobs,(SELECT count(*) FROM billing_media_quota_reservations)::text AS reservations",
    );
    expect(sourceRowsAfter.rows).toEqual(sourceRowsBefore.rows);
  });

  it("rejects forged permits before touching the supplied transaction", async () => {
    const execute = vi.fn();
    const fakeTx = { execute } as unknown as AppTx;
    const adapter = createPilotStorageSnapshotCollector("a".repeat(64));
    const forgedPermit = {
      protocol: "mvp-opening-v1",
      scanRunId: randomUUID(),
      workspaceId,
      grantId: randomUUID(),
      headerId: randomUUID(),
      headerSequence: "1",
      cutoverAt: new Date().toISOString(),
      policyHash: "b".repeat(64),
      collectorId: "creative.storage.v1",
      collectorSourceHash: "a".repeat(64),
      meter: "storage.bytes",
      pageSize: 200,
      maximumEntries: 10_000,
    } as unknown as PilotOpeningScanPermit;

    await expect(
      adapter.readPageInTransaction(
        fakeTx,
        forgedPermit,
        "creative_media",
        null,
        200,
      ),
    ).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });

  it("fails closed when the live source query returns a malformed result", async () => {
    const { client, orm } = await database();
    await seedOwner(client);
    await orm.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );
    const adapter = await collector();
    const readPage = adapter.readPageInTransaction.bind(adapter);
    adapter.readPageInTransaction = async (tx, permit, stage, after, limit) => {
      const execute = tx.execute.bind(tx);
      Object.defineProperty(tx, "execute", {
        configurable: true,
        value: async () => ({ rows: undefined }),
      });
      try {
        return await readPage(tx, permit, stage, after, limit);
      } finally {
        Object.defineProperty(tx, "execute", {
          configurable: true,
          value: execute,
        });
      }
    };

    await expect(capture(orm, adapter)).rejects.toThrow("malformed rows");
  });
});
