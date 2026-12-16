import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { mediaDeleteBindingSha256 } from "@/modules/creative/infrastructure/media/media-quota-evidence";
import { createCreativePilotStorageEvidenceBinding } from "@/modules/creative/infrastructure/media/pilot-storage-evidence";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import {
  assertNativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "@/test/native-database-allocation";
import type { PilotOpeningCollector } from "../application/pilot-ports";
import { beginPilotEnrollmentInTransaction } from "../application/pilot-service";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";
import {
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
} from "./pilot-repository";
import { createBillingPilotStorageQuota } from "./pilot-storage-quota";

const testUrl =
  process.env.PILOT_STORAGE_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const suite = testUrl ? describe : describe.skip;
suite("native fixed pilot storage with real Creative row evidence", () => {
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  const schema = `pilot_storage_${randomUUID().replaceAll("-", "")}`;
  const quota = createBillingPilotStorageQuota(
    createCreativePilotStorageEvidenceBinding(),
  );
  const actor = {
    userId: randomUUID(),
    clerkUserId: `pilot-storage-${randomUUID()}`,
    sessionId: "native-fixture",
  } as Actor;
  const policy = {
    policyVersion: PILOT_POLICY_VERSION,
    policyHash: PILOT_POLICY_HASH,
    disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  };
  beforeAll(async () => {
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      "native-pilot-storage-fixture-token-1234567890",
    );
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    const url = new URL(testUrl!);
    const allocation = process.env.NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST
      ? nativeAllocationForUrl(testUrl!)
      : undefined;
    if (
      !allocation &&
      (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
        !/^\/(test_brand_pilot_(billing|storage|ci)|test_brand_kit_ci)$/.test(
          url.pathname,
        ))
    )
      throw new Error(
        "Only the assigned isolated Billing fixture database is allowed",
      );
    client = postgres(testUrl!, {
      max: 5,
      connection: { search_path: `${schema},public` },
      onnotice: () => {},
    });
    if (allocation) {
      const [identity] =
        await client`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
      assertNativeDatabaseIdentity(allocation, {
        directory: String(identity.directory),
        version: String(identity.version),
        database: String(identity.database),
        role: String(identity.role),
        address: String(identity.address),
        port: Number(identity.port),
        oid: String(identity.oid),
      });
    }
    await client.unsafe(`create schema ${schema}`);
    const folder = fileURLToPath(
      new URL("../../../../drizzle/", import.meta.url),
    );
    const journal = JSON.parse(
      await readFile(`${folder}/meta/_journal.json`, "utf8"),
    ) as { entries: { tag: string }[] };
    await client.unsafe(
      "create extension if not exists vector with schema public; create extension if not exists pgcrypto with schema public;",
    );
    for (const entry of journal.entries) {
      try {
        await client.unsafe(
          (await readFile(`${folder}/${entry.tag}.sql`, "utf8"))
            .replaceAll("public.", `${schema}.`)
            .replaceAll('"public".', `"${schema}".`),
        );
      } catch (error) {
        throw new Error(
          `Canonical migration ${entry.tag}: ${String(error)} position=${(error as { position?: string }).position}`,
        );
      }
    }
    const tables = await client<
      { tablename: string }[]
    >`select tablename from pg_tables where schemaname=${schema} and tablename='billing_pilot_grants'`;
    if (!tables.length) {
      await client.unsafe(
        "alter table identity_operations add column if not exists purpose varchar(32) not null default 'workspace_create'; alter table creative_media add column if not exists quota_ledger_family varchar(8)",
      );
      await client.unsafe(
        (await readFile(new URL("./pilot-schema.sql", import.meta.url), "utf8"))
          .replaceAll("public.", `${schema}.`)
          .replaceAll('"public".', `"${schema}".`),
      );
    }
    db = drizzle(client);
    await client`insert into users(id,email,clerk_user_id) values(${actor.userId},${`${actor.userId}@example.test`},${actor.clerkUserId})`;
    await db.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );
  }, 60000);
  afterAll(async () => {
    if (client) {
      await client.unsafe(`drop schema ${schema} cascade`);
      await client.end();
      vi.unstubAllEnvs();
    }
  });
  async function workspace() {
    const id = randomUUID();
    await client.begin(async (tx) => {
      await tx`insert into identity_workspaces(id,name,owner_user_id) values(${id},'Native pilot fixture',${actor.userId})`;
      await tx`insert into identity_memberships(workspace_id,user_id) values(${id},${actor.userId})`;
    });
    return id;
  }
  async function enroll(
    id: string,
    collector: PilotOpeningCollector | null = createCreativePilotStorageOpeningCollector(),
  ) {
    return db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const lock = await beginPilotEnrollmentInTransaction(appTx, actor);
      const context = await requireWorkspaceInTransaction(
        appTx,
        actor,
        id,
        "owner",
      );
      const operationId = randomUUID();
      await recordPilotOwnerEnrollmentIntentInTransaction(
        appTx,
        actor,
        id,
        operationId,
        policy,
      );
      return grantPilotWorkspaceInTransaction(
        appTx,
        context,
        { source: "owner_enrollment", operationId },
        lock,
        collector ? { "storage.bytes": collector } : {},
        {},
        quota,
      );
    });
  }
  async function media(workspaceId: string, bytes: number) {
    const id = randomUUID();
    await client`insert into creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at) values(${id},${workspaceId},${actor.userId},${`creative/private/${workspaceId}/uploads/${id}`},'library',${bytes},now()+interval '1 day')`;
    return { workspaceId, mediaId: id };
  }
  async function run<T>(
    workspaceId: string,
    fn: (
      tx: AppTx,
      context: Awaited<ReturnType<typeof requireWorkspaceInTransaction>>,
    ) => Promise<T>,
  ) {
    return db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const context = await requireWorkspaceInTransaction(
        appTx,
        actor,
        workspaceId,
      );
      return fn(appTx, context);
    });
  }
  it("rolls back genuine Identity enrollment, audit, permanent slot and grant when opening is unavailable", async () => {
    const missing = await workspace();
    await expect(enroll(missing, null)).rejects.toThrow(
      /collector is required/,
    );
    expect(
      await client`select id from identity_operations where result_workspace_id=${missing}`,
    ).toHaveLength(0);
    expect(
      await client`select workspace_id from billing_pilot_actor_slots where workspace_id=${missing}`,
    ).toHaveLength(0);
    const id = await workspace();
    const unknown = {
      ...createCreativePilotStorageOpeningCollector(),
      async collectInTransaction() {
        throw new Error("deterministic source unavailable fixture");
      },
    } as PilotOpeningCollector;
    await expect(enroll(id, unknown)).rejects.toThrow();
    expect(
      await client`select id from billing_pilot_grants where workspace_id=${id}`,
    ).toHaveLength(0);
    expect(
      await client`select id from identity_operations where result_workspace_id=${id}`,
    ).toHaveLength(0);
    expect(
      await client`select id from identity_audit_events where workspace_id=${id}`,
    ).toHaveLength(0);
    expect(
      await client`select workspace_id from billing_pilot_actor_slots where workspace_id=${id}`,
    ).toHaveLength(0);
  });
  it("uses the actual 1 GiB policy, admits a fitting concurrent set, replays exactly and captures measured bytes", async () => {
    const id = await workspace();
    const decision = await enroll(id);
    expect((await enroll(id)).grantId).toBe(decision.grantId);
    expect(
      await client`select workspace_id from billing_pilot_actor_slots where workspace_id=${id}`,
    ).toHaveLength(1);
    expect(decision.meters["storage.bytes"].limit).toBe("1073741824");
    expect(decision.meters["storage.bytes"].mutationBindingReady).toBe(true);
    expect(await client`select id from billing_accounts`).toHaveLength(0);
    const mediaRows = await Promise.all(
      Array.from({ length: 11 }, () => media(id, 104857600)),
    );
    const attempts = await Promise.allSettled(
      mediaRows.map((locator) =>
        run(id, (tx, context) => quota.hold(tx, context, locator)),
      ),
    );
    expect(
      attempts
        .filter((result) => result.status === "rejected")
        .map(
          (result) =>
            (result as PromiseRejectedResult).reason?.cause?.message ??
            (result as PromiseRejectedResult).reason?.message,
        ),
    ).toEqual([expect.stringContaining("admission_denied")]);
    expect(
      attempts.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(10);
    const accepted =
      mediaRows[attempts.findIndex((result) => result.status === "fulfilled")];
    const first = await run(id, (tx, context) =>
      quota.hold(tx, context, accepted),
    );
    expect(
      await run(id, (tx, context) => quota.hold(tx, context, accepted)),
    ).toEqual(first);
    expect(
      await client`select id from billing_pilot_storage_effects where media_id=${accepted.mediaId}`,
    ).toHaveLength(1);
    await client`update creative_media set declared_bytes=declared_bytes-1 where id=${accepted.mediaId}`;
    await expect(
      run(id, (tx, context) => quota.hold(tx, context, accepted)),
    ).rejects.toThrow(/replay changed binding/);
    await client`update creative_media set declared_bytes=declared_bytes+1 where id=${accepted.mediaId}`;
    await expect(
      client`update billing_pilot_allocation_generations set current_effect_id=${randomUUID()},row_version=row_version+1 where reservation_id=${first.id}`,
    ).rejects.toThrow(/provenance is immutable/);
    const remainder = await media(id, 25165824);
    await run(id, (tx, context) => quota.hold(tx, context, remainder));
    const overflow = await media(id, 1);
    await expect(
      run(id, (tx, context) => quota.hold(tx, context, overflow)),
    ).rejects.toThrow(/admission_denied/);
    await client`update creative_media set status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',byte_size=declared_bytes-1,mime='image/png',checksum_sha256=${"a".repeat(64)},storage_version='deterministic-object-version' where id=${accepted.mediaId}`;
    await expect(
      run(id, (tx, context) => quota.capture(tx, context, accepted)),
    ).rejects.toThrow(/evidence is unavailable/);
    await client`update creative_media set status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',byte_size=declared_bytes,mime='image/png',checksum_sha256=${"a".repeat(64)},storage_version='deterministic-object-version' where id=${accepted.mediaId}`;
    await run(id, (tx, context) => quota.capture(tx, context, accepted));
    await run(id, (tx, context) => quota.capture(tx, context, accepted));
    const [totals] =
      await client`select used::text,held::text from billing_pilot_usage where workspace_id=${id} and meter='storage.bytes'`;
    expect(totals).toEqual({ used: "104857600", held: "968884224" });
    await expect(
      client`update billing_pilot_usage set used=0,known_used_lower_bound=0,version=version+1 where workspace_id=${id} and meter='storage.bytes'`,
    ).rejects.toThrow(/differs from current allocation/);
    await expect(
      client`update billing_pilot_storage_effects set binding_hash=${"b".repeat(64)} where media_id=${accepted.mediaId}`,
    ).rejects.toThrow(/append-only/);
    const capability = serviceCapabilityForCli("creative.jobs.run");
    const recoveryLease = randomUUID();
    await client`update creative_media set status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',byte_size=declared_bytes,mime='image/png',checksum_sha256=${"c".repeat(64)},storage_version='deterministic-recovery-version',recovery_lease_token=${recoveryLease},recovery_fence=1,recovery_lease_until=now()+interval '10 minutes' where id=${remainder.mediaId}`;
    await db.transaction((tx) =>
      quota.captureRecovery(tx as unknown as AppTx, capability, {
        ...remainder,
        leaseToken: recoveryLease,
        fenceVersion: 1,
      }),
    );
    await client`update billing_pilot_grants set state='revoked',revoked_at=now() where workspace_id=${id}`;
    await expect(
      run(id, (tx, context) => quota.capture(tx, context, accepted)),
    ).rejects.toThrow(/authority unavailable/);
    const successor = randomUUID();
    await client.begin(async (tx) => {
      await tx`insert into users(id,email,clerk_user_id) values(${successor},${`${successor}@example.test`},${`successor-${successor}`})`;
      await tx`insert into identity_memberships(workspace_id,user_id) values(${id},${successor})`;
      await tx`update identity_workspaces set owner_user_id=${successor} where id=${id}`;
      await tx`delete from identity_memberships where workspace_id=${id} and user_id=${actor.userId}`;
    });
    const effectId = randomUUID(),
      leaseToken = randomUUID();
    const objectKey = `creative/private/${id}/uploads/${accepted.mediaId}`;
    const binding = mediaDeleteBindingSha256({
      workspaceId: id,
      uploadId: accepted.mediaId,
      actorId: actor.userId,
      reservationKey: `creative:upload:${accepted.mediaId}`,
      objectKey,
      objectVersion: "deterministic-object-version",
      multipartUploadId: null,
    });
    await client`update creative_media set status='rejected',upload_state='cleanup_pending',quota_state='release_pending',recovery_lease_token=${leaseToken},recovery_fence=2,recovery_lease_until=now()+interval '10 minutes' where id=${accepted.mediaId}`;
    await client`insert into creative_media_effects(id,workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,object_version,provider_request_id,command_binding_sha256,outcome,recovery_lease_token,recovery_fence,recovery_lease_until) select ${effectId},workspace_id,id,created_by,'delete',${`creative:upload:${accepted.mediaId}`},object_key,storage_version,'deterministic-provider-delete',${binding},'unknown',recovery_lease_token,recovery_fence,recovery_lease_until from creative_media where id=${accepted.mediaId}`;
    const locator = { ...accepted, effectId, leaseToken, fenceVersion: 2 };
    await expect(
      db.transaction((tx) =>
        quota.reconcileDeleted(tx as unknown as AppTx, capability, locator),
      ),
    ).rejects.toThrow(/evidence is unavailable/);
    expect(
      (
        await client`select used::text from billing_pilot_usage where workspace_id=${id} and meter='storage.bytes'`
      )[0].used,
    ).toBe("130023424");
    await client`update creative_media_effects set outcome='deleted' where id=${effectId}`;
    await db.transaction((tx) =>
      quota.reconcileDeleted(tx as unknown as AppTx, capability, locator),
    );
    await db.transaction((tx) =>
      quota.reconcileDeleted(tx as unknown as AppTx, capability, locator),
    );
    expect(
      (
        await client`select used::text from billing_pilot_usage where workspace_id=${id} and meter='storage.bytes'`
      )[0].used,
    ).toBe("25165824");
    expect(
      await client`select id from billing_pilot_storage_effects where media_id=${accepted.mediaId} and kind='release_used'`,
    ).toHaveLength(1);
    expect(
      await client`select requested::text,committed::text,held::text,released::text from billing_pilot_reservation_lines where reservation_id=${first.id}`,
    ).toEqual([
      {
        requested: "104857600",
        committed: "104857600",
        held: "0",
        released: "0",
      },
    ]);
  }, 60000);
  it("serializes concurrent permanent slots while a revoked transferred workspace keeps its slot", async () => {
    const candidates = await Promise.all([workspace(), workspace()]);
    const results = await Promise.allSettled(
      candidates.map((id) => enroll(id)),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results
        .filter((result) => result.status === "rejected")
        .map((result) => (result as PromiseRejectedResult).reason.message),
    ).toEqual([
      expect.stringContaining("used both free pilot workspace slots"),
    ]);
    expect(
      await client`select workspace_id from billing_pilot_actor_slots where actor_id=${actor.userId}`,
    ).toHaveLength(2);
    const failed =
      candidates[results.findIndex((result) => result.status === "rejected")];
    expect(
      await client`select id from identity_operations where result_workspace_id=${failed}`,
    ).toHaveLength(0);
    expect(
      await client`select id from billing_pilot_grants where workspace_id=${failed}`,
    ).toHaveLength(0);
  });
});
