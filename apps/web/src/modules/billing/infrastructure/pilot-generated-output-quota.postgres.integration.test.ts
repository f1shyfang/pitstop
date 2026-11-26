import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { createCreativePilotStorageEvidenceBinding } from "@/modules/creative/infrastructure/media/pilot-storage-evidence";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import { createCreativePilotGeneratedOutputEvidenceBinding } from "@/modules/creative/infrastructure/pilot-generated-output-evidence";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import {
  assertNativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "@/test/native-database-allocation";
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

// This suite deliberately has no generic TEST_DATABASE_URL/DATABASE_URL fallback.
const testUrl = process.env.PILOT_GENERATED_OUTPUT_TEST_DATABASE_URL;
const suite = testUrl ? describe : describe.skip;
function sameDatabaseTarget(candidate: URL, configured: string | undefined) {
  if (!configured) return false;
  try {
    const other = new URL(configured);
    return (
      candidate.protocol === other.protocol &&
      candidate.hostname === other.hostname &&
      candidate.port === other.port &&
      candidate.pathname === other.pathname
    );
  } catch {
    return false;
  }
}
suite("native PostgreSQL generated-output storage holds", () => {
  let client: ReturnType<typeof postgres>;
  let observer: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let schemaCreated = false;
  const schema = `pilot_output_${randomUUID().replaceAll("-", "")}`;
  const quota = createBillingPilotGeneratedOutputQuota(
    createCreativePilotGeneratedOutputEvidenceBinding(),
  );
  const uploadQuota = createBillingPilotStorageQuota(
    createCreativePilotStorageEvidenceBinding(),
  );
  let upgradedWorkspaceId: string;
  let priorUploadLocator: { workspaceId: string; mediaId: string };
  let preUpgradeUploadState: Awaited<ReturnType<typeof uploadState>>;
  let postUpgradeUploadState: Awaited<ReturnType<typeof uploadState>>;
  let legacyHoldWorkspaceId: string;
  let legacyHoldJobId: string;
  let legacyHoldLeaseToken: string;
  let preUpgradeGeneratedOutputState: Awaited<
    ReturnType<typeof generatedOutputHoldState>
  >;
  let preUpgradeGeneratedOutputLease: {
    lease_token: string | null;
    lease_until: string | null;
  };
  let postUpgradeGeneratedOutputLease: {
    lease_token: string | null;
    lease_until: string | null;
    claim_fence: number;
  };
  let postUpgradeGeneratedOutputState: Awaited<
    ReturnType<typeof generatedOutputHoldState>
  >;
  const owner = {
    userId: randomUUID(),
    clerkUserId: `native-output-${randomUUID()}`,
    sessionId: "native-generated-output-fixture",
  } as Actor;
  const policy = {
    policyVersion: PILOT_POLICY_VERSION,
    policyHash: PILOT_POLICY_HASH,
    disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  };
  const legacyHoldOwner = {
    userId: randomUUID(),
    clerkUserId: `native-legacy-output-${randomUUID()}`,
    sessionId: "native-generated-output-legacy-lease",
  } as Actor;

  beforeAll(async () => {
    if (!testUrl) throw new Error("Explicit native test URL is required");
    let url: URL;
    try {
      url = new URL(testUrl);
    } catch {
      throw new Error("Explicit native PostgreSQL test URL is malformed");
    }
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      !/^\/test_[a-zA-Z0-9_]+$/.test(url.pathname) ||
      sameDatabaseTarget(url, process.env.DATABASE_URL) ||
      sameDatabaseTarget(url, process.env.DATABASE_URL_UNPOOLED)
    )
      throw new Error(
        "Only an explicit loopback PostgreSQL test URL distinct from application database URLs is allowed",
      );
    const allocation = process.env.NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST
      ? nativeAllocationForUrl(testUrl)
      : undefined;
    client = postgres(testUrl, {
      max: 5,
      connect_timeout: 5,
      idle_timeout: 5,
      connection: {
        search_path: `${schema},public`,
        statement_timeout: 15_000,
        idle_in_transaction_session_timeout: 15_000,
      },
      onnotice: () => {},
    });
    observer = postgres(testUrl, {
      max: 1,
      connect_timeout: 5,
      idle_timeout: 5,
      connection: { statement_timeout: 5_000 },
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
    schemaCreated = true;
    const folder = fileURLToPath(
      new URL("../../../../drizzle/", import.meta.url),
    );
    const journal = JSON.parse(
      await readFile(`${folder}/meta/_journal.json`, "utf8"),
    ) as { entries: { tag: string }[] };
    await client.unsafe(
      "create extension if not exists vector with schema public; create extension if not exists pgcrypto with schema public;",
    );
    const generatedOutputIndex = journal.entries.findIndex(
      (entry) => entry.tag === "0019_generated_output_capacity",
    );
    if (generatedOutputIndex < 0)
      throw new Error("Canonical generated-output hold migration is missing");
    async function applyMigration(tag: string) {
      try {
        await client.unsafe(
          (await readFile(`${folder}/${tag}.sql`, "utf8"))
            .replaceAll("public.", `${schema}.`)
            .replaceAll('"public".', `"${schema}".`),
        );
      } catch (error) {
        throw new Error(
          `Canonical migration ${tag}: ${String(error)} position=${(error as { position?: string }).position}`,
        );
      }
    }
    for (const entry of journal.entries.slice(0, generatedOutputIndex))
      await applyMigration(entry.tag);
    db = drizzle(client);
    await client`insert into users(id,email,clerk_user_id) values(${owner.userId},${`${owner.userId}@native-output.invalid`},${owner.clerkUserId})`;
    await client`insert into users(id,email,clerk_user_id) values(${legacyHoldOwner.userId},${`${legacyHoldOwner.userId}@native-legacy-output.invalid`},${legacyHoldOwner.clerkUserId})`;
    await db.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );

    // Establish a real preexisting Pilot upload before the additive generated-output migration.
    upgradedWorkspaceId = await workspace();
    const mediaId = randomUUID();
    priorUploadLocator = { workspaceId: upgradedWorkspaceId, mediaId };
    await client`
      insert into creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at)
      values(${mediaId},${upgradedWorkspaceId},${owner.userId},${`creative/private/${upgradedWorkspaceId}/uploads/${mediaId}`},'library',1048576,now()+interval '1 day')
    `;
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const context = await requireWorkspaceInTransaction(
        appTx,
        owner,
        upgradedWorkspaceId,
        "member",
      );
      await uploadQuota.hold(appTx, context, priorUploadLocator);
    });
    preUpgradeUploadState = await uploadState(priorUploadLocator);
    await applyMigration(journal.entries[generatedOutputIndex]!.tag);

    // Seed this real held reservation after 0019 but before 0020. Keep it in a
    // separate workspace so it cannot change the concurrency fixture's budget.
    // Its active lease must survive the additive claim-fence column intact.
    legacyHoldWorkspaceId = await workspace(legacyHoldOwner);
    legacyHoldJobId = await job(
      legacyHoldWorkspaceId,
      "video",
      legacyHoldOwner,
    );
    legacyHoldLeaseToken = randomUUID();
    await client`
      update creative_jobs set lease_token=${legacyHoldLeaseToken},
        lease_until=clock_timestamp()+interval '1 hour'
      where workspace_id=${legacyHoldWorkspaceId} and id=${legacyHoldJobId}
    `;
    await db.transaction((tx) =>
      holdInTx(
        tx as unknown as AppTx,
        legacyHoldWorkspaceId,
        legacyHoldJobId,
        legacyHoldOwner,
      ),
    );
    preUpgradeGeneratedOutputState = await generatedOutputHoldState(
      legacyHoldWorkspaceId,
      legacyHoldJobId,
    );
    preUpgradeGeneratedOutputLease = await generatedOutputLeaseState(
      legacyHoldWorkspaceId,
      legacyHoldJobId,
    );

    for (const entry of journal.entries.slice(generatedOutputIndex + 1))
      await applyMigration(entry.tag);
    const allocationTable = await client<{ tablename: string }[]>`
      select tablename from pg_tables
      where schemaname=${schema} and tablename='billing_pilot_generated_output_allocations'
    `;
    expect(allocationTable).toEqual([
      { tablename: "billing_pilot_generated_output_allocations" },
    ]);
    postUpgradeUploadState = await uploadState(priorUploadLocator);
    expect(postUpgradeUploadState).toEqual(preUpgradeUploadState);
    postUpgradeGeneratedOutputState = await generatedOutputHoldState(
      legacyHoldWorkspaceId,
      legacyHoldJobId,
    );
    expect(postUpgradeGeneratedOutputState).toEqual(
      preUpgradeGeneratedOutputState,
    );
    const [postUpgradeGeneratedOutputLeaseRow] = await client<
      {
        lease_token: string | null;
        lease_until: string | null;
        claim_fence: number;
      }[]
    >`
      select lease_token::text,lease_until::text,claim_fence::int
      from creative_jobs where workspace_id=${legacyHoldWorkspaceId} and id=${legacyHoldJobId}
    `;
    postUpgradeGeneratedOutputLease = postUpgradeGeneratedOutputLeaseRow!;
    expect(postUpgradeGeneratedOutputLease).toMatchObject({
      ...preUpgradeGeneratedOutputLease,
      claim_fence: 0,
    });
  }, 60000);

  afterAll(async () => {
    let cleanupError: unknown;
    try {
      if (client && schemaCreated)
        await client.unsafe(`drop schema ${schema} cascade`);
    } catch (error) {
      cleanupError = error;
    } finally {
      const closes = await Promise.allSettled(
        [client?.end(), observer?.end()].filter(
          (promise): promise is Promise<void> => promise !== undefined,
        ),
      );
      if (!cleanupError) {
        const closeFailure = closes.find(
          (result): result is PromiseRejectedResult =>
            result.status === "rejected",
        );
        if (closeFailure) cleanupError = closeFailure.reason;
      }
    }
    vi.unstubAllEnvs();
    if (cleanupError) throw cleanupError;
  });

  async function workspace(workspaceOwner: Actor = owner) {
    const id = randomUUID();
    await client.begin(async (tx) => {
      await tx`insert into identity_workspaces(id,name,owner_user_id) values(${id},'Native generated-output fixture',${workspaceOwner.userId})`;
      await tx`insert into identity_memberships(workspace_id,user_id) values(${id},${workspaceOwner.userId})`;
    });
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const enrollmentLock = await beginPilotEnrollmentInTransaction(
        appTx,
        workspaceOwner,
      );
      const context = await requireWorkspaceInTransaction(
        appTx,
        workspaceOwner,
        id,
        "owner",
      );
      const operationId = randomUUID();
      await recordPilotOwnerEnrollmentIntentInTransaction(
        appTx,
        workspaceOwner,
        id,
        operationId,
        policy,
      );
      await grantPilotWorkspaceInTransaction(
        appTx,
        context,
        { source: "owner_enrollment", operationId },
        enrollmentLock,
        { "storage.bytes": createCreativePilotStorageOpeningCollector() },
      );
    });
    return id;
  }

  async function uploadState(locator: {
    workspaceId: string;
    mediaId: string;
  }) {
    const [media] = await client<
      {
        id: string;
        reservation_id: string | null;
        quota_ledger_family: string | null;
        declared_bytes: string;
        status: string;
        upload_state: string;
        quota_state: string;
      }[]
    >`
      select id,reservation_id,quota_ledger_family,declared_bytes::text,status,upload_state,quota_state
      from creative_media where workspace_id=${locator.workspaceId} and id=${locator.mediaId}
    `;
    const [allocation] = await client<
      {
        id: string;
        reservation_id: string;
        state: string;
        quantity: string;
        generation: number;
        effect_id: string;
        effect_kind: string;
        binding_hash: string;
        effect_count: number;
      }[]
    >`
      select a.id,g.reservation_id,g.state,g.quantity::text,g.generation,
        g.current_storage_effect_id as effect_id,e.kind as effect_kind,e.binding_hash,
        (select count(*)::int from billing_pilot_storage_effects all_effects where all_effects.allocation_id=a.id) as effect_count
      from billing_pilot_resource_allocations a
      join billing_pilot_allocation_generations g on g.allocation_id=a.id and g.generation=a.current_generation
      join billing_pilot_storage_effects e on e.id=g.current_storage_effect_id
      where a.workspace_id=${locator.workspaceId} and a.resource_id=${locator.mediaId} and a.meter='storage.bytes'
    `;
    const [usage] = await client<
      { used: string; held: string; version: string }[]
    >`
      select used::text,held::text,version::text from billing_pilot_usage
      where workspace_id=${locator.workspaceId} and meter='storage.bytes'
    `;
    return { media, allocation, usage };
  }

  async function generatedOutputHoldState(workspaceId: string, jobId: string) {
    const [jobRow] = await client<
      {
        reservation_id: string | null;
        quota_reservation_id: string | null;
        quota_key: string | null;
        quota_bytes: string | null;
        quota_state: string;
      }[]
    >`
      select reservation_id,output_quota_reservation_id as quota_reservation_id,
        output_quota_key as quota_key,output_quota_bytes::text as quota_bytes,
        output_quota_state as quota_state
      from creative_jobs where workspace_id=${workspaceId} and id=${jobId}
    `;
    const [allocation] = await client<
      {
        id: string;
        reservation_id: string;
        state: string;
        requested_bytes: string;
        actual_bytes: string | null;
        version: string;
        current_effect_id: string;
      }[]
    >`
      select id,reservation_id,state,requested_bytes::text,actual_bytes::text,
        version::text,current_effect_id
      from billing_pilot_generated_output_allocations
      where workspace_id=${workspaceId} and job_id=${jobId}
    `;
    if (!allocation)
      throw new Error("Pre-upgrade generated-output allocation is missing");
    const [line] = await client<
      {
        requested: string;
        held: string;
        committed: string;
        released: string;
        version: string;
        resource_id: string | null;
        evidence_id: string | null;
      }[]
    >`
      select requested::text,held::text,committed::text,released::text,version::text,
        resource_id,evidence_id
      from billing_pilot_reservation_lines
      where reservation_id=${allocation.reservation_id}
        and meter='storage.bytes'
    `;
    const [usage] = await client<
      { used: string; held: string; version: string; totals_state: string }[]
    >`
      select used::text,held::text,version::text,totals_state
      from billing_pilot_usage where workspace_id=${workspaceId} and meter='storage.bytes'
    `;
    return { job: jobRow, allocation, line, usage };
  }

  async function generatedOutputLeaseState(workspaceId: string, jobId: string) {
    const [state] = await client<
      { lease_token: string | null; lease_until: string | null }[]
    >`
      select lease_token::text,lease_until::text
      from creative_jobs where workspace_id=${workspaceId} and id=${jobId}
    `;
    if (!state) throw new Error("Pre-upgrade generated-output job is missing");
    return state;
  }

  async function job(
    workspaceId: string,
    operation: "image" | "video" = "video",
    actor: Actor = owner,
  ) {
    const id = randomUUID();
    const quoteId = randomUUID();
    const inputHash = "a".repeat(64);
    const snapshot = JSON.stringify({ prompt: "native fixture" });
    await client`
      insert into creative_quotes(id,workspace_id,actor_id,operation,input_snapshot,input_hash,billing_quote_id,price,capability_version,expires_at)
      values(${quoteId},${workspaceId},${actor.userId},${operation},${snapshot}::jsonb,${inputHash},${`billing-${quoteId}`},'{}'::jsonb,'fixture',now()+interval '1 day')
    `;
    await client`
      insert into creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,execution_state,settlement_state,provider_client_ref,reservation_id)
      values(${id},${workspaceId},${actor.userId},${quoteId},${operation},${snapshot}::jsonb,${inputHash},${`fixture:${id}`},${"b".repeat(64)},'queued','reserved',${`creative:${id}`},${`credit-${id}`})
    `;
    return id;
  }

  async function holdInTx(
    tx: AppTx,
    workspaceId: string,
    jobId: string,
    actor: Actor = owner,
  ) {
    const context = await requireWorkspaceInTransaction(
      tx,
      actor,
      workspaceId,
      "member",
    );
    return quota.holdInTransaction(tx, context, { workspaceId, jobId });
  }

  it("preserves an existing Creative hold and lease across 0020, then rejects the stale token", async () => {
    expect(preUpgradeGeneratedOutputLease).toEqual({
      lease_token: legacyHoldLeaseToken,
      lease_until: postUpgradeGeneratedOutputLease.lease_until,
    });
    expect(postUpgradeGeneratedOutputLease).toMatchObject({
      ...preUpgradeGeneratedOutputLease,
      claim_fence: 0,
    });
    expect(postUpgradeGeneratedOutputState).toEqual(
      preUpgradeGeneratedOutputState,
    );

    const reclaimedToken = randomUUID();
    await client`
      update creative_jobs
      set lease_token=${reclaimedToken},lease_until=clock_timestamp()+interval '1 hour',
          claim_fence=claim_fence+1,version=version+1,updated_at=clock_timestamp()
      where workspace_id=${legacyHoldWorkspaceId} and id=${legacyHoldJobId}
    `;
    const [reclaimed] = await client<
      { lease_token: string; claim_fence: number }[]
    >`
      select lease_token::text,claim_fence::int from creative_jobs
      where workspace_id=${legacyHoldWorkspaceId} and id=${legacyHoldJobId}
    `;
    expect(reclaimed).toEqual({ lease_token: reclaimedToken, claim_fence: 1 });

    const staleReceiptId = randomUUID();
    const staleReceiptPayload = JSON.stringify({
      workspaceId: legacyHoldWorkspaceId,
      jobId: legacyHoldJobId,
      actorId: legacyHoldOwner.userId,
      inputHash: "a".repeat(64),
      operation: "video",
    });
    await expect(
      client`
        insert into creative_generation_receipts(
          id,workspace_id,job_id,receipt_type,claim_fence,claim_token,
          payload,receipt_hash
        ) values(
          ${staleReceiptId},${legacyHoldWorkspaceId},${legacyHoldJobId},
          'never_dispatched',1,${legacyHoldLeaseToken},${staleReceiptPayload}::jsonb,${"e".repeat(64)}
        )
      `,
    ).rejects.toThrow(/stale claim/i);
    expect(
      await client`select id from creative_generation_receipts where id=${staleReceiptId}`,
    ).toHaveLength(0);
    expect(
      await generatedOutputHoldState(legacyHoldWorkspaceId, legacyHoldJobId),
    ).toEqual(postUpgradeGeneratedOutputState);
  });

  it("serializes real concurrent video holds against shared storage.bytes", async () => {
    const workspaceId = upgradedWorkspaceId;
    const jobs: string[] = [];
    for (let index = 0; index < 19; index += 1) {
      const jobId = await job(workspaceId);
      jobs.push(jobId);
      await db.transaction((tx) =>
        holdInTx(tx as unknown as AppTx, workspaceId, jobId),
      );
    }

    const firstJob = await job(workspaceId);
    const secondJob = await job(workspaceId);
    jobs.push(firstJob, secondJob);
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => (releaseFirst = resolve));
    let firstPid = 0;
    const first = db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      firstPid = Number(
        (
          (await tx.execute(
            sql`select pg_backend_pid() as pid`,
          )) as unknown as { pid: number }[]
        )[0]?.pid,
      );
      const reservation = await holdInTx(appTx, workspaceId, firstJob);
      await firstGate;
      return reservation;
    });
    let secondPid = 0;
    let secondSettled = false;
    let observedBlocker = false;
    try {
      const deadline = Date.now() + 10_000;
      while (!firstPid && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(firstPid).toBeGreaterThan(0);

      const second = db
        .transaction(async (tx) => {
          secondPid = Number(
            (
              (await tx.execute(
                sql`select pg_backend_pid() as pid`,
              )) as unknown as { pid: number }[]
            )[0]?.pid,
          );
          return holdInTx(tx as unknown as AppTx, workspaceId, secondJob);
        })
        .then(
          (value) => {
            secondSettled = true;
            return { status: "fulfilled" as const, value };
          },
          (reason) => {
            secondSettled = true;
            return { status: "rejected" as const, reason };
          },
        );
      const blockedDeadline = Date.now() + 10_000;
      while (Date.now() < blockedDeadline && !observedBlocker) {
        if (secondPid) {
          const activity = await observer<{ blocked: boolean }[]>`
            select ${firstPid} = any(pg_blocking_pids(pid)) as blocked
            from pg_stat_activity where pid=${secondPid} and wait_event_type='Lock'
          `;
          observedBlocker = activity[0]?.blocked === true;
        }
        if (!observedBlocker)
          await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(observedBlocker).toBe(true);
      expect(secondSettled).toBe(false);
      releaseFirst();
      const [firstResult, secondResult] = await Promise.all([first, second]);
      expect(firstResult.requestedBytes).toBe("52428800");
      expect(secondResult.status).toBe("rejected");
      if (secondResult.status === "rejected")
        expect(secondResult.reason).toMatchObject({
          code: "ENTITLEMENT_DENIED",
          message: "Workspace storage capacity would be exceeded",
        });
    } finally {
      releaseFirst();
    }

    const [usage] = await client<{ used: string; held: string }[]>`
      select used::text,held::text from billing_pilot_usage
      where workspace_id=${workspaceId} and meter='storage.bytes'
    `;
    expect(usage).toEqual({ used: "0", held: "1049624576" });
    const allocations = await client<{ count: number }[]>`
      select count(*)::int as count from billing_pilot_generated_output_allocations where workspace_id=${workspaceId}
    `;
    const audits = await client<{ count: number }[]>`
      select count(*)::int as count from identity_audit_events where workspace_id=${workspaceId} and action='billing.pilot.generated_output_transition'
    `;
    expect(allocations[0]?.count).toBe(20);
    expect(audits[0]?.count).toBe(20);
    const rejectedArtifacts = await client<
      { allocations: number; reservations: number }[]
    >`
      select
        (select count(*)::int from billing_pilot_generated_output_allocations where job_id=${secondJob}) as allocations,
        (select count(*)::int from billing_pilot_reservations where workspace_id=${workspaceId} and job_or_resource_id=${secondJob}) as reservations
    `;
    expect(rejectedArtifacts[0]).toEqual({ allocations: 0, reservations: 0 });
    const rejected = await client<
      {
        state: string;
        reservation_id: string | null;
        reservation_key: string | null;
        reservation_bytes: string | null;
      }[]
    >`
      select output_quota_state as state,output_quota_reservation_id as reservation_id,output_quota_key as reservation_key,output_quota_bytes::text as reservation_bytes
      from creative_jobs where id=${secondJob}
    `;
    expect(rejected[0]).toEqual({
      state: "none",
      reservation_id: null,
      reservation_key: null,
      reservation_bytes: null,
    });
    const finalUploadState = await uploadState(priorUploadLocator);
    expect(finalUploadState.media).toEqual(postUpgradeUploadState.media);
    expect(finalUploadState.allocation).toEqual(
      postUpgradeUploadState.allocation,
    );
    expect(jobs).toHaveLength(21);
  }, 30000);

  it("rolls back job creation and its hold when the surrounding AppTx fails", async () => {
    const workspaceId = await workspace();
    const jobId = randomUUID();
    const quoteId = randomUUID();
    await expect(
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const snapshot = JSON.stringify({ prompt: "rollback" });
        await tx.execute(
          sql`insert into creative_quotes(id,workspace_id,actor_id,operation,input_snapshot,input_hash,billing_quote_id,price,capability_version,expires_at) values(${quoteId},${workspaceId},${owner.userId},'video',${snapshot}::jsonb,${"c".repeat(64)},${`billing-${quoteId}`},'{}'::jsonb,'fixture',now()+interval '1 day')`,
        );
        await tx.execute(
          sql`insert into creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,execution_state,settlement_state,provider_client_ref,reservation_id) values(${jobId},${workspaceId},${owner.userId},${quoteId},'video',${snapshot}::jsonb,${"c".repeat(64)},${`fixture:${jobId}`},${"d".repeat(64)},'queued','reserved',${`creative:${jobId}`},${`credit-${jobId}`})`,
        );
        await holdInTx(appTx, workspaceId, jobId);
        throw new Error("rollback-job-and-hold");
      }),
    ).rejects.toThrow("rollback-job-and-hold");
    expect(
      await client`select id from creative_jobs where id=${jobId}`,
    ).toHaveLength(0);
    expect(
      await client`select id from creative_quotes where id=${quoteId}`,
    ).toHaveLength(0);
    expect(
      await client`select id from billing_pilot_generated_output_allocations where job_id=${jobId}`,
    ).toHaveLength(0);
  });

  it("leaves terminal settlement absent until Creative writes verified effects", async () => {
    expect(quota).not.toHaveProperty("captureVerifiedInTransaction");
    expect(quota).not.toHaveProperty("releaseVerifiedInTransaction");
  });
});
