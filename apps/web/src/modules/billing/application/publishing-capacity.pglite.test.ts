import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { BillingError } from "../domain/contracts";
import type { BillingDatabase } from "./credit-ledger";
import {
  createPublishingCapacity,
  type SocialConnectionEvidence,
} from "./publishing-capacity";

const accountId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "10000000-0000-4000-8000-000000000002";
const actorId = "10000000-0000-4000-8000-000000000004";
const context = {
  actorId,
  workspaceId,
  role: "owner" as const,
  membershipVersion: "1",
  ownershipVersion: "1",
};
function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}
function errorCode(code: string) {
  return (error: unknown) =>
    error instanceof BillingError && error.code === code;
}

describe("publishing connection capacity transaction contract", () => {
  const client = new PGlite();
  const rawDb = drizzle(client);
  const db = rawDb as unknown as BillingDatabase;
  let catalogSnapshot: Record<string, unknown> = {
    features: { publishing: true },
    caps: { social_connections: 1 },
  };
  let membershipRevoked = false;
  let linkId = "";
  let serviceCapability: ServiceCapability;
  let evidenceMode: "valid" | "foreign" | "stale" = "valid";
  const originalJobToken = process.env.INTERNAL_JOB_TOKEN;
  const originalJobScopes = process.env.INTERNAL_JOB_SCOPES;
  const capacity = createPublishingCapacity({
    lockAuthorizedBillingScope: async (_tx, input) => ({
      accountId,
      linkId,
      linkVersion: input.ownershipVersion,
    }),
    authorizeOperation: async () => {
      if (membershipRevoked)
        throw new BillingError("FORBIDDEN", "Workspace membership is stale");
    },
    verifyAndAuditTerminalSocialConnection: async (_tx, input) => ({
      operationId:
        evidenceMode === "foreign" ? randomUUID() : input.operationId,
      accountId,
      workspaceId: input.workspaceId,
      initiatorUserId: input.initiatorUserId,
      connectionId: input.connectionId,
      providerRequestId: input.providerRequestId,
      leaseToken: input.leaseToken,
      fenceVersion:
        evidenceMode === "stale" ? input.fenceVersion + 1 : input.fenceVersion,
      evidenceId: input.evidenceId,
      authority: input.authority,
      action: input.action,
      auditId: `audit:${input.evidenceId}`,
    }),
  });

  beforeAll(async () => {
    process.env.INTERNAL_JOB_TOKEN =
      "publishing-capacity-test-token-01234567890123456789";
    process.env.INTERNAL_JOB_SCOPES = "publishing.jobs.run";
    serviceCapability = serviceCapabilityForCli("publishing.jobs.run");
    await client.exec(await readFile("drizzle/0010_billing.sql", "utf8"));
    await rawDb.execute(sql`
      insert into billing_accounts(id,owner_actor_id) values(${accountId},${actorId});
    `);
    const link = rows<{ id: string }>(
      await rawDb.execute(sql`
      insert into billing_workspace_links(account_id,workspace_id,ownership_version,state)
      values(${accountId},${workspaceId},'1','active') returning id;
    `),
    )[0];
    linkId = link.id;
    await rawDb.execute(sql`
      insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
      values('publishing-capacity-test',${JSON.stringify(catalogSnapshot)}::jsonb,
        'test-hash','test-reviewer',now(),now());
    `);
    await rawDb.execute(sql`
      insert into billing_subscriptions(account_id,provider,status,catalog_version,
        paid_period_start,paid_period_end)
      values(${accountId},'test','active','publishing-capacity-test',now()-interval '1 day',now()+interval '30 days')
    `);
  });
  afterAll(async () => {
    if (originalJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = originalJobToken;
    if (originalJobScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = originalJobScopes;
    await client.close();
  });

  function terminalEvidence(connectionId: string, evidenceId: string) {
    return {
      operationId: randomUUID(),
      initiatorUserId: actorId,
      connectionId,
      workspaceId,
      providerRequestId: `provider:${connectionId}`,
      leaseToken: `lease:${connectionId}`,
      fenceVersion: 1,
      serviceCapability,
      evidenceId,
      authority: "verified_publisher_connection",
    };
  }

  it("fails closed when the approved connection mapping is missing", async () => {
    catalogSnapshot = { features: { publishing: true }, caps: {} };
    await rawDb.execute(sql`
      update billing_catalog_versions set snapshot=${JSON.stringify(catalogSnapshot)}::jsonb
      where version='publishing-capacity-test'`);
    await expect(
      db.transaction((tx) =>
        capacity.requirePublishingEntitlementInTransaction(tx, context),
      ),
    ).rejects.toSatisfy(errorCode("CONFIGURATION_UNAVAILABLE"));
    const occupancy = rows<{ count: string }>(
      await rawDb.execute(
        sql`select count(*)::text as count from billing_occupancy where meter='social_connections'`,
      ),
    )[0];
    expect(occupancy.count).toBe("0");
  });

  it("reserves, confirms and releases the shared occupancy exactly once without credit charges", async () => {
    catalogSnapshot = {
      features: { publishing: true },
      caps: { social_connections: 1 },
    };
    await rawDb.execute(sql`
      update billing_catalog_versions set snapshot=${JSON.stringify(catalogSnapshot)}::jsonb
      where version='publishing-capacity-test'`);
    const connectionId = randomUUID();
    const reserve = () =>
      db.transaction((tx) =>
        capacity.reserveSocialConnectionInTransaction(tx, context, {
          connectionId: connectionId.toUpperCase(),
          reservationKey: connectionId.toUpperCase(),
        }),
      );
    const first = await reserve();
    expect(first.state).toBe("pending");
    const normalizedReplay = await db.transaction((tx) =>
      capacity.reserveSocialConnectionInTransaction(tx, context, {
        connectionId,
        reservationKey: connectionId,
      }),
    );
    expect(normalizedReplay.replay).toBe(true);
    expect(normalizedReplay.connectionId).toBe(connectionId);

    const afterReserve = rows<{ used: string; reserved: string }>(
      await rawDb.execute(sql`
        select used::text,reserved::text from billing_occupancy
        where workspace_id=${workspaceId} and meter='social_connections'`),
    )[0];
    expect(afterReserve).toEqual({ used: "0", reserved: "1" });

    const attachedEvidence: SocialConnectionEvidence = terminalEvidence(
      connectionId,
      "provider-attach-1",
    );
    const confirm = () =>
      db.transaction((tx) =>
        capacity.confirmSocialConnectionInTransaction(tx, attachedEvidence),
      );
    await confirm();
    await confirm();
    const afterConfirm = rows<{ used: string; reserved: string }>(
      await rawDb.execute(sql`
        select used::text,reserved::text from billing_occupancy
        where workspace_id=${workspaceId} and meter='social_connections'`),
    )[0];
    expect(afterConfirm).toEqual({ used: "1", reserved: "0" });

    catalogSnapshot = {
      features: { publishing: true },
      caps: { social_connections: 0 },
    };
    await rawDb.execute(sql`
      update billing_catalog_versions set snapshot=${JSON.stringify(catalogSnapshot)}::jsonb
      where version='publishing-capacity-test'`);
    await expect(
      db.transaction((tx) =>
        capacity.requirePublishingEntitlementInTransaction(tx, context),
      ),
    ).rejects.toSatisfy(errorCode("ENTITLEMENT_DENIED"));

    const deleteEvidence = terminalEvidence(connectionId, "provider-delete-1");
    const release = () =>
      db.transaction((tx) =>
        capacity.releaseSocialConnectionInTransaction(tx, deleteEvidence),
      );
    await release();
    await release();
    const afterDelete = rows<{ used: string; reserved: string }>(
      await rawDb.execute(sql`
        select used::text,reserved::text from billing_occupancy
        where workspace_id=${workspaceId} and meter='social_connections'`),
    )[0];
    expect(afterDelete).toEqual({ used: "0", reserved: "0" });

    const financialWrites = rows<{ count: string }>(
      await rawDb.execute(sql`
        select
          (select count(*) from billing_credit_lots)::text as count`),
    )[0];
    const ledgerEntries = rows<{ count: string }>(
      await rawDb.execute(
        sql`select count(*)::text as count from billing_ledger`,
      ),
    )[0];
    expect(financialWrites.count).toBe("0");
    expect(ledgerEntries.count).toBe("0");
    catalogSnapshot = {
      features: { publishing: true },
      caps: { social_connections: 1 },
    };
    await rawDb.execute(sql`
      update billing_catalog_versions set snapshot=${JSON.stringify(catalogSnapshot)}::jsonb
      where version='publishing-capacity-test'`);
  });

  it("releases only verified definite failures and honors the current membership fence", async () => {
    const connectionId = randomUUID();
    await db.transaction((tx) =>
      capacity.reserveSocialConnectionInTransaction(tx, context, {
        connectionId,
        reservationKey: connectionId,
      }),
    );
    membershipRevoked = true;
    await expect(
      db.transaction((tx) =>
        capacity.reserveSocialConnectionInTransaction(tx, context, {
          connectionId: randomUUID(),
          reservationKey: "10000000-0000-4000-8000-000000000099",
        }),
      ),
    ).rejects.toSatisfy(errorCode("INVALID_INPUT"));
    membershipRevoked = false;
    membershipRevoked = true;
    const evidence = terminalEvidence(connectionId, "provider-failed-1");
    await db.transaction((tx) =>
      capacity.definitiveSocialConnectionFailureInTransaction(tx, evidence),
    );
    membershipRevoked = false;

    const foreignConnection = randomUUID();
    await db.transaction((tx) =>
      capacity.reserveSocialConnectionInTransaction(tx, context, {
        connectionId: foreignConnection,
        reservationKey: foreignConnection,
      }),
    );
    const foreignEvidence = terminalEvidence(
      foreignConnection,
      "foreign-proof",
    );
    const forgedCapability = {
      ...foreignEvidence,
      serviceCapability: {
        purpose: "publishing.jobs.run",
      } as ServiceCapability,
    };
    await expect(
      db.transaction((tx) =>
        capacity.confirmSocialConnectionInTransaction(tx, forgedCapability),
      ),
    ).rejects.toSatisfy(errorCode("FORBIDDEN"));
    evidenceMode = "foreign";
    await expect(
      db.transaction((tx) =>
        capacity.confirmSocialConnectionInTransaction(tx, foreignEvidence),
      ),
    ).rejects.toSatisfy(errorCode("FORBIDDEN"));
    evidenceMode = "stale";
    await expect(
      db.transaction((tx) =>
        capacity.confirmSocialConnectionInTransaction(tx, foreignEvidence),
      ),
    ).rejects.toSatisfy(errorCode("FORBIDDEN"));
    evidenceMode = "valid";
    await db.transaction((tx) =>
      capacity.definitiveSocialConnectionFailureInTransaction(
        tx,
        terminalEvidence(foreignConnection, "foreign-failure-proof"),
      ),
    );

    const tombstonedConnection = randomUUID();
    await db.transaction((tx) =>
      capacity.reserveSocialConnectionInTransaction(tx, context, {
        connectionId: tombstonedConnection,
        reservationKey: tombstonedConnection,
      }),
    );
    const deleted = terminalEvidence(tombstonedConnection, "deleted-proof");
    await db.transaction((tx) =>
      capacity.releaseSocialConnectionInTransaction(tx, deleted),
    );
    await expect(
      db.transaction((tx) =>
        capacity.confirmSocialConnectionInTransaction(
          tx,
          terminalEvidence(tombstonedConnection, "late-attach-proof"),
        ),
      ),
    ).rejects.toSatisfy(errorCode("RECONCILIATION_PENDING"));
    await db.transaction((tx) =>
      capacity.releaseSocialConnectionInTransaction(tx, deleted),
    );

    membershipRevoked = true;
    await expect(
      db.transaction((tx) => {
        const nextConnectionId = "10000000-0000-4000-8000-000000000099";
        return capacity.reserveSocialConnectionInTransaction(tx, context, {
          connectionId: nextConnectionId,
          reservationKey: nextConnectionId,
        });
      }),
    ).rejects.toSatisfy(errorCode("FORBIDDEN"));
    membershipRevoked = false;
  });
});
