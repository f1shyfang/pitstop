import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { type AppTx, closeDb, getDb } from "@/lib/db";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import type { PilotCompetitorRecoverySource } from "@/modules/billing/application/pilot-ports";
import {
  beginPilotEnrollmentInTransaction,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/application/pilot-service";
import { PilotOpeningScanError } from "@/modules/billing/infrastructure/pilot-repository";
import { createPilotRuntime } from "@/modules/billing/infrastructure/pilot-runtime";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import { creativeMedia } from "@/modules/creative/infrastructure/schema";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION } from "@/modules/identity/application/pilot-recovery";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import { createPilotCompetitorRecoverySource } from "@/modules/intelligence/infrastructure/pilot-competitor-recovery-source";
import recoverySource from "@/modules/intelligence/infrastructure/pilot-competitor-recovery-source.json";
import {
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
} from "./pilot-repository";
import { billingPilotOpeningHeaders, billingPilotUsage } from "./pilot-schema";

const actorState = vi.hoisted(() => ({
  userId: "",
  clerkUserId: "pilot-competitor-recovery-native",
  sessionId: "pilot-competitor-recovery-native-session",
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor: async () => actorState }));

const databaseUrl = process.env.PILOT_COMPETITOR_RECOVERY_TEST_DATABASE_URL;
const nativeSuite = databaseUrl ? describe : describe.skip;

nativeSuite("native existing-grant competitor recovery baseline", () => {
  const schema = `pilot_recovery_${randomUUID().replaceAll("-", "")}`;
  const ownerId = randomUUID();
  const workspaceId = randomUUID();
  const enrollmentOperationId = randomUUID();
  const activeLegacyCompetitorId = randomUUID();
  const archivedLegacyCompetitorId = randomUUID();
  let bootstrap: ReturnType<typeof postgres>;
  let admin: ReturnType<typeof postgres>;
  let schemaCreated = false;
  let migrationsTempDir: string | undefined;
  let competitorPost: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/route").POST;
  let competitorPatch: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]/route").PATCH;
  let competitorDelete: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]/route").DELETE;
  let recoveryPost: typeof import("@/app/api/billing/workspaces/[workspaceId]/pilot/competitor-recovery/route").POST;

  beforeAll(async () => {
    if (!databaseUrl)
      throw new Error("PILOT_COMPETITOR_RECOVERY_TEST_DATABASE_URL_required");
    const target = new URL(databaseUrl);
    if (
      target.hostname !== "127.0.0.1" ||
      target.port !== "55484" ||
      target.pathname !== "/test_identitycanonical_20261105"
    )
      throw new Error("refusing_unapproved_pilot_recovery_fixture");
    bootstrap = postgres(databaseUrl, {
      max: 5,
      prepare: false,
      onnotice: () => {},
    });
    const identity = await bootstrap<
      { db: string; role: string; address: string; port: number; oid: number }[]
    >`SELECT current_database() AS db,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::int FROM pg_database WHERE datname=current_database()) AS oid`;
    expect(identity).toEqual([
      {
        db: "test_identitycanonical_20261105",
        role: "backend_test",
        address: "127.0.0.1",
        port: 55484,
        oid: 126576,
      },
    ]);
    const extensions = await bootstrap<
      { vector: boolean; pgcrypto: boolean }[]
    >`SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='vector') AS vector,EXISTS(SELECT 1 FROM pg_extension WHERE extname='pgcrypto') AS pgcrypto`;
    expect(extensions[0]).toEqual({ vector: true, pgcrypto: true });

    await bootstrap.unsafe(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    const scoped = new URL(databaseUrl);
    scoped.searchParams.set("options", `-c search_path=${schema},public`);
    admin = postgres(scoped.toString(), {
      max: 5,
      prepare: false,
      connection: { search_path: `"${schema}",public` },
      onnotice: () => {},
    });
    vi.stubEnv("DATABASE_URL", scoped.toString());
    vi.stubEnv("APP_ORIGIN", "https://local.test");
    vi.stubEnv(
      "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
      "native-recovery-idempotency-hmac-key-32-bytes",
    );

    const migrationsDirectory = fileURLToPath(
      new URL("../../../../drizzle/", import.meta.url),
    );
    migrationsTempDir = await mkdtemp(
      join(tmpdir(), "pilot-recovery-migrations-"),
    );
    await mkdir(join(migrationsTempDir, "meta"), { recursive: true });
    const journalText = await readFile(
      `${migrationsDirectory}meta/_journal.json`,
      "utf8",
    );
    const journal = JSON.parse(journalText) as { entries: { tag: string }[] };
    for (const { tag } of journal.entries) {
      const migration = (
        await readFile(`${migrationsDirectory}${tag}.sql`, "utf8")
      )
        .replace(
          /^CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);\s*/gimu,
          "",
        )
        .replaceAll("public.", `"${schema}".`)
        .replaceAll('"public".', `"${schema}".`);
      await writeFile(join(migrationsTempDir, `${tag}.sql`), migration);
    }
    const baselineJournal = JSON.parse(journalText) as {
      entries: unknown[];
    };
    baselineJournal.entries = baselineJournal.entries.slice(0, -1);
    await writeFile(
      join(migrationsTempDir, "meta/_journal.json"),
      JSON.stringify(baselineJournal),
    );
    const migrationDb = drizzle(admin);
    await migrate(migrationDb, {
      migrationsFolder: migrationsTempDir,
      migrationsSchema: schema,
      migrationsTable: "__drizzle_migrations",
    });
    await migrate(migrationDb, {
      migrationsFolder: migrationsTempDir,
      migrationsSchema: schema,
      migrationsTable: "__drizzle_migrations",
    });
    const baselineHistory = await admin.unsafe(
      `SELECT count(*)::int AS count FROM "${schema}".__drizzle_migrations`,
    );
    expect(baselineHistory).toEqual([{ count: journal.entries.length - 1 }]);

    await admin`INSERT INTO users(id,clerk_user_id) VALUES(${ownerId},${`pilot-recovery-owner-${ownerId}`})`;
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Storage-only grant recovery',${ownerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${ownerId})`;
    });
    const db = getDb();
    await db.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );
    actorState.userId = ownerId;

    // Reproduce the genuine pre-collector enrollment composition: real Identity actor lock,
    // owner fence, explicit Identity intent, Billing grant, and storage-only source binding.
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const actor = actorState as Actor;
      const enrollmentLock = await beginPilotEnrollmentInTransaction(
        appTx,
        actor,
      );
      const owner = await requireWorkspaceInTransaction(
        appTx,
        actor,
        workspaceId,
        "owner",
      );
      await recordPilotOwnerEnrollmentIntentInTransaction(
        appTx,
        actor,
        workspaceId,
        enrollmentOperationId,
        {
          policyVersion: PILOT_POLICY_VERSION,
          policyHash: PILOT_POLICY_HASH,
          disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
        },
      );
      await grantPilotWorkspaceInTransaction(
        appTx,
        owner,
        { operationId: enrollmentOperationId, source: "owner_enrollment" },
        enrollmentLock,
        { "storage.bytes": createCreativePilotStorageOpeningCollector() },
      );
    });

    // These rows represent genuine pre-recovery source state that the old grant never counted.
    await admin.begin(async (tx) => {
      await tx`INSERT INTO intelligence_competitors(id,workspace_id,name,version) VALUES(${activeLegacyCompetitorId},${workspaceId},'Pre-existing active competitor',1)`;
      await tx`INSERT INTO intelligence_competitors(id,workspace_id,name,version,archived_at) VALUES(${archivedLegacyCompetitorId},${workspaceId},'Pre-existing archived competitor',2,now()-interval '1 day')`;
    });

    // Seed a real upload hold while this schema is still at canonical 0021.
    const priorHoldMediaId = randomUUID();
    await getDb().transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const owner = await requireWorkspaceInTransaction(
        appTx,
        actorState as Actor,
        workspaceId,
        "owner",
      );
      await tx.insert(creativeMedia).values({
        id: priorHoldMediaId,
        workspaceId,
        createdBy: owner.actor.userId,
        objectKey: `creative/private/${workspaceId}/uploads/${priorHoldMediaId}`,
        context: "library",
        declaredBytes: 13,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await getPilotStorageComposition().storageQuota.hold(appTx, owner, {
        workspaceId,
        mediaId: priorHoldMediaId,
      });
    });

    const priorTables = await admin<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema=${schema} AND table_type='BASE TABLE'
        AND table_name<>'__drizzle_migrations'
      ORDER BY table_name
    `;
    const snapshotRows = async () => {
      const snapshots: { table: string; count: number; digest: string }[] = [];
      for (const { table_name } of priorTables) {
        const rowExpression =
          table_name === "billing_pilot_opening_headers"
            ? "to_jsonb(t) - 'recovery_operation_id'"
            : "to_jsonb(t)";
        const [snapshot] = (await admin.unsafe(
          `SELECT count(*)::int AS count, md5(coalesce(string_agg((${rowExpression})::text, E'\\n' ORDER BY (${rowExpression})::text),'')) AS digest FROM "${schema}"."${table_name}" t`,
        )) as { count: number; digest: string }[];
        if (!snapshot)
          throw new Error(`missing_migration_snapshot:${table_name}`);
        snapshots.push({ table: table_name, ...snapshot });
      }
      return snapshots;
    };
    const priorRows = await snapshotRows();
    const priorRelationOids = await admin<{ relname: string; oid: number }[]>`
      SELECT c.relname,c.oid::int AS oid FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=${schema} AND c.relkind IN ('r','i','S','v','m','f','p')
      ORDER BY c.relname
    `;
    const priorFunctionOids = await admin<{ name: string; oid: number }[]>`
      SELECT p.proname AS name,p.oid::int AS oid FROM pg_proc p
      JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=${schema}
      ORDER BY p.proname,p.oid
    `;
    const priorColumns = await admin<
      {
        table_name: string;
        column_name: string;
        ordinal: number;
        udt_name: string;
        is_nullable: string;
        column_default: string | null;
      }[]
    >`
      SELECT table_name,column_name,ordinal_position::int AS ordinal,udt_name,is_nullable,column_default
      FROM information_schema.columns WHERE table_schema=${schema}
      ORDER BY table_name,ordinal_position
    `;
    const priorConstraints = await admin<
      { table_name: string; name: string; definition: string }[]
    >`
      SELECT rel.relname AS table_name,c.conname AS name,pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c JOIN pg_class rel ON rel.oid=c.conrelid
      JOIN pg_namespace n ON n.oid=rel.relnamespace
      WHERE n.nspname=${schema}
        AND NOT (rel.relname='identity_operations' AND c.conname='identity_operations_purpose_check')
      ORDER BY rel.relname,c.conname
    `;
    const priorTriggers = await admin<
      {
        table_name: string;
        name: string;
        function_oid: number;
        definition: string;
      }[]
    >`
      SELECT rel.relname AS table_name,t.tgname AS name,t.tgfoid::int AS function_oid,pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t JOIN pg_class rel ON rel.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=rel.relnamespace
      WHERE n.nspname=${schema} AND NOT t.tgisinternal
      ORDER BY rel.relname,t.tgname
    `;
    await writeFile(join(migrationsTempDir, "meta/_journal.json"), journalText);
    await migrate(migrationDb, {
      migrationsFolder: migrationsTempDir,
      migrationsSchema: schema,
      migrationsTable: "__drizzle_migrations",
    });
    await migrate(migrationDb, {
      migrationsFolder: migrationsTempDir,
      migrationsSchema: schema,
      migrationsTable: "__drizzle_migrations",
    });
    expect(await snapshotRows()).toEqual(priorRows);
    const relationOidsAfter = await admin<{ relname: string; oid: number }[]>`
      SELECT c.relname,c.oid::int AS oid FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=${schema} AND c.relkind IN ('r','i','S','v','m','f','p')
      ORDER BY c.relname
    `;
    const relationOidsAfterSet = new Set(
      relationOidsAfter.map(({ relname, oid }) => `${relname}:${oid}`),
    );
    for (const { relname, oid } of priorRelationOids)
      expect(relationOidsAfterSet.has(`${relname}:${oid}`)).toBe(true);
    const functionOidsAfter = await admin<{ name: string; oid: number }[]>`
      SELECT p.proname AS name,p.oid::int AS oid FROM pg_proc p
      JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=${schema}
      ORDER BY p.proname,p.oid
    `;
    const functionOidsAfterSet = new Set(
      functionOidsAfter.map(({ name, oid }) => `${name}:${oid}`),
    );
    for (const { name, oid } of priorFunctionOids)
      expect(functionOidsAfterSet.has(`${name}:${oid}`)).toBe(true);
    const columnsAfter = await admin<
      {
        table_name: string;
        column_name: string;
        ordinal: number;
        udt_name: string;
        is_nullable: string;
        column_default: string | null;
      }[]
    >`
      SELECT table_name,column_name,ordinal_position::int AS ordinal,udt_name,is_nullable,column_default
      FROM information_schema.columns WHERE table_schema=${schema}
        AND NOT (table_name='billing_pilot_opening_headers' AND column_name='recovery_operation_id')
      ORDER BY table_name,ordinal_position
    `;
    expect(columnsAfter).toEqual(priorColumns);
    const constraintsAfter = await admin<
      { table_name: string; name: string; definition: string }[]
    >`
      SELECT rel.relname AS table_name,c.conname AS name,pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c JOIN pg_class rel ON rel.oid=c.conrelid
      JOIN pg_namespace n ON n.oid=rel.relnamespace
      WHERE n.nspname=${schema}
        AND NOT (rel.relname='identity_operations' AND c.conname='identity_operations_purpose_check')
        AND c.conname<>'billing_pilot_opening_headers_recovery_operation_fk'
      ORDER BY rel.relname,c.conname
    `;
    expect(constraintsAfter).toEqual(priorConstraints);
    const triggersAfter = await admin<
      {
        table_name: string;
        name: string;
        function_oid: number;
        definition: string;
      }[]
    >`
      SELECT rel.relname AS table_name,t.tgname AS name,t.tgfoid::int AS function_oid,pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t JOIN pg_class rel ON rel.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=rel.relnamespace
      WHERE n.nspname=${schema} AND NOT t.tgisinternal
      ORDER BY rel.relname,t.tgname
    `;
    expect(triggersAfter).toEqual(priorTriggers);
    const recoveryColumn = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM information_schema.columns
      WHERE table_schema=${schema} AND table_name='billing_pilot_opening_headers'
        AND column_name='recovery_operation_id'
    `;
    expect(recoveryColumn).toEqual([{ count: 1 }]);
    const recoveryConstraint = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_constraint c
      JOIN pg_class rel ON rel.oid=c.conrelid JOIN pg_namespace n ON n.oid=rel.relnamespace
      WHERE n.nspname=${schema} AND rel.relname='billing_pilot_opening_headers'
        AND c.conname='billing_pilot_opening_headers_recovery_operation_fk'
    `;
    expect(recoveryConstraint).toEqual([{ count: 1 }]);
    const migrationHistory = await admin.unsafe(
      `SELECT count(*)::int AS count FROM "${schema}".__drizzle_migrations`,
    );
    expect(migrationHistory).toEqual([{ count: journal.entries.length }]);

    const route = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/competitors/route"
    );
    competitorPost = route.POST;
    const competitorRoute = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]/route"
    );
    competitorPatch = competitorRoute.PATCH;
    competitorDelete = competitorRoute.DELETE;
    recoveryPost = (
      await import(
        "@/app/api/billing/workspaces/[workspaceId]/pilot/competitor-recovery/route"
      )
    ).POST;
  }, 120000);

  afterAll(async () => {
    await closeDb();
    if (admin) {
      await admin.end();
    }
    if (bootstrap && schemaCreated) {
      await bootstrap.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    }
    if (bootstrap) await bootstrap.end();
    if (migrationsTempDir)
      await rm(migrationsTempDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("captures the old enrollment-replay failure without altering the grant", async () => {
    const before = await admin<
      {
        grant_id: string;
        source_operation_id: string;
        used: string | null;
        reason: string | null;
        opening_header_id: string;
        opening_meter_sequence: string;
        slot_count: number;
        header_count: number;
      }[]
    >`SELECT g.id::text AS grant_id,g.source_operation_id::text,u.used::text,u.unavailable_reason AS reason,u.opening_header_id::text,u.opening_meter_sequence::text,(SELECT count(*)::int FROM billing_pilot_actor_slots s WHERE s.workspace_id=${workspaceId}) AS slot_count,(SELECT count(*)::int FROM billing_pilot_opening_headers h WHERE h.workspace_id=${workspaceId}) AS header_count FROM billing_pilot_grants g JOIN billing_pilot_usage u ON u.grant_id=g.id AND u.meter='intelligence.competitors' WHERE g.workspace_id=${workspaceId}`;
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({
      source_operation_id: enrollmentOperationId,
      used: null,
      reason: "missing_source_binding",
      opening_meter_sequence: "1",
      slot_count: 1,
      header_count: 1,
    });

    const replay = await enrollWorkspaceOwnerInFreePilot(
      actorState as Actor,
      workspaceId,
      enrollmentOperationId,
    );
    expect(replay.meters["intelligence.competitors"].totals).toMatchObject({
      state: "unavailable",
      reason: "missing_source_binding",
    });

    const blocked = await competitorPost(
      new Request(
        `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `recovery-red-${randomUUID()}`,
          },
          body: JSON.stringify({ name: "New competitor must remain blocked" }),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(blocked.status).toBe(503);
    const after = await admin<
      {
        grant_id: string;
        source_operation_id: string;
        used: string | null;
        reason: string | null;
        opening_header_id: string;
        opening_meter_sequence: string;
        slot_count: number;
        header_count: number;
        competitor_count: number;
      }[]
    >`SELECT g.id::text AS grant_id,g.source_operation_id::text,u.used::text,u.unavailable_reason AS reason,u.opening_header_id::text,u.opening_meter_sequence::text,(SELECT count(*)::int FROM billing_pilot_actor_slots s WHERE s.workspace_id=${workspaceId}) AS slot_count,(SELECT count(*)::int FROM billing_pilot_opening_headers h WHERE h.workspace_id=${workspaceId}) AS header_count,(SELECT count(*)::int FROM intelligence_competitors c WHERE c.workspace_id=${workspaceId}) AS competitor_count FROM billing_pilot_grants g JOIN billing_pilot_usage u ON u.grant_id=g.id AND u.meter='intelligence.competitors' WHERE g.workspace_id=${workspaceId}`;
    expect(after[0]).toMatchObject({
      grant_id: before[0]!.grant_id,
      source_operation_id: enrollmentOperationId,
      used: null,
      reason: "missing_source_binding",
      opening_header_id: before[0]!.opening_header_id,
      opening_meter_sequence: "1",
      slot_count: 1,
      header_count: 1,
      competitor_count: 2,
    });
  });

  it("accepts a real current competitor inventory on the existing grant", async () => {
    const db = getDb();
    const [initialHeader] = await db
      .select()
      .from(billingPilotOpeningHeaders)
      .where(eq(billingPilotOpeningHeaders.workspaceId, workspaceId));
    if (!initialHeader) throw new Error("recovery_initial_header_missing");
    const recoveryOperationId = randomUUID();
    const runRecovery = (
      operationId: string,
      runtime = getPilotStorageComposition().pilot,
    ) =>
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const owner = await requireWorkspaceInTransaction(
          appTx,
          actorState as Actor,
          workspaceId,
          "owner",
        );
        return runtime.recoverPilotCompetitorCapacityInTransaction(
          appTx,
          owner,
          {
            operationId,
            disclosureVersion: PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION,
          },
        );
      });
    const authenticSource = createPilotCompetitorRecoverySource(
      recoverySource.sha256,
    );
    const distortedRuntime = (
      mode: "fingerprint" | "omit-first" | "omit-last" | "omit-all",
    ) => {
      const distortedSource: PilotCompetitorRecoverySource = {
        id: authenticSource.id,
        sourceHash: authenticSource.sourceHash,
        async readPageInTransaction(tx, permit, afterSourceId, limit) {
          const page = await authenticSource.readPageInTransaction(
            tx,
            permit,
            afterSourceId,
            limit,
          );
          if (mode === "fingerprint" && page.entries[0]) {
            return {
              ...page,
              entries: [
                {
                  ...page.entries[0],
                  sourceFingerprint: "f".repeat(64),
                },
                ...page.entries.slice(1),
              ],
            };
          }
          if (mode === "omit-first")
            return { ...page, entries: page.entries.slice(1) };
          if (mode === "omit-last")
            return { ...page, entries: page.entries.slice(0, -1) };
          return { ...page, entries: [] };
        },
      };
      return createPilotRuntime({}, {}, {}, undefined, distortedSource);
    };
    const wrongIntentOperationId = randomUUID();
    await admin`
      INSERT INTO identity_operations
        (actor_user_id,operation_id,purpose,payload_hash,result_workspace_id)
      VALUES(${ownerId},${wrongIntentOperationId},'pilot_competitor_recovery',${"e".repeat(64)},${workspaceId})
    `;
    await expect(runRecovery(wrongIntentOperationId)).rejects.toThrow(
      "Operation key was already used.",
    );
    const wrongIntentState = await admin<
      {
        headers: number;
        entries: number;
        purpose: string;
        payload_hash: string;
        usage_sequence: string;
      }[]
    >`SELECT
      (SELECT count(*)::int FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL) AS headers,
      (SELECT count(*)::int FROM billing_pilot_opening_entries e JOIN billing_pilot_opening_headers h ON h.id=e.header_id WHERE h.workspace_id=${workspaceId} AND h.recovery_operation_id IS NOT NULL) AS entries,
      (SELECT purpose FROM identity_operations WHERE actor_user_id=${ownerId} AND operation_id=${wrongIntentOperationId}) AS purpose,
      (SELECT payload_hash FROM identity_operations WHERE actor_user_id=${ownerId} AND operation_id=${wrongIntentOperationId}) AS payload_hash,
      (SELECT opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS usage_sequence`;
    expect(wrongIntentState).toEqual([
      {
        headers: 0,
        entries: 0,
        purpose: "pilot_competitor_recovery",
        payload_hash: "e".repeat(64),
        usage_sequence: "1",
      },
    ]);
    const scanFailureSource: PilotCompetitorRecoverySource = {
      id: "intelligence.competitors.current.v1",
      sourceHash: "a".repeat(64),
      async readPageInTransaction() {
        throw new PilotOpeningScanError("inventory_limit_exceeded");
      },
    };
    const scanFailureRuntime = createPilotRuntime(
      {},
      {},
      {},
      undefined,
      scanFailureSource,
    );
    await expect(
      runRecovery(randomUUID(), scanFailureRuntime),
    ).rejects.toMatchObject({ code: "PILOT_BASELINE_UNAVAILABLE" });
    const transportFailureSource: PilotCompetitorRecoverySource = {
      ...scanFailureSource,
      async readPageInTransaction() {
        throw new Error("synthetic competitor source transport failure");
      },
    };
    const transportFailureRuntime = createPilotRuntime(
      {},
      {},
      {},
      undefined,
      transportFailureSource,
    );
    await expect(
      runRecovery(randomUUID(), transportFailureRuntime),
    ).rejects.toThrow("synthetic competitor source transport failure");
    for (const mode of [
      "fingerprint",
      "omit-first",
      "omit-last",
      "omit-all",
    ] as const) {
      const operationId = randomUUID();
      await expect(
        runRecovery(operationId, distortedRuntime(mode)),
      ).rejects.toThrow();
      const rejectedForgery = await admin<
        {
          headers: number;
          entries: number;
          intents: number;
          usage_sequence: string;
        }[]
      >`SELECT
        (SELECT count(*)::int FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL) AS headers,
        (SELECT count(*)::int FROM billing_pilot_opening_entries e JOIN billing_pilot_opening_headers h ON h.id=e.header_id WHERE h.workspace_id=${workspaceId} AND h.recovery_operation_id IS NOT NULL) AS entries,
        (SELECT count(*)::int FROM identity_operations WHERE actor_user_id=${ownerId} AND operation_id=${operationId}) AS intents,
        (SELECT opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS usage_sequence`;
      expect(rejectedForgery).toEqual([
        { headers: 0, entries: 0, intents: 0, usage_sequence: "1" },
      ]);
    }
    const immediateConstraintSource: PilotCompetitorRecoverySource = {
      id: authenticSource.id,
      sourceHash: authenticSource.sourceHash,
      async readPageInTransaction(tx, permit, afterSourceId, limit) {
        const page = await authenticSource.readPageInTransaction(
          tx,
          permit,
          afterSourceId,
          limit,
        );
        await tx.execute(sql.raw("SET CONSTRAINTS ALL IMMEDIATE"));
        return page;
      },
    };
    const immediateConstraintRuntime = createPilotRuntime(
      {},
      {},
      {},
      undefined,
      immediateConstraintSource,
    );
    const immediateOperationId = randomUUID();
    await expect(
      runRecovery(immediateOperationId, immediateConstraintRuntime),
    ).rejects.toThrow();
    const afterIncompleteImmediate = await admin<
      {
        headers: number;
        entries: number;
        intents: number;
        usage_sequence: string;
      }[]
    >`SELECT
      (SELECT count(*)::int FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL) AS headers,
      (SELECT count(*)::int FROM billing_pilot_opening_entries e JOIN billing_pilot_opening_headers h ON h.id=e.header_id WHERE h.workspace_id=${workspaceId} AND h.recovery_operation_id IS NOT NULL) AS entries,
      (SELECT count(*)::int FROM identity_operations WHERE actor_user_id=${ownerId} AND operation_id=${immediateOperationId}) AS intents,
      (SELECT opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS usage_sequence`;
    expect(afterIncompleteImmediate).toEqual([
      { headers: 0, entries: 0, intents: 0, usage_sequence: "1" },
    ]);

    // Force a real deferred-COMMIT failure after the recovery header, entries,
    // births, usage adoption and Identity intent have all been written.
    await admin.unsafe(`
      CREATE FUNCTION "${schema}".reject_recovery_commit() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.recovery_operation_id IS NOT NULL THEN
          RAISE EXCEPTION 'native_recovery_deferred_commit_fault';
        END IF;
        RETURN NEW;
      END $$;
      CREATE CONSTRAINT TRIGGER reject_recovery_commit
      AFTER INSERT ON "${schema}".billing_pilot_opening_headers
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      EXECUTE FUNCTION "${schema}".reject_recovery_commit();
    `);
    const failedOperationId = randomUUID();
    await expect(runRecovery(failedOperationId)).rejects.toThrow(
      "native_recovery_deferred_commit_fault",
    );
    const afterCommitFault = await admin<
      {
        headers: number;
        entries: number;
        births: number;
        intents: number;
        usage_sequence: string;
      }[]
    >`SELECT
      (SELECT count(*)::int FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL) AS headers,
      (SELECT count(*)::int FROM billing_pilot_opening_entries e JOIN billing_pilot_opening_headers h ON h.id=e.header_id WHERE h.workspace_id=${workspaceId} AND h.recovery_operation_id IS NOT NULL) AS entries,
      (SELECT count(*)::int FROM billing_pilot_allocation_generations g WHERE g.workspace_id=${workspaceId} AND g.meter='intelligence.competitors' AND g.opening_header_id IN (SELECT id FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL)) AS births,
      (SELECT count(*)::int FROM identity_operations WHERE actor_user_id=${ownerId} AND operation_id=${failedOperationId}) AS intents,
      (SELECT opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS usage_sequence`;
    expect(afterCommitFault).toEqual([
      { headers: 0, entries: 0, births: 0, intents: 0, usage_sequence: "1" },
    ]);
    await admin.unsafe(
      `DROP TRIGGER reject_recovery_commit ON "${schema}".billing_pilot_opening_headers`,
    );
    await admin.unsafe(`DROP FUNCTION "${schema}".reject_recovery_commit()`);

    // At deferred COMMIT, after the real header/snapshot/entry validation events,
    // inject one out-of-range append. Production guards remain enabled.
    await admin.unsafe(`
      CREATE FUNCTION "${schema}".append_after_recovery_validation() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.recovery_operation_id IS NOT NULL THEN
          INSERT INTO "${schema}".billing_pilot_opening_entries
            (header_id,workspace_id,grant_id,meter,entry_ordinal,source_kind,source_id,source_fingerprint,resource_kind,resource_id,classification,quantity,known_lower_bound,known_used_lower_bound,known_held_lower_bound,backing_provenance,source_version,backing_hash)
          SELECT e.header_id,e.workspace_id,e.grant_id,e.meter,s.entry_count,e.source_kind,gen_random_uuid(),e.source_fingerprint,e.resource_kind,e.resource_id,e.classification,e.quantity,e.known_lower_bound,e.known_used_lower_bound,e.known_held_lower_bound,jsonb_set(e.backing_provenance,'{kind}','"opening_allocation"'),e.source_version,e.backing_hash
          FROM "${schema}".billing_pilot_opening_entries e
          JOIN "${schema}".billing_pilot_opening_meter_snapshots s USING(header_id,workspace_id,grant_id,meter)
          WHERE e.header_id=NEW.id AND e.meter='intelligence.competitors' AND e.entry_ordinal=0;
        END IF;
        RETURN NEW;
      END $$;
      CREATE CONSTRAINT TRIGGER zzz_append_after_recovery_validation
      AFTER INSERT ON "${schema}".billing_pilot_opening_headers
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      EXECUTE FUNCTION "${schema}".append_after_recovery_validation();
    `);
    const lateAppendOperationId = randomUUID();
    await expect(runRecovery(lateAppendOperationId)).rejects.toThrow(
      "recovery entry ordinal is outside its immutable snapshot",
    );
    const afterLateAppend = await admin<
      {
        headers: number;
        entries: number;
        births: number;
        intents: number;
        usage_sequence: string;
      }[]
    >`SELECT
      (SELECT count(*)::int FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL) AS headers,
      (SELECT count(*)::int FROM billing_pilot_opening_entries e JOIN billing_pilot_opening_headers h ON h.id=e.header_id WHERE h.workspace_id=${workspaceId} AND h.recovery_operation_id IS NOT NULL) AS entries,
      (SELECT count(*)::int FROM billing_pilot_allocation_generations g WHERE g.workspace_id=${workspaceId} AND g.opening_header_id IN (SELECT id FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL)) AS births,
      (SELECT count(*)::int FROM identity_operations WHERE actor_user_id=${ownerId} AND operation_id=${lateAppendOperationId}) AS intents,
      (SELECT opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS usage_sequence`;
    expect(afterLateAppend).toEqual([
      { headers: 0, entries: 0, births: 0, intents: 0, usage_sequence: "1" },
    ]);
    await admin.unsafe(
      `DROP TRIGGER zzz_append_after_recovery_validation ON "${schema}".billing_pilot_opening_headers`,
    );
    await admin.unsafe(
      `DROP FUNCTION "${schema}".append_after_recovery_validation()`,
    );

    // Duplicate the first valid current-inventory entry during its original
    // INSERT transaction. The valid row passes production guards; uniqueness
    // must reject the second row by the ordinal primary key.
    await admin.unsafe(`
      CREATE FUNCTION "${schema}".duplicate_recovery_entry() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.backing_provenance->>'kind'='current_inventory' AND pg_trigger_depth()=1 THEN
          INSERT INTO "${schema}".billing_pilot_opening_entries
          SELECT NEW.*;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER zzz_duplicate_recovery_entry
      AFTER INSERT ON "${schema}".billing_pilot_opening_entries
      FOR EACH ROW EXECUTE FUNCTION "${schema}".duplicate_recovery_entry();
    `);
    const duplicateOperationId = randomUUID();
    let duplicateError: unknown;
    try {
      await runRecovery(duplicateOperationId);
    } catch (error) {
      duplicateError = error;
    }
    expect(duplicateError).toMatchObject({
      cause: {
        code: "23505",
        constraint_name: "billing_pilot_opening_entries_pk",
      },
    });
    const afterDuplicate = await admin<
      {
        headers: number;
        entries: number;
        births: number;
        intents: number;
        usage_sequence: string;
      }[]
    >`SELECT
      (SELECT count(*)::int FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL) AS headers,
      (SELECT count(*)::int FROM billing_pilot_opening_entries e JOIN billing_pilot_opening_headers h ON h.id=e.header_id WHERE h.workspace_id=${workspaceId} AND h.recovery_operation_id IS NOT NULL) AS entries,
      (SELECT count(*)::int FROM billing_pilot_allocation_generations g WHERE g.workspace_id=${workspaceId} AND g.opening_header_id IN (SELECT id FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL)) AS births,
      (SELECT count(*)::int FROM identity_operations WHERE actor_user_id=${ownerId} AND operation_id=${duplicateOperationId}) AS intents,
      (SELECT opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS usage_sequence`;
    expect(afterDuplicate).toEqual([
      { headers: 0, entries: 0, births: 0, intents: 0, usage_sequence: "1" },
    ]);
    await admin.unsafe(
      `DROP TRIGGER zzz_duplicate_recovery_entry ON "${schema}".billing_pilot_opening_entries`,
    );
    await admin.unsafe(`DROP FUNCTION "${schema}".duplicate_recovery_entry()`);

    // Exercise the exact post-stage ordering in the command's original AppTx:
    // force the completed deferred checks, then attempt an out-of-range append.
    const immediateLateOperationId = randomUUID();
    await expect(
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const owner = await requireWorkspaceInTransaction(
          appTx,
          actorState as Actor,
          workspaceId,
          "owner",
        );
        const accepted =
          await getPilotStorageComposition().pilot.recoverPilotCompetitorCapacityInTransaction(
            appTx,
            owner,
            {
              operationId: immediateLateOperationId,
              disclosureVersion: PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION,
            },
          );
        await tx.execute(sql.raw("SET CONSTRAINTS ALL IMMEDIATE"));
        await tx.execute(sql`
          INSERT INTO billing_pilot_opening_entries
            (header_id,workspace_id,grant_id,meter,entry_ordinal,source_kind,source_id,source_fingerprint,resource_kind,resource_id,classification,quantity,known_lower_bound,known_used_lower_bound,known_held_lower_bound,backing_provenance,source_version,backing_hash)
          SELECT e.header_id,e.workspace_id,e.grant_id,e.meter,s.entry_count,e.source_kind,${randomUUID()}::uuid,e.source_fingerprint,e.resource_kind,e.resource_id,e.classification,e.quantity,e.known_lower_bound,e.known_used_lower_bound,e.known_held_lower_bound,jsonb_set(e.backing_provenance,'{kind}','"opening_allocation"'),e.source_version,e.backing_hash
          FROM billing_pilot_opening_entries e
          JOIN billing_pilot_opening_meter_snapshots s USING(header_id,workspace_id,grant_id,meter)
          WHERE e.header_id=${accepted.receipt.evidenceId}::uuid
            AND e.meter='intelligence.competitors' AND e.entry_ordinal=0
        `);
      }),
    ).rejects.toMatchObject({
      cause: {
        code: "23514",
        message: "recovery entry ordinal is outside its immutable snapshot",
      },
    });
    const afterImmediateLateAppend = await admin<
      {
        headers: number;
        entries: number;
        births: number;
        intents: number;
        usage_sequence: string;
      }[]
    >`SELECT
      (SELECT count(*)::int FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL) AS headers,
      (SELECT count(*)::int FROM billing_pilot_opening_entries e JOIN billing_pilot_opening_headers h ON h.id=e.header_id WHERE h.workspace_id=${workspaceId} AND h.recovery_operation_id IS NOT NULL) AS entries,
      (SELECT count(*)::int FROM billing_pilot_allocation_generations g WHERE g.workspace_id=${workspaceId} AND g.opening_header_id IN (SELECT id FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId} AND recovery_operation_id IS NOT NULL)) AS births,
      (SELECT count(*)::int FROM identity_operations WHERE actor_user_id=${ownerId} AND operation_id=${immediateLateOperationId}) AS intents,
      (SELECT opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors') AS usage_sequence`;
    expect(afterImmediateLateAppend).toEqual([
      { headers: 0, entries: 0, births: 0, intents: 0, usage_sequence: "1" },
    ]);

    const recoveryResponse = await recoveryPost(
      new Request(
        `https://local.test/api/billing/workspaces/${workspaceId}/pilot/competitor-recovery`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ operationId: recoveryOperationId }),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(recoveryResponse.status).toBe(200);
    const recoveryBody = (await recoveryResponse.json()) as {
      data: Awaited<ReturnType<typeof runRecovery>>;
    };
    const result = recoveryBody.data;
    expect(result).toMatchObject({
      delivery: "accepted",
      receipt: {
        workspaceId,
        grantId: initialHeader.grantId,
        activeCompetitors: "1",
        archivedCompetitors: "1",
      },
    });
    const createAfterRecovery = await competitorPost(
      new Request(
        `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `recovery-green-${randomUUID()}`,
          },
          body: JSON.stringify({ name: "Post-recovery competitor" }),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    if (createAfterRecovery.status !== 201)
      console.log(
        "post_recovery_create_failure",
        await createAfterRecovery.text(),
      );
    expect(createAfterRecovery.status).toBe(201);
    const updateRecoveredInventory = await competitorPatch(
      new Request(
        `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors/${activeLegacyCompetitorId}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `recovery-update-${randomUUID()}`,
          },
          body: JSON.stringify({
            expectedVersion: 1,
            name: "Recovered and edited competitor",
          }),
        },
      ),
      {
        params: Promise.resolve({
          workspaceId,
          competitorId: activeLegacyCompetitorId,
        }),
      },
    );
    expect(updateRecoveredInventory.status).toBe(200);
    const archiveRecoveredInventory = await competitorDelete(
      new Request(
        `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors/${activeLegacyCompetitorId}`,
        {
          method: "DELETE",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `recovery-archive-${randomUUID()}`,
          },
          body: JSON.stringify({ expectedVersion: 2 }),
        },
      ),
      {
        params: Promise.resolve({
          workspaceId,
          competitorId: activeLegacyCompetitorId,
        }),
      },
    );
    expect(archiveRecoveredInventory.status).toBe(200);
    const mediaId = randomUUID();
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const owner = await requireWorkspaceInTransaction(
        appTx,
        actorState as Actor,
        workspaceId,
        "owner",
      );
      await tx.insert(creativeMedia).values({
        id: mediaId,
        workspaceId,
        createdBy: owner.actor.userId,
        objectKey: `creative/private/${workspaceId}/uploads/${mediaId}`,
        context: "library",
        declaredBytes: 12,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await getPilotStorageComposition().storageQuota.hold(appTx, owner, {
        workspaceId,
        mediaId,
      });
      await tx
        .update(creativeMedia)
        .set({
          status: "validating",
          uploadState: "quota_commit_pending",
          quotaState: "commit_pending",
          byteSize: 12,
          storageVersion: "native-storage-version",
          mime: "image/png",
          checksumSha256: "a".repeat(64),
        })
        .where(eq(creativeMedia.id, mediaId));
      await getPilotStorageComposition().storageQuota.capture(appTx, owner, {
        workspaceId,
        mediaId,
      });
    });
    const usage = await db
      .select()
      .from(billingPilotUsage)
      .where(eq(billingPilotUsage.workspaceId, workspaceId));
    expect(
      usage.find((row) => row.meter === "intelligence.competitors"),
    ).toMatchObject({
      used: BigInt(1),
      openingMeterSequence: BigInt(2),
      unavailableReason: null,
    });
    expect(usage.find((row) => row.meter === "storage.bytes")).toMatchObject({
      used: BigInt(12),
      held: BigInt(13),
      openingMeterSequence: BigInt(1),
    });

    const replay = await runRecovery(recoveryOperationId);
    expect(replay).toMatchObject({
      delivery: "replayed",
      receipt: { evidenceId: result.receipt.evidenceId },
    });
    const afterReplayEvidence = await admin<
      { header_count: number; recovery_entry_count: number }[]
    >`SELECT
      (SELECT count(*)::int FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId}) AS header_count,
      (SELECT count(*)::int FROM billing_pilot_opening_entries WHERE workspace_id=${workspaceId} AND header_id=${result.receipt.evidenceId}) AS recovery_entry_count`;
    expect(afterReplayEvidence).toEqual([
      { header_count: 2, recovery_entry_count: 2 },
    ]);
    await expect(
      admin.unsafe(`
        INSERT INTO "${schema}".billing_pilot_opening_entries
        SELECT '${initialHeader.id}',e.workspace_id,e.grant_id,e.meter,e.entry_ordinal,e.source_kind,e.source_id,e.source_fingerprint,e.resource_kind,e.resource_id,e.classification,e.quantity,e.known_lower_bound,e.known_used_lower_bound,e.known_held_lower_bound,e.backing_provenance,e.source_version,e.backing_hash
        FROM "${schema}".billing_pilot_opening_entries e
        WHERE e.header_id='${result.receipt.evidenceId}' AND e.meter='intelligence.competitors' AND e.entry_ordinal=0
      `),
    ).rejects.toThrow(
      "current competitor entry does not match its exact observed source",
    );
    const wrongHeaderEntry = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM billing_pilot_opening_entries
      WHERE header_id=${initialHeader.id} AND meter='intelligence.competitors'
    `;
    expect(wrongHeaderEntry).toEqual([{ count: 0 }]);
    const rejectedEntryBase = `
      INSERT INTO "${schema}".billing_pilot_opening_entries
        (header_id,workspace_id,grant_id,meter,entry_ordinal,source_kind,source_id,source_fingerprint,resource_kind,resource_id,classification,quantity,known_lower_bound,known_used_lower_bound,known_held_lower_bound,backing_provenance,source_version,backing_hash)
    `;
    await expect(
      admin.unsafe(
        `${rejectedEntryBase} VALUES ('${result.receipt.evidenceId}','${workspaceId}','${result.receipt.grantId}','storage.bytes',0,'creative_media','${randomUUID()}','${"a".repeat(64)}','creative_media','${randomUUID()}','used',1,1,1,0,'{}','1','${"b".repeat(64)}')`,
      ),
    ).rejects.toThrow(
      "recovery entry ordinal is outside its immutable snapshot",
    );
    await expect(
      admin.unsafe(`
        ${rejectedEntryBase}
        SELECT e.header_id,e.workspace_id,e.grant_id,e.meter,s.entry_count,e.source_kind,'${randomUUID()}'::uuid,e.source_fingerprint,e.resource_kind,e.resource_id,e.classification,e.quantity,e.known_lower_bound,e.known_used_lower_bound,e.known_held_lower_bound,
          jsonb_set(e.backing_provenance,'{kind}','"opening_allocation"'),e.source_version,e.backing_hash
        FROM "${schema}".billing_pilot_opening_entries e
        JOIN "${schema}".billing_pilot_opening_meter_snapshots s USING(header_id,workspace_id,grant_id,meter)
        WHERE e.header_id='${result.receipt.evidenceId}' AND e.meter='intelligence.competitors' AND e.entry_ordinal=0
      `),
    ).rejects.toThrow(
      "recovery entry ordinal is outside its immutable snapshot",
    );
    await expect(
      admin.unsafe(`
        ${rejectedEntryBase}
        SELECT e.header_id,e.workspace_id,e.grant_id,e.meter,e.entry_ordinal,e.source_kind,e.source_id,e.source_fingerprint,e.resource_kind,e.resource_id,e.classification,e.quantity,e.known_lower_bound,e.known_used_lower_bound,e.known_held_lower_bound,e.backing_provenance,e.source_version,e.backing_hash
        FROM "${schema}".billing_pilot_opening_entries e
        WHERE e.header_id='${result.receipt.evidenceId}' AND e.meter='intelligence.competitors' AND e.entry_ordinal=0
      `),
    ).rejects.toThrow(
      "current competitor entry does not match its exact observed source",
    );
    await expect(
      admin.begin(async (tx) => {
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx.unsafe(`
          ${rejectedEntryBase}
          SELECT e.header_id,e.workspace_id,e.grant_id,e.meter,s.entry_count,e.source_kind,'${randomUUID()}'::uuid,e.source_fingerprint,e.resource_kind,e.resource_id,e.classification,e.quantity,e.known_lower_bound,e.known_used_lower_bound,e.known_held_lower_bound,
            jsonb_set(e.backing_provenance,'{kind}','"opening_allocation"'),e.source_version,e.backing_hash
          FROM "${schema}".billing_pilot_opening_entries e
          JOIN "${schema}".billing_pilot_opening_meter_snapshots s USING(header_id,workspace_id,grant_id,meter)
          WHERE e.header_id='${result.receipt.evidenceId}' AND e.meter='intelligence.competitors' AND e.entry_ordinal=0
        `);
      }),
    ).rejects.toThrow(
      "recovery entry ordinal is outside its immutable snapshot",
    );
    const archivedOrdinal = await admin<{ entry_ordinal: number }[]>`
      SELECT entry_ordinal FROM billing_pilot_opening_entries
      WHERE header_id=${result.receipt.evidenceId} AND meter='intelligence.competitors'
        AND source_id=${archivedLegacyCompetitorId}
    `;
    expect(archivedOrdinal).toHaveLength(1);
    const forgedArchivedAllocationId = randomUUID();
    await expect(
      admin.begin(async (tx) => {
        await tx`INSERT INTO billing_pilot_resource_allocations
          (id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version)
          SELECT ${forgedArchivedAllocationId},workspace_id,grant_id,'intelligence.competitors','intelligence','competitor',${archivedLegacyCompetitorId},1,1
          FROM billing_pilot_opening_headers WHERE id=${result.receipt.evidenceId}`;
        await tx`INSERT INTO billing_pilot_allocation_generations
          (allocation_id,generation,workspace_id,grant_id,meter,backing,opening_header_id,opening_entry_ordinal,reservation_id,birth_operation_id,state,quantity,current_effect_id,row_version)
          SELECT ${forgedArchivedAllocationId},1,workspace_id,grant_id,'intelligence.competitors','opening_capacity',${result.receipt.evidenceId},${archivedOrdinal[0]!.entry_ordinal},NULL,id,'released',1,NULL,1
          FROM billing_pilot_opening_headers WHERE id=${result.receipt.evidenceId}`;
      }),
    ).rejects.toThrow(
      "recovery birth must be an active competitor opening allocation",
    );
    const forgedArchivedRows = await admin<
      { allocations: number; generations: number }[]
    >`
      SELECT
        (SELECT count(*)::int FROM billing_pilot_resource_allocations WHERE id=${forgedArchivedAllocationId}) AS allocations,
        (SELECT count(*)::int FROM billing_pilot_allocation_generations WHERE allocation_id=${forgedArchivedAllocationId}) AS generations
    `;
    expect(forgedArchivedRows).toEqual([{ allocations: 0, generations: 0 }]);
    // Ordinary SQL cannot rewrite a committed current-observation receipt or
    // its source identity, even when the attacker is using the fixture owner.
    await expect(
      admin`UPDATE billing_pilot_opening_headers SET recovery_operation_id=${randomUUID()} WHERE id=${result.receipt.evidenceId}`,
    ).rejects.toThrow();
    await expect(
      admin`UPDATE billing_pilot_opening_entries SET source_id=${randomUUID()} WHERE header_id=${result.receipt.evidenceId} AND meter='intelligence.competitors' AND entry_ordinal=0`,
    ).rejects.toThrow();
    await expect(runRecovery(randomUUID())).rejects.toMatchObject({
      code: "PILOT_RECOVERY_ALREADY_EXISTS",
    });
    await admin`
      UPDATE billing_pilot_grants SET state='revoked',revoked_at=now()
      WHERE workspace_id=${workspaceId}
    `;
    const revokedReplay = await runRecovery(recoveryOperationId);
    expect(revokedReplay).toMatchObject({
      delivery: "replayed",
      receipt: { evidenceId: result.receipt.evidenceId },
    });
    await expect(runRecovery(randomUUID())).rejects.toMatchObject({
      code: "PILOT_RECOVERY_ALREADY_EXISTS",
    });
  });
});
