import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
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
import { createWorkspaceWithDb } from "@/modules/identity/application/core";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION } from "@/modules/identity/application/pilot-recovery";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import { pilotCompetitorRecoveryError } from "@/modules/identity/infrastructure/pilot-recovery";
import {
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
} from "./pilot-repository";
import {
  billingPilotOpeningHeaders,
  billingPilotOpeningMeterSnapshots,
  billingPilotUsage,
} from "./pilot-schema";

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
    scoped.searchParams.set(
      "options",
      `-c search_path=${schema},public -c statement_timeout=30000`,
    );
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
    const journal = JSON.parse(
      await readFile(`${migrationsDirectory}meta/_journal.json`, "utf8"),
    ) as { entries: { tag: string }[] };
    for (const entry of journal.entries) {
      const migration = (
        await readFile(`${migrationsDirectory}${entry.tag}.sql`, "utf8")
      )
        .replace(
          /^CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);\s*/gimu,
          "",
        )
        .replaceAll("public.", `"${schema}".`)
        .replaceAll('"public".', `"${schema}".`);
      await admin.unsafe(migration);
    }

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
    vi.unstubAllEnvs();
  }, 120000);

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
    const initialSnapshots = await db
      .select()
      .from(billingPilotOpeningMeterSnapshots)
      .where(eq(billingPilotOpeningMeterSnapshots.headerId, initialHeader.id));
    const initialUsage = await db
      .select()
      .from(billingPilotUsage)
      .where(eq(billingPilotUsage.workspaceId, workspaceId));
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
    const scanFailure = await runRecovery(
      randomUUID(),
      scanFailureRuntime,
    ).catch((error: unknown) => error);
    expect(scanFailure).toMatchObject({ code: "PILOT_BASELINE_UNAVAILABLE" });
    expect(pilotCompetitorRecoveryError(scanFailure).status).toBe(503);
    const composition = getPilotStorageComposition();
    const originalPilot = composition.pilot;
    composition.pilot = scanFailureRuntime;
    let unavailableResponse: Response;
    try {
      unavailableResponse = await recoveryPost(
        new Request(
          `https://local.test/api/billing/workspaces/${workspaceId}/pilot/competitor-recovery`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://local.test",
              "sec-fetch-site": "same-origin",
            },
            body: JSON.stringify({ operationId: randomUUID() }),
          },
        ),
        { params: Promise.resolve({ workspaceId }) },
      );
    } finally {
      composition.pilot = originalPilot;
    }
    expect(unavailableResponse.status).toBe(503);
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
    const transportFailure = await runRecovery(
      randomUUID(),
      transportFailureRuntime,
    ).catch((error: unknown) => error);
    expect(transportFailure).toMatchObject({
      message: "synthetic competitor source transport failure",
    });
    expect(pilotCompetitorRecoveryError(transportFailure).status).toBe(500);
    const emptySource: PilotCompetitorRecoverySource = {
      id: "intelligence.competitors.current.v1",
      sourceHash: "d".repeat(64),
      async readPageInTransaction() {
        return { entries: [], sourceExhausted: true };
      },
    };
    const emptyRuntime = createPilotRuntime({}, {}, {}, undefined, emptySource);
    await expect(
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const owner = await requireWorkspaceInTransaction(
          appTx,
          actorState as Actor,
          workspaceId,
          "owner",
        );
        const preview =
          await emptyRuntime.recoverPilotCompetitorCapacityInTransaction(
            appTx,
            owner,
            {
              operationId: randomUUID(),
              disclosureVersion: PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION,
            },
          );
        expect(preview).toMatchObject({
          delivery: "accepted",
          receipt: { activeCompetitors: "0", archivedCompetitors: "0" },
        });
        throw new Error("intentional_empty_recovery_rollback");
      }),
    ).rejects.toThrow("intentional_empty_recovery_rollback");
    const overLimitIds = Array.from(
      { length: 10_001 },
      (_, index) =>
        `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
    );
    const overLimitSource: PilotCompetitorRecoverySource = {
      id: "intelligence.competitors.current.v1",
      sourceHash: "e".repeat(64),
      async readPageInTransaction(_tx, _permit, afterSourceId, limit) {
        const entries = overLimitIds
          .filter((sourceId) => sourceId > (afterSourceId ?? ""))
          .slice(0, limit)
          .map((sourceId) => ({
            sourceId,
            sourceVersion: "1",
            sourceFingerprint: "f".repeat(64),
            classification: "used" as const,
            quantity: "1" as const,
          }));
        return {
          entries,
          sourceExhausted: entries.length < limit,
        };
      },
    };
    const overLimitRuntime = createPilotRuntime(
      {},
      {},
      {},
      undefined,
      overLimitSource,
    );
    const overLimitFailure = await runRecovery(
      randomUUID(),
      overLimitRuntime,
    ).catch((error: unknown) => error);
    expect(overLimitFailure).toMatchObject({
      code: "PILOT_BASELINE_UNAVAILABLE",
    });
    expect(pilotCompetitorRecoveryError(overLimitFailure).status).toBe(503);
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
      held: BigInt(0),
      openingMeterSequence: BigInt(1),
    });
    expect(
      await db
        .select()
        .from(billingPilotOpeningMeterSnapshots)
        .where(
          eq(billingPilotOpeningMeterSnapshots.headerId, initialHeader.id),
        ),
    ).toEqual(initialSnapshots);
    expect(
      usage
        .filter(
          (row) =>
            !["intelligence.competitors", "storage.bytes"].includes(row.meter),
        )
        .sort((left, right) => left.meter.localeCompare(right.meter)),
    ).toEqual(
      initialUsage
        .filter(
          (row) =>
            !["intelligence.competitors", "storage.bytes"].includes(row.meter),
        )
        .sort((left, right) => left.meter.localeCompare(right.meter)),
    );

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
    await expect(runRecovery(randomUUID())).rejects.toMatchObject({
      code: "PILOT_RECOVERY_ALREADY_EXISTS",
    });
    const outsiderId = randomUUID();
    await admin`
      INSERT INTO users(id,clerk_user_id)
      VALUES(${outsiderId},${`recovery-outsider-${outsiderId}`})
    `;
    const originalActor = {
      userId: actorState.userId,
      clerkUserId: actorState.clerkUserId,
      sessionId: actorState.sessionId,
    };
    actorState.userId = outsiderId;
    actorState.clerkUserId = `recovery-outsider-${outsiderId}`;
    actorState.sessionId = `recovery-outsider-session-${outsiderId}`;
    let outsiderResponse: Response;
    try {
      outsiderResponse = await recoveryPost(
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
    } finally {
      Object.assign(actorState, originalActor);
    }
    expect(outsiderResponse.status).toBe(404);
    expect(
      await admin<{ header_count: number }[]>`
        SELECT count(*)::int AS header_count FROM billing_pilot_opening_headers
        WHERE workspace_id=${workspaceId}
      `,
    ).toEqual([{ header_count: 2 }]);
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
    const successorOwnerId = randomUUID();
    await admin.begin(async (tx) => {
      await tx`INSERT INTO users(id,clerk_user_id) VALUES(${successorOwnerId},${`recovery-successor-${successorOwnerId}`})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${successorOwnerId})`;
      await tx`UPDATE identity_workspaces SET owner_user_id=${successorOwnerId} WHERE id=${workspaceId}`;
      await tx`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${ownerId}`;
    });
    const foreignOwnerReplay = await recoveryPost(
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
    expect(foreignOwnerReplay.status).toBe(404);
    expect(
      await admin<{ header_count: number }[]>`
        SELECT count(*)::int AS header_count FROM billing_pilot_opening_headers
        WHERE workspace_id=${workspaceId}
      `,
    ).toEqual([{ header_count: 2 }]);
  });

  it("preserves an honest over-limit inventory, blocks new capacity, then admits after archive", async () => {
    const db = getDb();
    const limitedWorkspaceId = randomUUID();
    const enrollmentOperationId = randomUUID();
    const activeIds = Array.from({ length: 11 }, () => randomUUID());
    const archivedId = randomUUID();
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${limitedWorkspaceId},'Over-limit legacy recovery',${ownerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${limitedWorkspaceId},${ownerId})`;
      for (const [index, id] of activeIds.entries())
        await tx`INSERT INTO intelligence_competitors(id,workspace_id,name,version) VALUES(${id},${limitedWorkspaceId},${`Legacy active ${index}`},1)`;
      await tx`INSERT INTO intelligence_competitors(id,workspace_id,name,version,archived_at) VALUES(${archivedId},${limitedWorkspaceId},'Legacy archived',2,now()-interval '1 day')`;
    });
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
        limitedWorkspaceId,
        "owner",
      );
      await recordPilotOwnerEnrollmentIntentInTransaction(
        appTx,
        actor,
        limitedWorkspaceId,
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
        {
          operationId: enrollmentOperationId,
          source: "owner_enrollment",
        },
        enrollmentLock,
        { "storage.bytes": createCreativePilotStorageOpeningCollector() },
      );
    });
    const operationId = randomUUID();
    const recovery = await recoveryPost(
      new Request(
        `https://local.test/api/billing/workspaces/${limitedWorkspaceId}/pilot/competitor-recovery`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ operationId }),
        },
      ),
      { params: Promise.resolve({ workspaceId: limitedWorkspaceId }) },
    );
    expect(recovery.status).toBe(200);
    let usage = await admin<{ used: string; held: string }[]>`
      SELECT used::text,held::text FROM billing_pilot_usage
      WHERE workspace_id=${limitedWorkspaceId} AND meter='intelligence.competitors'
    `;
    expect(usage).toEqual([{ used: "11", held: "0" }]);
    const rejected = await competitorPost(
      new Request(
        `https://local.test/api/intelligence/workspaces/${limitedWorkspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `over-limit-${randomUUID()}`,
          },
          body: JSON.stringify({ name: "Must not create above limit" }),
        },
      ),
      { params: Promise.resolve({ workspaceId: limitedWorkspaceId }) },
    );
    expect(rejected.status).toBe(503);
    expect(
      await admin<{ competitor_count: number }[]>`
        SELECT count(*)::int AS competitor_count FROM intelligence_competitors
        WHERE workspace_id=${limitedWorkspaceId}
      `,
    ).toEqual([{ competitor_count: 12 }]);
    const archived = await competitorDelete(
      new Request(
        `https://local.test/api/intelligence/workspaces/${limitedWorkspaceId}/competitors/${activeIds[0]}`,
        {
          method: "DELETE",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `free-capacity-${randomUUID()}`,
          },
          body: JSON.stringify({ expectedVersion: 1 }),
        },
      ),
      {
        params: Promise.resolve({
          workspaceId: limitedWorkspaceId,
          competitorId: activeIds[0]!,
        }),
      },
    );
    expect(archived.status).toBe(200);
    usage = await admin<{ used: string; held: string }[]>`
      SELECT used::text,held::text FROM billing_pilot_usage
      WHERE workspace_id=${limitedWorkspaceId} AND meter='intelligence.competitors'
    `;
    expect(usage).toEqual([{ used: "10", held: "0" }]);
    const deniedAtLimit = await competitorPost(
      new Request(
        `https://local.test/api/intelligence/workspaces/${limitedWorkspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `at-limit-${randomUUID()}`,
          },
          body: JSON.stringify({ name: "Must not exceed fixed quota" }),
        },
      ),
      { params: Promise.resolve({ workspaceId: limitedWorkspaceId }) },
    );
    expect(deniedAtLimit.status).toBe(503);
    const archivedAgain = await competitorDelete(
      new Request(
        `https://local.test/api/intelligence/workspaces/${limitedWorkspaceId}/competitors/${activeIds[1]}`,
        {
          method: "DELETE",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `free-capacity-again-${randomUUID()}`,
          },
          body: JSON.stringify({ expectedVersion: 1 }),
        },
      ),
      {
        params: Promise.resolve({
          workspaceId: limitedWorkspaceId,
          competitorId: activeIds[1]!,
        }),
      },
    );
    expect(archivedAgain.status).toBe(200);
    usage = await admin<{ used: string; held: string }[]>`
      SELECT used::text,held::text FROM billing_pilot_usage
      WHERE workspace_id=${limitedWorkspaceId} AND meter='intelligence.competitors'
    `;
    expect(usage).toEqual([{ used: "9", held: "0" }]);
    const admitted = await competitorPost(
      new Request(
        `https://local.test/api/intelligence/workspaces/${limitedWorkspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `under-limit-${randomUUID()}`,
          },
          body: JSON.stringify({
            name: "Create after one recovery slot frees",
          }),
        },
      ),
      { params: Promise.resolve({ workspaceId: limitedWorkspaceId }) },
    );
    expect(admitted.status).toBe(201);
    usage = await admin<{ used: string; held: string }[]>`
      SELECT used::text,held::text FROM billing_pilot_usage
      WHERE workspace_id=${limitedWorkspaceId} AND meter='intelligence.competitors'
    `;
    expect(usage).toEqual([{ used: "10", held: "0" }]);
  });

  it("recovers a genuine workspace-create grant from its storage-only opening", async () => {
    const db = getDb();
    const foreignActorId = randomUUID();
    const foreignClerkId = `workspace-create-recovery-${foreignActorId}`;
    const operationId = randomUUID();
    const archivedCompetitorIds = Array.from({ length: 3_641 }, () =>
      randomUUID(),
    );
    await admin`
      INSERT INTO users(id,clerk_user_id)
      VALUES(${foreignActorId},${foreignClerkId})
    `;
    const originalActor = {
      userId: actorState.userId,
      clerkUserId: actorState.clerkUserId,
      sessionId: actorState.sessionId,
    };
    actorState.userId = foreignActorId;
    actorState.clerkUserId = foreignClerkId;
    try {
      const composition = getPilotStorageComposition();
      const originalPilot = composition.pilot;
      composition.pilot = createPilotRuntime(
        {},
        { "storage.bytes": createCreativePilotStorageOpeningCollector() },
      );
      let created: Awaited<ReturnType<typeof createWorkspaceWithDb>>;
      try {
        created = await createWorkspaceWithDb(db, actorState as Actor, {
          name: "Genuine workspace-create storage-only grant",
          operationId,
        });
      } finally {
        composition.pilot = originalPilot;
      }
      const grantSource = await admin<
        { source: string; source_operation_id: string }[]
      >`SELECT source,source_operation_id::text FROM billing_pilot_grants WHERE workspace_id=${created.id}`;
      expect(grantSource).toEqual([
        { source: "workspace_create", source_operation_id: operationId },
      ]);
      const submitRecovery = (workspaceId: string, operationId: string) =>
        recoveryPost(
          new Request(
            `https://local.test/api/billing/workspaces/${workspaceId}/pilot/competitor-recovery`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: "https://local.test",
                "sec-fetch-site": "same-origin",
              },
              body: JSON.stringify({ operationId }),
            },
          ),
          { params: Promise.resolve({ workspaceId }) },
        );
      await admin.unsafe(
        `INSERT INTO intelligence_competitors(id,workspace_id,name,version,archived_at)
         SELECT id,$2,'Workspace-create archived competitor '||ordinality::text,1,now()-interval '1 day'
         FROM unnest($1::uuid[]) WITH ORDINALITY AS rows(id,ordinality)`,
        [archivedCompetitorIds, created.id],
      );
      const appSession = await db.execute(
        sql`SELECT pg_backend_pid() AS pid,current_setting('statement_timeout') AS statement_timeout,current_setting('lock_timeout') AS lock_timeout`,
      );
      console.info("bulk_recovery_app_session", appSession);
      const recoveryOperationId = randomUUID();
      const recoveryStartedAt = Date.now();
      console.info("bulk_recovery_dispatch_started", recoveryStartedAt);
      const sameKeyResults = await Promise.all([
        submitRecovery(created.id, recoveryOperationId),
        submitRecovery(created.id, recoveryOperationId),
      ]).catch((error: unknown) => {
        console.error(
          "bulk_recovery_same_key_failure",
          Date.now() - recoveryStartedAt,
          error,
        );
        throw error;
      });
      console.info(
        "bulk_recovery_same_key_elapsed_ms",
        Date.now() - recoveryStartedAt,
      );
      expect(sameKeyResults.map((response) => response.status)).toEqual([
        200, 200,
      ]);
      const sameKeyBodies = await Promise.all(
        sameKeyResults.map((response) => response.json()),
      );
      expect(
        sameKeyBodies
          .map((body) => (body as { data: { delivery: string } }).data.delivery)
          .sort(),
      ).toEqual(["accepted", "replayed"]);
      expect(sameKeyBodies[0]).toMatchObject({
        data: {
          receipt: { activeCompetitors: "0", archivedCompetitors: "3641" },
        },
      });
      const differentKeyResults = await Promise.all([
        submitRecovery(created.id, randomUUID()),
        submitRecovery(created.id, randomUUID()),
      ]);
      expect(differentKeyResults.map((response) => response.status)).toEqual([
        409, 409,
      ]);
      expect(
        await admin<{ header_count: number }[]>`
          SELECT count(*)::int AS header_count FROM billing_pilot_opening_headers
          WHERE workspace_id=${created.id}
        `,
      ).toEqual([{ header_count: 2 }]);

      const secondWorkspaceOperation = randomUUID();
      composition.pilot = createPilotRuntime(
        {},
        { "storage.bytes": createCreativePilotStorageOpeningCollector() },
      );
      let revokedBeforeRecovery: Awaited<
        ReturnType<typeof createWorkspaceWithDb>
      >;
      try {
        revokedBeforeRecovery = await createWorkspaceWithDb(
          db,
          actorState as Actor,
          {
            name: "Workspace-create grant revoked before recovery",
            operationId: secondWorkspaceOperation,
          },
        );
      } finally {
        composition.pilot = originalPilot;
      }
      await admin`
        UPDATE billing_pilot_grants SET state='revoked',revoked_at=now()
        WHERE workspace_id=${revokedBeforeRecovery.id}
      `;
      const firstAttemptOnRevoked = await submitRecovery(
        revokedBeforeRecovery.id,
        randomUUID(),
      );
      expect(firstAttemptOnRevoked.status).toBe(503);
      expect(
        await admin<{ header_count: number }[]>`
          SELECT count(*)::int AS header_count FROM billing_pilot_opening_headers
          WHERE workspace_id=${revokedBeforeRecovery.id}
        `,
      ).toEqual([{ header_count: 1 }]);
    } finally {
      actorState.userId = originalActor.userId;
      actorState.clerkUserId = originalActor.clerkUserId;
      actorState.sessionId = originalActor.sessionId;
    }
  }, 30000);

  it("serializes first recovery and competitor writes on the workspace lock", async () => {
    const db = getDb();
    const composition = getPilotStorageComposition();
    const originalPilot = composition.pilot;
    const originalActor = {
      userId: actorState.userId,
      clerkUserId: actorState.clerkUserId,
      sessionId: actorState.sessionId,
    };
    const createStorageOnlyWorkspace = async (name: string) => {
      const userId = randomUUID();
      const clerkUserId = `barrier-recovery-${userId}`;
      await admin`INSERT INTO users(id,clerk_user_id) VALUES(${userId},${clerkUserId})`;
      actorState.userId = userId;
      actorState.clerkUserId = clerkUserId;
      actorState.sessionId = `barrier-session-${userId}`;
      const operationId = randomUUID();
      composition.pilot = createPilotRuntime(
        {},
        { "storage.bytes": createCreativePilotStorageOpeningCollector() },
      );
      try {
        const workspace = await createWorkspaceWithDb(db, actorState as Actor, {
          name,
          operationId,
        });
        return {
          workspace,
          actor: {
            userId: actorState.userId,
            clerkUserId: actorState.clerkUserId,
            sessionId: actorState.sessionId,
          },
        };
      } finally {
        composition.pilot = originalPilot;
      }
    };
    const makePausedSource = () => {
      let announceEntered!: () => void;
      let releaseReader!: () => void;
      const entered = new Promise<void>((resolve) => {
        announceEntered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        releaseReader = resolve;
      });
      let backendPid = 0;
      const source: PilotCompetitorRecoverySource = {
        id: "intelligence.competitors.current.v1",
        sourceHash: "b".repeat(64),
        async readPageInTransaction(tx) {
          const session = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
          backendPid = Number(session[0]?.pid);
          announceEntered();
          await gate;
          return { entries: [], sourceExhausted: true };
        },
      };
      return {
        source,
        async waitUntilEntered() {
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              entered,
              new Promise<never>((_resolve, reject) => {
                timeout = setTimeout(
                  () => reject(new Error("recovery_source_barrier_timeout")),
                  5_000,
                );
              }),
            ]);
          } finally {
            if (timeout) clearTimeout(timeout);
          }
        },
        release: releaseReader,
        backendPid: () => backendPid,
      };
    };
    const waitForBlocker = async (blockerPid: number) => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const blocked = await admin<{ pid: number; blockers: number[] }[]>`
          SELECT pid::int,pg_blocking_pids(pid) AS blockers
          FROM pg_stat_activity
          WHERE datname=current_database() AND pid<>pg_backend_pid()
            AND state='active' AND wait_event_type='Lock'
            AND pg_blocking_pids(pid) @> ARRAY[${blockerPid}]::int[]
        `;
        if (blocked.length) return blocked[0]!;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`workspace_lock_blocker_not_observed:${blockerPid}`);
    };
    const submit = (targetWorkspaceId: string, operationId: string) =>
      recoveryPost(
        new Request(
          `https://local.test/api/billing/workspaces/${targetWorkspaceId}/pilot/competitor-recovery`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://local.test",
              "sec-fetch-site": "same-origin",
            },
            body: JSON.stringify({ operationId }),
          },
        ),
        { params: Promise.resolve({ workspaceId: targetWorkspaceId }) },
      );

    try {
      for (const operationMode of ["same", "different"] as const) {
        const created = await createStorageOnlyWorkspace(
          `Barrier recovery ${operationMode}`,
        );
        const workspace = created.workspace;
        Object.assign(actorState, created.actor);
        const pause = makePausedSource();
        composition.pilot = createPilotRuntime(
          {},
          { "storage.bytes": createCreativePilotStorageOpeningCollector() },
          {},
          undefined,
          pause.source,
        );
        const firstOperationId = randomUUID();
        const secondOperationId =
          operationMode === "same" ? firstOperationId : randomUUID();
        const pending: Promise<unknown>[] = [];
        let firstResponse: Response;
        let secondResponse: Response;
        try {
          const firstResponsePromise = submit(workspace.id, firstOperationId);
          pending.push(firstResponsePromise);
          await pause.waitUntilEntered();
          const firstPid = pause.backendPid();
          expect(firstPid).toBeGreaterThan(0);
          const secondResponsePromise = submit(workspace.id, secondOperationId);
          pending.push(secondResponsePromise);
          const blockedSecond = await waitForBlocker(firstPid);
          expect(blockedSecond.blockers).toContain(firstPid);
          pause.release();
          [firstResponse, secondResponse] = await Promise.all([
            firstResponsePromise,
            secondResponsePromise,
          ]);
        } finally {
          pause.release();
          await Promise.allSettled(pending);
          composition.pilot = originalPilot;
        }
        expect(firstResponse.status).toBe(200);
        expect(secondResponse.status).toBe(
          operationMode === "same" ? 200 : 409,
        );
        const firstBody = (await firstResponse.json()) as {
          data: { delivery: string };
        };
        expect(firstBody.data.delivery).toBe("accepted");
        if (operationMode === "same") {
          const secondBody = (await secondResponse.json()) as {
            data: { delivery: string };
          };
          expect(secondBody.data.delivery).toBe("replayed");
        }
        expect(
          await admin<{ count: number }[]>`
            SELECT count(*)::int AS count FROM billing_pilot_opening_headers
            WHERE workspace_id=${workspace.id}
          `,
        ).toEqual([{ count: 2 }]);
      }

      const writerCreated = await createStorageOnlyWorkspace(
        "Barrier competitor writer",
      );
      const writerWorkspace = writerCreated.workspace;
      Object.assign(actorState, writerCreated.actor);
      const pause = makePausedSource();
      composition.pilot = createPilotRuntime(
        {},
        { "storage.bytes": createCreativePilotStorageOpeningCollector() },
        {},
        undefined,
        pause.source,
      );
      const pendingWriterOperations: Promise<unknown>[] = [];
      let recovered: Response;
      let createdCompetitor: Response;
      try {
        const recoveryPromise = submit(writerWorkspace.id, randomUUID());
        pendingWriterOperations.push(recoveryPromise);
        await pause.waitUntilEntered();
        const recoveryPid = pause.backendPid();
        expect(recoveryPid).toBeGreaterThan(0);
        const createPromise = competitorPost(
          new Request(
            `https://local.test/api/intelligence/workspaces/${writerWorkspace.id}/competitors`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: "https://local.test",
                "sec-fetch-site": "same-origin",
                "idempotency-key": `barrier-writer-${randomUUID()}`,
              },
              body: JSON.stringify({ name: "Created after recovery scan" }),
            },
          ),
          { params: Promise.resolve({ workspaceId: writerWorkspace.id }) },
        );
        pendingWriterOperations.push(createPromise);
        const blockedWriter = await waitForBlocker(recoveryPid);
        expect(blockedWriter.blockers).toContain(recoveryPid);
        pause.release();
        [recovered, createdCompetitor] = await Promise.all([
          recoveryPromise,
          createPromise,
        ]);
      } finally {
        pause.release();
        await Promise.allSettled(pendingWriterOperations);
        composition.pilot = originalPilot;
      }
      expect(recovered.status).toBe(200);
      expect(createdCompetitor.status).toBe(201);
      expect(
        await admin<{ used: string }[]>`
          SELECT used::text AS used FROM billing_pilot_usage
          WHERE workspace_id=${writerWorkspace.id}
            AND meter='intelligence.competitors'
        `,
      ).toEqual([{ used: "1" }]);
      // Fixture-owned owner/revoke writers use the same workspace fence; storage
      // additionally executes the actual admission command. No external operator runs.
      for (const mutation of ["owner", "revoke", "storage"] as const) {
        for (const ordering of ["recovery-first", "mutation-first"] as const) {
          const created = await createStorageOnlyWorkspace(
            `${mutation} ${ordering}`,
          );
          Object.assign(actorState, created.actor);
          const targetId = created.workspace.id;
          const replacementId = randomUUID();
          if (mutation === "owner") {
            await admin`INSERT INTO users(id,clerk_user_id) VALUES(${replacementId},${`replacement-${replacementId}`})`;
            await admin`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${targetId},${replacementId})`;
          }
          const pause = makePausedSource();
          composition.pilot = createPilotRuntime(
            {},
            { "storage.bytes": createCreativePilotStorageOpeningCollector() },
            {},
            undefined,
            pause.source,
          );
          let releaseMutation!: () => void;
          const mutationGate = new Promise<void>((resolve) => {
            releaseMutation = resolve;
          });
          let announceMutation!: () => void;
          const mutationEntered = new Promise<void>((resolve) => {
            announceMutation = resolve;
          });
          let mutationPid = 0;
          const mutate = () =>
            db.transaction(async (tx) => {
              const owner = await requireWorkspaceInTransaction(
                tx,
                created.actor as Actor,
                targetId,
                "owner",
              );
              const session = await tx.execute(
                sql`SELECT pg_backend_pid() AS pid`,
              );
              mutationPid = Number(session[0]?.pid);
              if (mutation === "owner") {
                await tx.execute(
                  sql`UPDATE identity_workspaces SET owner_user_id=${replacementId} WHERE id=${targetId}`,
                );
              } else if (mutation === "revoke") {
                await tx.execute(
                  sql`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${targetId}`,
                );
              } else {
                const mediaId = randomUUID();
                await tx.insert(creativeMedia).values({
                  id: mediaId,
                  workspaceId: targetId,
                  createdBy: owner.actor.userId,
                  objectKey: `creative/private/${targetId}/uploads/${mediaId}`,
                  context: "library",
                  declaredBytes: 12,
                  expiresAt: new Date(Date.now() + 60_000),
                });
                await composition.storageQuota.hold(tx, owner, {
                  workspaceId: targetId,
                  mediaId,
                });
              }
              announceMutation();
              if (ordering === "mutation-first") await mutationGate;
            });
          const pending: Promise<unknown>[] = [];
          let response: Response;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            if (ordering === "recovery-first") {
              const first = submit(targetId, randomUUID());
              pending.push(first);
              await pause.waitUntilEntered();
              const second = mutate();
              pending.push(second);
              expect(
                (await waitForBlocker(pause.backendPid())).blockers,
              ).toContain(pause.backendPid());
              pause.release();
              [response] = await Promise.all([first, second]);
            } else {
              const first = mutate();
              pending.push(first);
              await Promise.race([
                mutationEntered,
                new Promise<never>((_resolve, reject) => {
                  timer = setTimeout(
                    () => reject(new Error("mutation_barrier_timeout")),
                    5000,
                  );
                }),
              ]);
              const second = submit(targetId, randomUUID());
              pending.push(second);
              expect((await waitForBlocker(mutationPid)).blockers).toContain(
                mutationPid,
              );
              pause.release();
              releaseMutation();
              [, response] = await Promise.all([first, second]);
            }
          } finally {
            if (timer) clearTimeout(timer);
            pause.release();
            releaseMutation();
            await Promise.allSettled(pending);
            composition.pilot = originalPilot;
          }
          const accepted =
            ordering === "recovery-first" || mutation === "storage";
          expect(response.status).toBe(
            accepted ? 200 : mutation === "owner" ? 403 : 503,
          );
          const [state] = await admin`
            SELECT (SELECT count(*)::int FROM billing_pilot_opening_headers WHERE workspace_id=${targetId}) AS headers,
              (SELECT opening_meter_sequence::text FROM billing_pilot_usage WHERE workspace_id=${targetId} AND meter='storage.bytes') AS storage_sequence,
              (SELECT held::text FROM billing_pilot_usage WHERE workspace_id=${targetId} AND meter='storage.bytes') AS held`;
          expect(state).toEqual({
            headers: accepted ? 2 : 1,
            storage_sequence: "1",
            held: mutation === "storage" ? "12" : "0",
          });
        }
      }
    } finally {
      composition.pilot = originalPilot;
      Object.assign(actorState, originalActor);
    }
  }, 30000);
});
