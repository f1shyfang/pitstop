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
import { createPublishingCapacitySnapshotCollector } from "./pilot-capacity-snapshot";

const workspaceId = "00000000-0000-4000-8000-000000000101";
const actorId = "00000000-0000-4000-8000-000000000102";
const sourceOperationId = "00000000-0000-4000-8000-000000000103";
const accountId = "10000000-0000-4000-8000-000000000001";
const accountCredentialId = "11000000-0000-4000-8000-000000000001";
const completedFlowId = "20000000-0000-4000-8000-000000000001";
const pendingFlowId = "20000000-0000-4000-8000-000000000002";
const pendingConnectionId = "90000000-0000-4000-8000-000000000001";
const migrationRoot = fileURLToPath(
  new URL("../../../../drizzle/", import.meta.url),
);
const pilotSchemaPath = fileURLToPath(
  new URL("../../billing/infrastructure/pilot-schema.sql", import.meta.url),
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
      [actorId, null, `pilot-publishing-${randomUUID()}`],
    );
    await client.query(
      "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,$2,$3)",
      [workspaceId, "Publishing capacity fixture", actorId],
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
        createHash("sha256").update("pilot-publishing-fixture").digest("hex"),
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
  collector: ReturnType<typeof createPublishingCapacitySnapshotCollector>,
) {
  const actor = {
    userId: actorId,
    clerkUserId: "publishing-test",
    sessionId: "publishing-test",
  } as Actor;
  const registry = {
    "publishing.connections": collector,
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
    new URL("./pilot-capacity-snapshot.ts", import.meta.url),
  );
  const sourceHash = createHash("sha256").update(adapterSource).digest("hex");
  return createPublishingCapacitySnapshotCollector(sourceHash);
}

async function unresolvedOAuthPilotBackingCounts(client: PGlite) {
  return client.query<{ allocations: string; generations: string }>(
    `SELECT
       (SELECT count(DISTINCT a.id)::text
          FROM billing_pilot_resource_allocations a
          JOIN billing_pilot_allocation_generations g
            ON g.allocation_id=a.id AND g.workspace_id=a.workspace_id
           AND g.grant_id=a.grant_id AND g.meter=a.meter
          JOIN billing_pilot_opening_entries e
            ON e.header_id=g.opening_header_id AND e.workspace_id=g.workspace_id
           AND e.grant_id=g.grant_id AND e.meter=g.meter
           AND e.entry_ordinal=g.opening_entry_ordinal
         WHERE e.workspace_id=$1 AND e.meter='publishing.connections'
           AND e.source_kind='publishing_oauth_flow' AND e.classification='unresolved') AS allocations,
       (SELECT count(*)::text
          FROM billing_pilot_allocation_generations g
          JOIN billing_pilot_opening_entries e
            ON e.header_id=g.opening_header_id AND e.workspace_id=g.workspace_id
           AND e.grant_id=g.grant_id AND e.meter=g.meter
           AND e.entry_ordinal=g.opening_entry_ordinal
         WHERE e.workspace_id=$1 AND e.meter='publishing.connections'
           AND e.source_kind='publishing_oauth_flow' AND e.classification='unresolved') AS generations`,
    [workspaceId],
  );
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((client) => client.close()));
});

describe("Publishing opening capacity snapshot", () => {
  it("scans more than one page and leaves completed and pending OAuth reservation evidence unresolved", async () => {
    const { client, orm } = await database();
    await seedOwner(client);
    await client.query(
      "INSERT INTO billing_occupancy(workspace_id,meter,used,reserved) VALUES($1,'social_connections',201,1)",
      [workspaceId],
    );
    await client.query(
      `INSERT INTO publishing_credential_vault(id,workspace_id,provider,purpose,subject_ref,key_id,sealed_payload)
       VALUES($1,$2,'tiktok','publishing',$3,'test-key',decode(repeat('a',58),'hex'))`,
      [accountCredentialId, workspaceId, accountId],
    );
    await client.query(
      `INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,credential_id)
       SELECT ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,$1,'tiktok','subject-' || n,'Studio','connected',
         CASE WHEN n=1 THEN $2::uuid ELSE NULL END
       FROM generate_series(1,201) n`,
      [workspaceId, accountCredentialId],
    );
    await client.query(
      `INSERT INTO billing_resource_allocations(domain,resource_id,workspace_id,meter,state,units)
       SELECT 'publishing',id,workspace_id,'social_connections','live',1 FROM publishing_accounts WHERE workspace_id=$1`,
      [workspaceId],
    );
    await client.query(
      "INSERT INTO publishing_connections_oauth(id,workspace_id,actor_user_id,provider,state_hash,status,reservation_key,expires_at) VALUES($1,$2,$3,'tiktok',$4,'complete',$5,now()+interval '1 hour')",
      [completedFlowId, workspaceId, actorId, randomUUID(), accountId],
    );
    // This seeded private billing allocation is intentionally not queried by
    // the collector; OAuth reservation_key/status alone cannot prove a hold.
    await client.query(
      "INSERT INTO billing_resource_allocations(domain,resource_id,workspace_id,meter,state,units) VALUES('publishing',$1,$2,'social_connections','pending',1)",
      [pendingConnectionId, workspaceId],
    );
    await client.query(
      "INSERT INTO publishing_connections_oauth(id,workspace_id,actor_user_id,provider,state_hash,status,reservation_key,expires_at) VALUES($1,$2,$3,'youtube',$4,'exchange_unknown',$5,now()-interval '1 day')",
      [pendingFlowId, workspaceId, actorId, randomUUID(), pendingConnectionId],
    );
    await client.query(
      "UPDATE publishing_connections_oauth SET candidate_metadata=$2::jsonb WHERE id=$1",
      [
        pendingFlowId,
        JSON.stringify({ privateMarker: "candidate-secret-marker" }),
      ],
    );
    const before = await client.query(
      "SELECT count(*)::text AS accounts FROM publishing_accounts",
    );

    await orm.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );
    const decision = await capture(orm, await collector());
    const meter = decision.meters["publishing.connections"];
    expect(meter.totals).toEqual({
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: "201",
      knownHeldLowerBound: "0",
      reason: "reconciliation_required",
    });
    const persisted = await client.query<{
      entry_ordinal: number;
      source_kind: string;
      source_id: string;
      classification: string;
      quantity: string | null;
      known_used_lower_bound: string;
      known_held_lower_bound: string;
      source_fingerprint: string;
      backing_provenance: Record<string, string | null>;
    }>(
      "SELECT entry_ordinal,source_kind,source_id,classification,quantity::text,known_used_lower_bound::text,known_held_lower_bound::text,source_fingerprint,backing_provenance FROM billing_pilot_opening_entries WHERE workspace_id=$1 AND meter='publishing.connections' ORDER BY entry_ordinal",
      [workspaceId],
    );
    expect(persisted.rows).toHaveLength(203);
    expect(persisted.rows.map((row) => row.entry_ordinal)).toEqual(
      Array.from({ length: 203 }, (_, index) => index),
    );
    expect(persisted.rows[201]).toMatchObject({
      source_kind: "publishing_oauth_flow",
      source_id: completedFlowId,
      classification: "unresolved",
      quantity: null,
      known_used_lower_bound: "0",
      known_held_lower_bound: "0",
    });
    expect(persisted.rows[202]).toMatchObject({
      source_kind: "publishing_oauth_flow",
      source_id: pendingFlowId,
      classification: "unresolved",
      quantity: null,
      known_used_lower_bound: "0",
      known_held_lower_bound: "0",
    });
    for (const entry of [persisted.rows[201], persisted.rows[202]]) {
      expect(entry.backing_provenance).toMatchObject({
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
    }
    expect(
      (await unresolvedOAuthPilotBackingCounts(client)).rows,
    ).toEqual([{ allocations: "0", generations: "0" }]);
    const pendingFlowRow = await client.query<{ source_row_json: string }>(
      "SELECT to_jsonb(f)::text AS source_row_json FROM publishing_connections_oauth f WHERE f.id=$1",
      [pendingFlowId],
    );
    expect(persisted.rows[202].source_fingerprint).toBe(
      fingerprintRow(pendingFlowRow.rows[0].source_row_json),
    );
    const persistedEntryJson = JSON.stringify(persisted.rows[202]);
    expect(persistedEntryJson).not.toContain("state_hash");
    expect(persistedEntryJson).not.toContain("candidate_metadata");
    expect(persistedEntryJson).not.toContain("candidate-secret-marker");
    expect(
      (
        await client.query(
          "SELECT count(*)::text AS accounts FROM publishing_accounts",
        )
      ).rows,
    ).toEqual(before.rows);
  });

  it("keeps an expired unresolved OAuth flow unavailable instead of releasing it by time", async () => {
    const { client, orm } = await database();
    await seedOwner(client);
    await client.query(
      "INSERT INTO publishing_connections_oauth(id,workspace_id,actor_user_id,provider,state_hash,status,reservation_key,expires_at) VALUES($1,$2,$3,'tiktok',$4,'pending',$5,now()-interval '30 days')",
      [pendingFlowId, workspaceId, actorId, randomUUID(), pendingConnectionId],
    );
    await orm.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );
    const decision = await capture(orm, await collector());
    expect(decision.meters["publishing.connections"].totals).toEqual({
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: "0",
      knownHeldLowerBound: "0",
      reason: "reconciliation_required",
    });
    const entry = await client.query<{
      classification: string;
      quantity: string | null;
      backing_provenance: Record<string, string | null>;
    }>(
      "SELECT classification,quantity::text,backing_provenance FROM billing_pilot_opening_entries WHERE workspace_id=$1 AND meter='publishing.connections'",
      [workspaceId],
    );
    expect(entry.rows).toHaveLength(1);
    expect(entry.rows[0]).toMatchObject({
      classification: "unresolved",
      quantity: null,
      backing_provenance: {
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
      },
    });
    expect(
      (await unresolvedOAuthPilotBackingCounts(client)).rows,
    ).toEqual([{ allocations: "0", generations: "0" }]);
  });

  it("rejects forged permits before touching the supplied transaction", async () => {
    const execute = vi.fn();
    const fakeTx = { execute } as unknown as AppTx;
    const adapter = createPublishingCapacitySnapshotCollector("a".repeat(64));
    const forgedPermit = {
      protocol: "mvp-opening-v1",
      scanRunId: randomUUID(),
      workspaceId,
      grantId: randomUUID(),
      headerId: randomUUID(),
      headerSequence: "1",
      cutoverAt: new Date().toISOString(),
      policyHash: "b".repeat(64),
      collectorId: "publishing.connections.v1",
      collectorSourceHash: "a".repeat(64),
      meter: "publishing.connections",
      pageSize: 200,
      maximumEntries: 10_000,
    } as unknown as PilotOpeningScanPermit;

    await expect(
      adapter.readPageInTransaction(
        fakeTx,
        forgedPermit,
        "publishing_account",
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
