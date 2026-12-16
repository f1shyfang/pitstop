import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it } from "vitest";
import type { AppTx } from "@/lib/db";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";
import { PublishingRepository } from "./repository";
import * as schema from "./schema";
import { createDurableCredentialVault } from "./secrets";

const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
const workspaceId = "00000000-0000-4000-8000-000000000001";
const databases: PGlite[] = [];

async function database() {
  const db = new PGlite();
  databases.push(db);
  await db.exec(`
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
    CREATE TABLE users(id uuid PRIMARY KEY);
    CREATE TABLE identity_audit_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_user_id uuid, actor_kind text NOT NULL, action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO identity_workspaces VALUES ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
    INSERT INTO users VALUES ('00000000-0000-4000-8000-000000000002');
    INSERT INTO users VALUES ('00000000-0000-4000-8000-000000000003');
  `);
  await db.exec(await readFile(migrationPath, "utf8"));
  await applyPublishingConnectionComponentColumns(db);
  return db;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

describe("Publishing reserved migration 0007 in PGlite", () => {
  it("models the credential reference with the canonical tenant-composite metadata", () => {
    const accountTable = getTableConfig(schema.publishingAccounts);
    const credentialReference = accountTable.foreignKeys.find(
      (foreignKey) =>
        foreignKey.getName() === "publishing_accounts_credential_fk",
    );

    expect(
      accountTable.columns.find((column) => column.name === "credential_id")
        ?.notNull,
    ).toBe(false);
    if (!credentialReference) {
      throw new Error("The canonical credential foreign key is missing");
    }
    const reference = credentialReference.reference();
    expect(reference.columns.map((column) => column.name)).toEqual([
      "workspace_id",
      "credential_id",
    ]);
    expect(getTableConfig(reference.foreignTable).name).toBe(
      "publishing_credential_vault",
    );
    expect(reference.foreignColumns.map((column) => column.name)).toEqual([
      "workspace_id",
      "id",
    ]);
    expect(credentialReference.onDelete).toBe("no action");
    expect(credentialReference.onUpdate).toBe("no action");

    const vaultTable = getTableConfig(schema.publishingCredentialVault);
    const supportingUniqueConstraint = vaultTable.uniqueConstraints.find(
      (constraint) =>
        constraint.name === "publishing_credential_vault_workspace_id_id_key",
    );
    expect(
      supportingUniqueConstraint?.columns.map((column) => column.name),
    ).toEqual(["workspace_id", "id"]);
  });

  it("applies actual SQL and enforces workspace references and policy bounds", async () => {
    const db = await database();
    await db.exec(`
      INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
      VALUES ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','tiktok','subject-1','Studio');
      INSERT INTO publishing_policies(workspace_id,account_id,mode,daily_limit)
      VALUES ('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','tiktok_direct',10);
    `);
    await expect(
      db.exec(`INSERT INTO publishing_policies(workspace_id,account_id,mode,daily_limit)
      VALUES ('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','tiktok_inbox',11)`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO publishing_credential_vault(workspace_id,provider,purpose,subject_ref,key_id,sealed_payload)
        VALUES ('00000000-0000-4000-8000-000000000001','provider','unknown-purpose','subject:1','key-v1',decode(repeat('00',29),'hex'))`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO publishing_credential_vault(workspace_id,provider,purpose,subject_ref,key_id,sealed_payload)
        VALUES ('00000000-0000-4000-8000-000000000001','provider','advertising','subject:1','key with spaces',decode(repeat('00',29),'hex'))`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO publishing_credential_vault(workspace_id,provider,purpose,subject_ref,key_id,payload_version,sealed_payload)
        VALUES ('00000000-0000-4000-8000-000000000001','provider','advertising','subject:1','key-v1',2,decode(repeat('00',29),'hex'))`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO publishing_credential_vault(workspace_id,provider,purpose,subject_ref,key_id,revision,sealed_payload)
        VALUES ('00000000-0000-4000-8000-000000000001','provider','advertising','subject:1','key-v1',0,decode(repeat('00',29),'hex'))`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO publishing_credential_vault(workspace_id,provider,purpose,subject_ref,key_id,sealed_payload)
        VALUES ('00000000-0000-4000-8000-000000000001','provider','advertising','subject:1','key-v1',decode(repeat('00',28),'hex'))`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO publishing_accounts(workspace_id,provider,provider_subject,display_name)
      VALUES ('00000000-0000-4000-8000-000000000099','tiktok','foreign','Foreign')`),
    ).rejects.toThrow();
  });

  it("appends immutable observations and deduplicates without substituting operation binding", async () => {
    const db = await database();
    await db.exec(`
      INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,created_by)
      VALUES ('20000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','digest','00000000-0000-4000-8000-000000000002');
      INSERT INTO publishing_operation_headers(workspace_id,operation_key,placement_id,binding_digest)
      VALUES ('00000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','original');
      INSERT INTO publishing_operation_observations(workspace_id,operation_key,observation_digest,visibility,external_id)
      VALUES ('00000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','processing','processing',NULL);
      INSERT INTO publishing_operation_current(workspace_id,operation_key,observation_id)
      SELECT workspace_id,operation_key,id FROM publishing_operation_observations LIMIT 1;
      INSERT INTO publishing_operation_observations(workspace_id,operation_key,observation_digest,visibility,external_id)
      VALUES ('00000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','public-proof','public','urn:provider:7');
    `);
    const result = await db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM publishing_operation_observations`,
    );
    expect(result.rows[0]?.count).toBe(2);
    await expect(
      db.exec(`INSERT INTO publishing_operation_observations(workspace_id,operation_key,observation_digest,visibility)
      VALUES ('00000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','public-proof','private')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO publishing_operation_current(workspace_id,operation_key,observation_id)
      SELECT '00000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001',id
      FROM publishing_operation_observations WHERE observation_digest='processing'`),
    ).rejects.toThrow();
  });

  it("stores durable encrypted references, rotates keys, scopes bindings and revokes", async () => {
    const db = await database();
    const orm = drizzlePglite(db, { schema });
    const keys = new Map([
      ["key-v1", new Uint8Array(32).fill(11)],
      ["key-v2", new Uint8Array(32).fill(22)],
    ]);
    const keyring = { getKey: async (id: string) => keys.get(id) ?? null };
    const binding = {
      workspaceId: "00000000-0000-4000-8000-000000000001",
      provider: "meta_ads",
      purpose: "advertising" as const,
      subjectRef: "ad-account:opaque-1",
    };
    const payload = {
      accessToken: "private-token-value",
      refreshToken: null,
      scopes: ["ads_read"],
      expiresAt: "2026-10-25T01:00:00.000Z",
    };
    const actor = { actorUserId: null, actorKind: "system" as const };
    const firstVault = createDurableCredentialVault(keyring, {
      activeKeyId: "key-v1",
      now: () => new Date("2026-10-25T00:00:00.000Z"),
    });
    const stored = await orm.transaction((tx) =>
      firstVault.store(tx as unknown as AppTx, binding, payload, actor),
    );
    const raw = await db.query<{ sealed_payload: Uint8Array }>(
      "SELECT sealed_payload FROM publishing_credential_vault WHERE id=$1",
      [stored.credentialRef],
    );
    expect(
      Buffer.from(raw.rows[0]!.sealed_payload).includes(
        Buffer.from(payload.accessToken),
      ),
    ).toBe(false);
    await expect(
      orm.transaction((tx) =>
        firstVault.load(
          tx as unknown as AppTx,
          binding,
          stored.credentialRef,
          actor,
        ),
      ),
    ).resolves.toMatchObject({ payload, revision: 1, keyId: "key-v1" });
    await expect(
      orm.transaction((tx) =>
        firstVault.load(
          tx as unknown as AppTx,
          { ...binding, purpose: "publishing" },
          stored.credentialRef,
          actor,
        ),
      ),
    ).resolves.toBeNull();
    await expect(
      orm.transaction((tx) =>
        firstVault.load(
          tx as unknown as AppTx,
          { ...binding, subjectRef: "ad-account:foreign" },
          stored.credentialRef,
          actor,
        ),
      ),
    ).resolves.toBeNull();
    const rotatedVault = createDurableCredentialVault(keyring, {
      activeKeyId: "key-v2",
      now: () => new Date("2026-10-25T00:00:00.000Z"),
    });
    const rotated = await orm.transaction((tx) =>
      rotatedVault.rotate(
        tx as unknown as AppTx,
        binding,
        stored.credentialRef,
        1,
        actor,
      ),
    );
    expect(rotated).toEqual({ revision: 2, keyId: "key-v2" });
    await expect(
      orm.transaction((tx) =>
        rotatedVault.load(
          tx as unknown as AppTx,
          binding,
          stored.credentialRef,
          actor,
        ),
      ),
    ).resolves.toMatchObject({ payload, revision: 2, keyId: "key-v2" });
    const expired = await orm.transaction((tx) =>
      rotatedVault.store(
        tx as unknown as AppTx,
        { ...binding, subjectRef: "ad-account:expired" },
        { ...payload, expiresAt: "2026-10-24T23:59:00.000Z" },
        actor,
      ),
    );
    await expect(
      orm.transaction((tx) =>
        rotatedVault.load(
          tx as unknown as AppTx,
          { ...binding, subjectRef: "ad-account:expired" },
          expired.credentialRef,
          actor,
        ),
      ),
    ).resolves.toBeNull();
    const tampered = await orm.transaction((tx) =>
      firstVault.store(
        tx as unknown as AppTx,
        { ...binding, subjectRef: "ad-account:tampered" },
        payload,
        actor,
      ),
    );
    await db.exec(
      `UPDATE publishing_credential_vault SET sealed_payload=set_byte(sealed_payload,28,get_byte(sealed_payload,28)#1) WHERE id='${tampered.credentialRef}'`,
    );
    await expect(
      orm.transaction((tx) =>
        firstVault.load(
          tx as unknown as AppTx,
          { ...binding, subjectRef: "ad-account:tampered" },
          tampered.credentialRef,
          actor,
        ),
      ),
    ).rejects.toThrow();
    const missingKeyVault = createDurableCredentialVault(
      {
        getKey: async (id: string) => (id === "key-v2" ? keys.get(id)! : null),
      },
      {
        activeKeyId: "key-v2",
        now: () => new Date("2026-10-25T00:00:00.000Z"),
      },
    );
    await expect(
      orm.transaction((tx) =>
        missingKeyVault.load(
          tx as unknown as AppTx,
          { ...binding, subjectRef: "ad-account:tampered" },
          tampered.credentialRef,
          actor,
        ),
      ),
    ).rejects.toThrow(/key is unavailable/);
    await orm.transaction((tx) =>
      rotatedVault.revoke(
        tx as unknown as AppTx,
        binding,
        stored.credentialRef,
        actor,
      ),
    );
    await expect(
      orm.transaction((tx) =>
        rotatedVault.load(
          tx as unknown as AppTx,
          binding,
          stored.credentialRef,
          actor,
        ),
      ),
    ).resolves.toBeNull();
    const audit = await db.query<{ action: string; target_type: string }>(
      "SELECT action,target_type FROM identity_audit_events WHERE target_type='credential'",
    );
    expect(audit.rows.length).toBeGreaterThanOrEqual(6);
    expect(
      audit.rows.every(
        (row) => row.action === "publishing.credential.accessed",
      ),
    ).toBe(true);
  });

  it("keeps immutable operation bindings and appends ordered deduplicated feed observations", async () => {
    const db = await database();
    await db.exec(`INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,created_by)
      VALUES ('20000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','draft','00000000-0000-4000-8000-000000000002')`);
    const orm = drizzlePglite(db, { schema });
    const result = await orm.transaction(async (tx) => {
      const repository = new PublishingRepository(
        tx as unknown as AppTx,
        "00000000-0000-4000-8000-000000000001",
      );
      const base = {
        operationKey: "40000000-0000-4000-8000-000000000001",
        placementId: "20000000-0000-4000-8000-000000000001",
        bindingDigest: "immutable-binding",
      };
      const first = await repository.appendObservation({
        ...base,
        observationDigest: "processing-digest",
        visibility: "processing",
        externalId: null,
        providerObservedAt: new Date("2026-10-25T00:00:02Z"),
        reason: null,
      });
      const second = await repository.appendObservation({
        ...base,
        observationDigest: "public-digest",
        visibility: "public",
        externalId: "urn:provider:99",
        providerObservedAt: new Date("2026-10-25T00:00:01Z"),
        reason: null,
      });
      const duplicate = await repository.appendObservation({
        ...base,
        observationDigest: "public-digest",
        visibility: "public",
        externalId: "urn:provider:99",
        providerObservedAt: new Date("2026-10-25T00:00:01Z"),
        reason: null,
      });
      await expect(
        repository.bindRemoteOperation({ ...base, bindingDigest: "changed" }),
      ).rejects.toThrow(/immutable/);
      return {
        first,
        second,
        duplicate,
        feed: await repository.listFeed({ after: BigInt(0), limit: 10 }),
      };
    });
    expect(result.first.sequence).toBe(BigInt(1));
    expect(result.second.sequence).toBe(BigInt(2));
    expect(result.duplicate.duplicate).toBe(true);
    expect(result.feed.resyncRequired).toBe(false);
    expect(result.feed.events.map((event) => event.state)).toEqual([
      "processing",
      "public",
    ]);
    expect(result.feed.events.map((event) => event.sequence)).toEqual([
      BigInt(1),
      BigInt(2),
    ]);
    await orm.transaction((tx) =>
      new PublishingRepository(tx as unknown as AppTx, workspaceId).pruneFeed({
        beforeSequence: BigInt(2),
      }),
    );
    const resync = await orm.transaction((tx) =>
      new PublishingRepository(tx as unknown as AppTx, workspaceId).listFeed({
        after: BigInt(0),
        limit: 10,
      }),
    );
    expect(resync).toMatchObject({
      resyncRequired: true,
      watermark: BigInt(2),
      events: [],
    });
    expect(resync.snapshot).toHaveLength(1);
    const current = await db.query<{ visibility: string }>(
      `SELECT o.visibility FROM publishing_operation_current c
       JOIN publishing_operation_observations o ON o.workspace_id=c.workspace_id
        AND o.operation_key=c.operation_key AND o.id=c.observation_id
       WHERE c.operation_key='40000000-0000-4000-8000-000000000001'`,
    );
    expect(current.rows).toEqual([{ visibility: "public" }]);
    const count = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM publishing_operation_observations",
    );
    expect(count.rows[0]?.count).toBe(2);
  });

  it("fences durable jobs and never reclaims an expired effectful lease", async () => {
    const db = await database();
    await db.exec(`
      INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,created_by,state)
      VALUES ('20000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','draft','00000000-0000-4000-8000-000000000002','scheduled');
      INSERT INTO publishing_jobs(id,workspace_id,placement_id,initiator_user_id,not_before)
      VALUES ('50000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','2026-10-25T00:00:00Z');
    `);
    const orm = drizzlePglite(db, { schema });
    const repo = new PublishingRepository(
      orm as unknown as AppTx,
      "00000000-0000-4000-8000-000000000001",
    );
    const now = new Date("2026-10-25T00:00:01Z");
    const claimed = await repo.claimJob({
      jobId: "50000000-0000-4000-8000-000000000001",
      now,
      leaseUntil: new Date("2026-10-25T00:01:00Z"),
    });
    expect(claimed?.fence).toBe(1);
    expect(
      await repo.markJobEffectStarted({
        jobId: claimed!.id,
        fence: claimed!.fence,
        now,
      }),
    ).toBe(true);
    const expired = new Date("2026-10-25T00:02:00Z");
    expect(
      await repo.claimJob({
        jobId: claimed!.id,
        now: expired,
        leaseUntil: new Date("2026-10-25T00:03:00Z"),
      }),
    ).toBeNull();
    const persisted = await db.query<{ status: string; reason: string }>(
      "SELECT status,reason FROM publishing_jobs WHERE id=$1",
      [claimed!.id],
    );
    expect(persisted.rows).toEqual([
      { status: "attention", reason: "effect_requires_reconciliation" },
    ]);
    await repo.recordStaleEvidence({
      jobId: claimed!.id,
      fence: claimed!.fence,
      evidenceDigest: "provider-evidence-sha256",
      redactedEvidence: { phase: "status_lookup", outcome: "processing" },
    });
    const evidence = await db.query<{ redacted_evidence: unknown }>(
      "SELECT redacted_evidence FROM publishing_evidence_inbox WHERE job_id=$1",
      [claimed!.id],
    );
    expect(evidence.rows).toEqual([
      { redacted_evidence: { phase: "status_lookup", outcome: "processing" } },
    ]);
  });
});
