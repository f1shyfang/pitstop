import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashCreativeInput } from "../application/creative-service";

const dbHarness = vi.hoisted(() => ({ database: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: () => dbHarness.database }));

import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import * as dbSchema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";
import { creativeRecoveryAllocation } from "@/test/creative-recovery-allocation";
import type { PrivateObjectStoragePort } from "../application/media-service";
import {
  createDistributionMediaPort,
  DistributionMediaUnavailableError,
  DistributionReadDeniedError,
} from "./distribution-media";

const allocation = creativeRecoveryAllocation();
const connectionString =
  allocation?.url ??
  process.env.CREATIVE_PROVENANCE_TEST_DATABASE_URL_UNPOOLED ??
  process.env.TEST_DATABASE_URL_UNPOOLED;
const expectedDatabaseOid = process.env.CREATIVE_PROVENANCE_TEST_DATABASE_OID;
const expectedServerVersionNum =
  process.env.CREATIVE_PROVENANCE_TEST_SERVER_VERSION_NUM;
const expectedServerAddress =
  process.env.CREATIVE_PROVENANCE_TEST_SERVER_ADDRESS;
const expectedServerPort = process.env.CREATIVE_PROVENANCE_TEST_SERVER_PORT;
const enabled = Boolean(
  allocation ||
    (connectionString &&
      expectedDatabaseOid &&
      expectedServerVersionNum &&
      expectedServerAddress &&
      expectedServerPort),
);
const schema = `creative_provenance_${randomUUID().replaceAll("-", "")}`;
const migrationRoot = fileURLToPath(
  new URL("../../../../drizzle/", import.meta.url),
);
let client: ReturnType<typeof postgres> | undefined;
let observer: ReturnType<typeof postgres> | undefined;
let independent: ReturnType<typeof postgres> | undefined;
let database: ReturnType<typeof drizzle<typeof dbSchema>> | undefined;
let schemaCreated = false;

type Fixture = {
  workspaceId: string;
  actorId: string;
  creativeId: string;
  variantId: string;
  mediaId: string;
  quoteId: string;
  jobId: string;
  annotationRevisionId: string;
  annotationHeadRevisionId: string;
  placementId: string;
  accountId: string;
  publishingJobId: string;
  objectKey: string;
  objectVersion: string;
  checksum: string;
  approvalDigest: string;
  inputSnapshot: Record<string, unknown>;
};

type FixtureOptions = {
  jobExtra?: string;
  quoteExtra?: string;
  staleJobHash?: boolean;
  staleQuoteHash?: boolean;
};

function requireClient(): ReturnType<typeof postgres> {
  if (!client)
    throw new Error("Guarded Creative provenance target is not connected.");
  return client;
}

function requireDatabase(): ReturnType<typeof drizzle<typeof dbSchema>> {
  if (!database)
    throw new Error("Guarded Creative provenance target is not connected.");
  return database;
}

async function seedFixture(options: FixtureOptions = {}): Promise<Fixture> {
  const connection = requireClient();
  const workspaceId = randomUUID();
  const actorId = randomUUID();
  const creativeId = randomUUID();
  const variantId = randomUUID();
  const mediaId = randomUUID();
  const quoteId = randomUUID();
  const jobId = randomUUID();
  const annotationRevisionId = randomUUID();
  const annotationHeadRevisionId = randomUUID();
  const placementId = randomUUID();
  const accountId = randomUUID();
  const publishingJobId = randomUUID();
  const objectKey = `private/${workspaceId}/${mediaId}`;
  const objectVersion = `version-${randomUUID()}`;
  const checksum = "a".repeat(64);
  const variantInputHash = "d".repeat(64);
  const inputSnapshot: Record<string, unknown> = {
    variantId,
    variantVersion: 1,
    variantInputHash,
    creativeId,
    annotationRevisionId,
  };
  const jobSnapshot: Record<string, unknown> = {
    creativeId,
    annotationRevisionId,
    variantInputHash,
    variantVersion: 1,
    variantId,
    ...(options.jobExtra ? { generationOption: options.jobExtra } : {}),
  };
  const quoteSnapshot: Record<string, unknown> = {
    variantId,
    variantVersion: 1,
    variantInputHash,
    creativeId,
    annotationRevisionId,
    ...(options.quoteExtra ? { generationOption: options.quoteExtra } : {}),
  };
  const approvalDigest = hashCreativeInput(inputSnapshot);
  const jobInputHash = options.staleJobHash
    ? approvalDigest
    : hashCreativeInput(jobSnapshot);
  const quoteInputHash = options.staleQuoteHash
    ? approvalDigest
    : hashCreativeInput(quoteSnapshot);
  const manifest = {
    objects: [
      {
        assetId: mediaId,
        objectKey,
        objectVersion,
        mime: "video/mp4",
        byteSize: 1024,
        checksumSha256: checksum,
      },
    ],
  };
  const placementSnapshot = {
    placementId,
    revision: 1,
    creativeVersionId: variantId,
    mediaId,
    checksum,
  };
  const placementDigest = hashCreativeInput(placementSnapshot);

  await connection.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
    await tx.unsafe(`INSERT INTO users (id) VALUES ($1)`, [actorId]);
    await tx.unsafe(`INSERT INTO identity_workspaces (id) VALUES ($1)`, [
      workspaceId,
    ]);
    await tx.unsafe(
      `INSERT INTO creative_creatives
         (workspace_id,id,created_by,updated_by,title,format_key,mode_key)
       VALUES ($1,$2,$3,$3,'Provenance fixture','video','video')`,
      [workspaceId, creativeId, actorId],
    );
    await tx.unsafe(
      `INSERT INTO creative_variants
         (workspace_id,id,creative_id,created_by,draft_input_hash)
       VALUES ($1,$2,$3,$4,$5)`,
      [workspaceId, variantId, creativeId, actorId, variantInputHash],
    );
    await tx.unsafe(
      `INSERT INTO creative_annotation_revisions
         (workspace_id,id,variant_id,revision,caption,edited_by)
       VALUES ($1,$2,$3,2,'Approved caption',$4),($1,$5,$3,3,'Newer caption',$4)`,
      [
        workspaceId,
        annotationRevisionId,
        variantId,
        actorId,
        annotationHeadRevisionId,
      ],
    );
    await tx.unsafe(
      `INSERT INTO creative_annotation_heads (workspace_id,variant_id,revision_id)
       VALUES ($1,$2,$3)`,
      [workspaceId, variantId, annotationHeadRevisionId],
    );
    await tx.unsafe(
      `INSERT INTO creative_quotes
         (workspace_id,id,actor_id,operation,input_snapshot,input_hash,billing_quote_id,expires_at,approved_at)
       VALUES ($1,$2,$3,'video',$4::jsonb,$5,$6,now()+interval '1 day',now())`,
      [
        workspaceId,
        quoteId,
        actorId,
        JSON.stringify(quoteSnapshot),
        quoteInputHash,
        `billing:${quoteId}`,
      ],
    );
    await tx.unsafe(
      `INSERT INTO creative_jobs
         (workspace_id,id,actor_id,quote_id,operation,input_snapshot,input_hash,
          idempotency_key,request_hash,provider_client_ref,execution_state,
          settlement_state,result_manifest)
       VALUES ($1,$2,$3,$4,'video',$5::jsonb,$6,$7,$8,$9,
               'output_verified','captured',$10::jsonb)`,
      [
        workspaceId,
        jobId,
        actorId,
        quoteId,
        JSON.stringify(jobSnapshot),
        jobInputHash,
        `generation:${jobId}`,
        "e".repeat(64),
        `creative:${jobId}`,
        JSON.stringify(manifest),
      ],
    );
    await tx.unsafe(
      `UPDATE creative_quotes SET consumed_by_job_id=$3
        WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, quoteId, jobId],
    );
    await tx.unsafe(
      `INSERT INTO creative_media
         (workspace_id,id,created_by,object_key,storage_version,source_job_id,
          reservation_id,context,declared_bytes,byte_size,mime,checksum_sha256,
          width,height,duration_ms,multipart_state,status,upload_state,quota_state,expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'generated_output',1024,1024,'video/mp4',$8,
               720,1280,4000,'complete','ready','complete','committed',now()+interval '1 day')`,
      [
        workspaceId,
        mediaId,
        actorId,
        objectKey,
        objectVersion,
        jobId,
        `quota:${jobId}`,
        checksum,
      ],
    );
    await tx.unsafe(
      `INSERT INTO publishing_accounts
         (workspace_id,id,provider,provider_subject,display_name)
       VALUES ($1,$2,'youtube',$3,'Provenance account')`,
      [workspaceId, accountId, `subject:${accountId}`],
    );
    await tx.unsafe(
      `INSERT INTO publishing_placements
         (workspace_id,id,request_key,request_digest,state,current_revision,approved_digest,created_by)
       VALUES ($1,$2,$3,$4,'scheduled',1,$5,$6)`,
      [
        workspaceId,
        placementId,
        randomUUID(),
        "f".repeat(64),
        placementDigest,
        actorId,
      ],
    );
    await tx.unsafe(
      `INSERT INTO publishing_placement_snapshots
         (workspace_id,placement_id,revision,creative_version_id,media_id,media_sha256,
          media_bytes,media_content_type,account_id,mode,caption,audience,disclosures,
          disclosure_policy_revision,source_revision,provider_options,scheduled_at,time_zone,
          chosen_offset,snapshot_digest)
       VALUES ($1,$2,1,$3,$4,$5,1024,'video/mp4',$6,'youtube_shorts','Fixture caption',
               'public','["Synthetic media"]'::jsonb,1,2,'{}'::jsonb,
               now()+interval '1 day','UTC','+00:00',$7)`,
      [
        workspaceId,
        placementId,
        variantId,
        mediaId,
        checksum,
        accountId,
        placementDigest,
      ],
    );
    await tx.unsafe(
      `INSERT INTO publishing_reviews (workspace_id,placement_id,revision,reviewer_id,approved_digest)
       VALUES ($1,$2,1,$3,$4)`,
      [workspaceId, placementId, actorId, placementDigest],
    );
    await tx.unsafe(
      `INSERT INTO publishing_jobs
         (workspace_id,id,placement_id,initiator_user_id,status,not_before,lease_until,fence,effect_started_at)
       VALUES ($1,$2,$3,$4,'leased',now(),now()+interval '1 minute',4,now())`,
      [workspaceId, publishingJobId, placementId, actorId],
    );
  });

  return {
    workspaceId,
    actorId,
    creativeId,
    variantId,
    mediaId,
    quoteId,
    jobId,
    annotationRevisionId,
    annotationHeadRevisionId,
    placementId,
    accountId,
    publishingJobId,
    objectKey,
    objectVersion,
    checksum,
    approvalDigest,
    inputSnapshot,
  };
}

function userContext(fixture: Fixture): PublishingOwnerContext {
  const actor = {
    userId: fixture.actorId,
    clerkUserId: `user-${fixture.actorId}`,
    sessionId: `session-${fixture.actorId}`,
  } as Actor;
  return {
    kind: "user",
    actor,
    workspace: {
      workspaceId: fixture.workspaceId,
      actor,
      role: "owner",
    },
  } as PublishingOwnerContext;
}

function portWithEvidence(
  storage: Pick<PrivateObjectStoragePort, "readRangeImmutable"> = {
    readRangeImmutable: async () => {
      throw new Error("Range storage is not used by this test.");
    },
  },
) {
  return createDistributionMediaPort({
    storage,
    async resolveEvidence(tx, data) {
      const rows = Array.from(
        (await tx.execute(sql`
          SELECT revision FROM creative_annotation_revisions
           WHERE workspace_id = ${data.workspaceId}
             AND variant_id = ${data.creativeVersionId}
             AND id = ${data.annotationRevisionId}
        `)) as unknown as Iterable<{ revision: number | string }>,
      );
      const annotation = rows[0];
      return annotation
        ? {
            sourceRevision: Number(annotation.revision),
            mandatoryDisclosures: ["Synthetic media"],
            disclosurePolicyRevision: 1,
          }
        : null;
    },
  });
}

async function inTransaction<T>(run: (tx: AppTx) => Promise<T>): Promise<T> {
  return requireDatabase().transaction(async (tx) => {
    await tx.execute(sql.raw(`SET LOCAL search_path TO ${schema}`));
    return run(tx);
  });
}

function openClient(url: string) {
  return postgres(url, {
    max: 1,
    connect_timeout: 5,
    idle_timeout: 2,
    onnotice: () => {},
    connection: { statement_timeout: 15_000, lock_timeout: 5_000 },
  });
}

async function assertIdentityBeforeDdl(): Promise<void> {
  if (allocation) {
    client = openClient(allocation.url);
    await allocation.verify(client);
    return;
  }
  if (
    !connectionString ||
    !expectedDatabaseOid ||
    !expectedServerVersionNum ||
    !expectedServerAddress ||
    !expectedServerPort
  )
    throw new Error(
      "Creative provenance test target identity is not configured.",
    );
  const parsed = new URL(connectionString);
  const databaseName = decodeURIComponent(parsed.pathname.slice(1));
  const expectedOid = Number(expectedDatabaseOid);
  const expectedVersion = Number(expectedServerVersionNum);
  const expectedPort = Number(expectedServerPort);
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.port !== "55432" ||
    decodeURIComponent(parsed.username) !== "slowlane_test" ||
    databaseName !== "slowlane_test_creative_provenance_20261026" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !Number.isSafeInteger(expectedOid) ||
    expectedOid < 1 ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 1 ||
    expectedServerAddress !== "172.17.0.2/32" ||
    expectedPort !== 5432
  )
    throw new Error(
      "Creative provenance test URL or root identity guard failed.",
    );

  client = openClient(connectionString);
  const [identity] = await client.unsafe<
    {
      database_name: string;
      database_oid: string;
      current_user: string;
      owner_name: string;
      server_version_num: number;
      server_addr: string | null;
      server_port: number | null;
    }[]
  >(`
    SELECT current_database() AS database_name,
           d.oid::text AS database_oid,
           current_user,
           pg_get_userbyid(d.datdba) AS owner_name,
           current_setting('server_version_num')::integer AS server_version_num,
           inet_server_addr()::cidr::text AS server_addr,
           inet_server_port() AS server_port
      FROM pg_database d WHERE d.datname=current_database()
  `);
  if (
    identity?.database_name !== "slowlane_test_creative_provenance_20261026" ||
    Number(identity.database_oid) !== expectedOid ||
    identity.current_user !== "slowlane_test" ||
    identity.owner_name !== "slowlane_test" ||
    identity.server_version_num !== expectedVersion ||
    identity.server_addr !== expectedServerAddress ||
    identity.server_port !== expectedPort
  )
    throw new Error(
      "Connected PostgreSQL target does not match the root-approved identity.",
    );
}

describe.skipIf(!enabled)(
  "Creative distribution provenance PostgreSQL integration",
  () => {
    beforeAll(async () => {
      await assertIdentityBeforeDdl();
      const connection = requireClient();
      await connection.unsafe(
        `CREATE SCHEMA ${schema} AUTHORIZATION CURRENT_USER`,
      );
      schemaCreated = true;
      await connection.unsafe(`SET search_path TO ${schema}`);
      await connection.unsafe(`
      CREATE TABLE users (id uuid PRIMARY KEY);
      CREATE TABLE identity_workspaces (id uuid PRIMARY KEY);
    `);
      for (const migration of ["0006_creative.sql", "0007_publishing.sql"]) {
        const contents = await readFile(
          `${migrationRoot}/${migration}`,
          "utf8",
        );
        await connection.unsafe(contents);
      }
      // This historical suite proves original-caption provenance only. Current
      // adapter queries still need the canonical nullable DCR query shapes;
      // no revision rows, birth guards or publication admission are simulated.
      const dcr = await readFile(
        `${migrationRoot}/0049_generated_distribution_content_revision.sql`,
        "utf8",
      );
      const boundary = "--> statement-breakpoint";
      const table = dcr.slice(0, dcr.indexOf(boundary));
      if (
        !table.startsWith(
          'CREATE TABLE "creative_distribution_content_revisions" (',
        ) ||
        (table.match(/CREATE TABLE/g) ?? []).length !== 1 ||
        /CREATE FUNCTION|CREATE TRIGGER|FOREIGN KEY/i.test(table)
      )
        throw new Error("creative_provenance_dcr_query_shape_changed");
      await connection.unsafe(table);
      for (const name of [
        "creative_distribution_retentions",
        "publishing_placement_snapshots",
      ]) {
        for (const [column, type] of [
          ["distribution_revision_id", "uuid"],
          ["distribution_content_digest", "text"],
        ]) {
          const statement = `ALTER TABLE "${name}" ADD COLUMN "${column}" ${type};`;
          if (dcr.split(statement).length !== 2)
            throw new Error("creative_provenance_dcr_column_changed");
          await connection.unsafe(statement);
        }
      }
      database = drizzle(connection, { schema: dbSchema });
      dbHarness.database = database;
    }, 30_000);

    afterAll(async () => {
      dbHarness.database = null;
      if (client && schemaCreated) {
        await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        schemaCreated = false;
      }
      if (independent) await independent.end({ timeout: 5 });
      if (observer) await observer.end({ timeout: 5 });
      if (client) await client.end({ timeout: 5 });
    });

    it("accepts coherent job/quote hashes and rejects FK-valid divergent persisted snapshots", async () => {
      const coherent = await seedFixture();
      const mediaPort = portWithEvidence();
      const loaded = await inTransaction((tx) =>
        mediaPort.loadReadyVersion(tx, userContext(coherent), {
          creativeVersionId: coherent.variantId,
          assetId: coherent.mediaId,
          assetVersion: "1",
          requiredUsage: "publishing_video",
        }),
      );
      expect(loaded).toMatchObject({
        executionApprovalId: coherent.quoteId,
        sourceRevision: 2,
        provenance: {
          sourceId: coherent.jobId,
          approvalDigest: coherent.approvalDigest,
        },
      });
      expect(coherent.annotationRevisionId).not.toBe(
        coherent.annotationHeadRevisionId,
      );

      for (const options of [
        { jobExtra: "different-valid-snapshot" },
        { jobExtra: "stale-job-snapshot", staleJobHash: true },
        { quoteExtra: "stale-quote-snapshot", staleQuoteHash: true },
      ]) {
        const incoherent = await seedFixture(options);
        await expect(
          inTransaction((tx) =>
            mediaPort.loadReadyVersion(tx, userContext(incoherent), {
              creativeVersionId: incoherent.variantId,
              assetId: incoherent.mediaId,
              assetVersion: "1",
              requiredUsage: "publishing_video",
            }),
          ),
        ).rejects.toBeInstanceOf(DistributionMediaUnavailableError);
      }
    }, 30_000);

    it("leaves no retention row when persisted job and approval proof disagree", async () => {
      const fixture = await seedFixture({
        jobExtra: "different-valid-snapshot",
      });
      const mediaPort = portWithEvidence();
      await expect(
        inTransaction((tx) =>
          mediaPort.retain(tx, userContext(fixture), {
            placementId: fixture.placementId,
            revision: 1,
            assetId: fixture.mediaId,
            assetVersion: "1",
          }),
        ),
      ).rejects.toBeInstanceOf(DistributionMediaUnavailableError);
      const [retention] = await requireClient().unsafe<{ count: string }[]>(
        `SELECT count(*)::text AS count FROM creative_distribution_retentions
        WHERE workspace_id=$1 AND media_id=$2`,
        [fixture.workspaceId, fixture.mediaId],
      );
      expect(retention?.count).toBe("0");
    }, 30_000);

    it("revalidates changed proof before any private range read", async () => {
      const fixture = await seedFixture();
      const rangeRead = vi.fn(async () => ({
        bytes: new Uint8Array(512),
        start: 0,
        endInclusive: 511,
        totalBytes: 1024,
        objectVersion: fixture.objectVersion,
        checksumSha256: fixture.checksum,
      }));
      const mediaPort = portWithEvidence({ readRangeImmutable: rangeRead });
      await inTransaction((tx) =>
        mediaPort.retain(tx, userContext(fixture), {
          placementId: fixture.placementId,
          revision: 1,
          assetId: fixture.mediaId,
          assetVersion: "1",
        }),
      );
      const previousToken = process.env.INTERNAL_JOB_TOKEN;
      const previousScopes = process.env.INTERNAL_JOB_SCOPES;
      process.env.INTERNAL_JOB_TOKEN =
        "creative-provenance-test-token-with-more-than-32-characters";
      process.env.INTERNAL_JOB_SCOPES = "publishing.jobs.run";
      try {
        const capability = serviceCapabilityForCli("publishing.jobs.run");
        const context = {
          kind: "service",
          capability,
          workspace: {
            workspaceId: fixture.workspaceId,
            initiatorUserId: fixture.actorId,
            role: "owner",
            service: capability,
          },
          persistedJob: { jobId: fixture.publishingJobId, fence: 4 },
        } as PublishingOwnerContext;
        const initialRange = await mediaPort.openMediaRange(context, {
          assetId: fixture.mediaId,
          assetVersion: "1",
          start: 0,
          endExclusive: 512,
        });
        expect(initialRange.bytes).toHaveLength(512);
        expect(rangeRead).toHaveBeenCalledTimes(1);

        await requireClient().unsafe(
          `UPDATE creative_jobs SET input_snapshot=input_snapshot || '{"changed":true}'::jsonb
          WHERE workspace_id=$1 AND id=$2`,
          [fixture.workspaceId, fixture.jobId],
        );
        await expect(
          mediaPort.openMediaRange(context, {
            assetId: fixture.mediaId,
            assetVersion: "1",
            start: 0,
            endExclusive: 512,
          }),
        ).rejects.toBeInstanceOf(DistributionReadDeniedError);
        expect(rangeRead).toHaveBeenCalledTimes(1);
      } finally {
        if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = previousToken;
        if (previousScopes === undefined)
          delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      }
    }, 30_000);

    it("holds generation proof row locks through the supplied AppTx", async () => {
      const fixture = await seedFixture();
      const mediaPort = portWithEvidence();
      let markHeld!: () => void;
      let markUpdateStarted!: () => void;
      let release!: () => void;
      let backendPid = 0;
      let updateCompleted = false;
      const lockHeld = new Promise<void>((resolve) => {
        markHeld = resolve;
      });
      const updateStarted = new Promise<void>((resolve) => {
        markUpdateStarted = resolve;
      });
      const releaseLock = new Promise<void>((resolve) => {
        release = resolve;
      });
      const main = requireDatabase();
      independent = postgres(connectionString as string, {
        max: 1,
        connect_timeout: 5,
        idle_timeout: 2,
        onnotice: () => {},
        connection: { statement_timeout: 15_000, lock_timeout: 5_000 },
      });
      observer = postgres(connectionString as string, {
        max: 1,
        connect_timeout: 5,
        idle_timeout: 2,
        onnotice: () => {},
        connection: { statement_timeout: 5_000, lock_timeout: 5_000 },
      });
      await independent.unsafe(`SET search_path TO ${schema}`);

      const holdingTransaction = main.transaction(async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL search_path TO ${schema}`));
        await mediaPort.loadReadyVersion(tx, userContext(fixture), {
          creativeVersionId: fixture.variantId,
          assetId: fixture.mediaId,
          assetVersion: "1",
          requiredUsage: "publishing_video",
        });
        markHeld();
        await releaseLock;
      });
      await lockHeld;

      const updateTransaction = independent.begin(async (tx) => {
        await tx.unsafe("SET LOCAL lock_timeout='5s'");
        const [row] = await tx.unsafe<{ pid: number }[]>(
          "SELECT pg_backend_pid()::integer AS pid",
        );
        backendPid = Number(row?.pid);
        markUpdateStarted();
        await tx.unsafe(
          `UPDATE creative_jobs SET input_hash=$3 WHERE workspace_id=$1 AND id=$2`,
          [fixture.workspaceId, fixture.jobId, "e".repeat(64)],
        );
        await tx.unsafe(
          `UPDATE creative_quotes SET input_hash=$3 WHERE workspace_id=$1 AND id=$2`,
          [fixture.workspaceId, fixture.quoteId, "e".repeat(64)],
        );
        updateCompleted = true;
      });

      try {
        await updateStarted;
        const deadline = Date.now() + 2_000;
        let waitingOnLock = false;
        while (Date.now() < deadline && !waitingOnLock) {
          const [activity] = await observer.unsafe<
            { wait_event_type: string | null }[]
          >(`SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1`, [
            backendPid,
          ]);
          waitingOnLock = activity?.wait_event_type === "Lock";
          if (!waitingOnLock)
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(waitingOnLock).toBe(true);
        expect(updateCompleted).toBe(false);
      } finally {
        release();
        await holdingTransaction;
        await updateTransaction;
      }
      expect(updateCompleted).toBe(true);
    }, 30_000);
  },
);
