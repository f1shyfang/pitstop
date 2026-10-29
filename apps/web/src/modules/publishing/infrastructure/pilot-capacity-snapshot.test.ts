import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { PilotOpeningCollectorRegistry } from "@/modules/billing/application/pilot-ports";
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

async function readMigration(name: string) {
  return readFile(`${migrationRoot}/${name}`, "utf8");
}

async function database() {
  const client = new PGlite();
  databases.push(client);
  for (const name of [
    "0000_create_users.sql",
    "0001_sudden_salo.sql",
    "0002_identity_foundation.sql",
    "0007_publishing.sql",
    "0010_billing.sql",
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

afterEach(async () => {
  await Promise.all(databases.splice(0).map((client) => client.close()));
});

describe("Publishing opening capacity snapshot", () => {
  it("scans more than one page, deduplicates a completed flow with its account, and retains the pending hold", async () => {
    const { client, orm } = await database();
    await seedOwner(client);
    await client.exec(
      "INSERT INTO billing_occupancy(workspace_id,meter,used,reserved) VALUES($1,'social_connections',201,1)",
      [workspaceId],
    );
    await client.query(
      `INSERT INTO publishing_credential_vault(id,workspace_id,provider,purpose,subject_ref,key_id,sealed_payload)
       VALUES($1,$2,'tiktok','publishing',$3,'test-key',decode(repeat('a',58),'hex'))`,
      [accountCredentialId, workspaceId, accountId],
    );
    for (let index = 1; index <= 201; index += 1) {
      const id = `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      await client.query(
        "INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,credential_id) VALUES($1,$2,'tiktok',$3,'Studio','connected',$4)",
        [
          id,
          workspaceId,
          `subject-${index}`,
          index === 1 ? accountCredentialId : null,
        ],
      );
      await client.query(
        "INSERT INTO billing_resource_allocations(domain,resource_id,workspace_id,meter,state,units) VALUES('publishing',$1,$2,'social_connections','live',1)",
        [id, workspaceId],
      );
    }
    await client.query(
      "INSERT INTO publishing_connections_oauth(id,workspace_id,actor_user_id,provider,state_hash,status,reservation_key,expires_at) VALUES($1,$2,$3,'tiktok',$4,'complete',$5,now()+interval '1 hour')",
      [completedFlowId, workspaceId, actorId, randomUUID(), accountId],
    );
    await client.query(
      "INSERT INTO billing_resource_allocations(domain,resource_id,workspace_id,meter,state,units) VALUES('publishing',$1,$2,'social_connections','pending',1)",
      [pendingConnectionId, workspaceId],
    );
    await client.query(
      "INSERT INTO publishing_connections_oauth(id,workspace_id,actor_user_id,provider,state_hash,status,reservation_key,expires_at) VALUES($1,$2,$3,'youtube',$4,'exchange_unknown',$5,now()-interval '1 day')",
      [pendingFlowId, workspaceId, actorId, randomUUID(), pendingConnectionId],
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
      knownHeldLowerBound: "1",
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
    }>(
      "SELECT entry_ordinal,source_kind,source_id,classification,quantity::text,known_used_lower_bound::text,known_held_lower_bound::text FROM billing_pilot_opening_entries WHERE workspace_id=$1 AND meter='publishing.connections' ORDER BY entry_ordinal",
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
      known_held_lower_bound: "1",
    });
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
    }>(
      "SELECT classification,quantity::text FROM billing_pilot_opening_entries WHERE workspace_id=$1 AND meter='publishing.connections'",
      [workspaceId],
    );
    expect(entry.rows).toEqual([
      { classification: "unresolved", quantity: null },
    ]);
  });
});
