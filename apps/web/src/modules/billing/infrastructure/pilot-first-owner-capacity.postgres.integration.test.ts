import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { appendAuditReturningId } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { type AppTx, closeDb, getDb } from "@/lib/db";
import type {
  PilotPreparedOwnerCapacity,
  PilotSealedOwnerCapacityProof,
} from "@/modules/billing/application/pilot-ports";
import { beginPilotEnrollmentInTransaction } from "@/modules/billing/application/pilot-service";
import {
  canonicalJson,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import { withIntelligencePilotOwnerCapacityInTransaction } from "@/modules/billing/infrastructure/pilot-runtime";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { transferOwnershipWithDb } from "@/modules/identity/application/workspaces";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import {
  addPreparedCompetitor,
  requestDigest,
} from "@/modules/intelligence/application/commands";
import type { TrustedWorkspace } from "@/modules/intelligence/application/ports";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "@/modules/intelligence/infrastructure/drizzle-repository";
import { readIntelligencePilotCapacityEvidenceInTransaction } from "@/modules/intelligence/infrastructure/pilot-capacity-evidence";
import {
  capacityUrl,
  openPilotCapacityFixture,
  type PilotCapacityFixture,
} from "./pilot-capacity-native.test-fixture";
import {
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
} from "./pilot-repository";

const actorState = vi.hoisted(() => ({
  userId: "",
  clerkUserId: "pilot-first-owner-native",
  sessionId: "pilot-first-owner-native-session",
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor: async () => actorState }));

const databaseUrl =
  capacityUrl ?? process.env.PILOT_INTELLIGENCE_OWNER_TEST_DATABASE_URL;
const expectedPremigrationFailure =
  process.env.PILOT_EXPECT_PREMIGRATION_ARCHIVE_REJECTION === "1";
const suite = databaseUrl ? describe : describe.skip;
suite("native Intelligence FirstOwner capacity lifecycle", () => {
  const ownerId = randomUUID();
  const successorOwnerId = randomUUID();
  const outsiderId = randomUUID();
  const workspaceId = randomUUID();
  const enrollmentOperation = randomUUID();
  let fixture: PilotCapacityFixture | undefined;
  let admin: ReturnType<typeof postgres>;
  let postCompetitors: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/route").POST;
  let patchCompetitor: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]/route").PATCH;
  let deleteCompetitor: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]/route").DELETE;

  beforeAll(async () => {
    if (!databaseUrl)
      throw new Error("PILOT_INTELLIGENCE_OWNER_TEST_DATABASE_URL_required");
    if (capacityUrl) {
      fixture = await openPilotCapacityFixture(databaseUrl);
      admin = fixture.client;
    } else {
      const target = new URL(databaseUrl);
      if (
        target.hostname !== "127.0.0.1" ||
        target.pathname !== "/test_mvp_capacity_20261105"
      )
        throw new Error("refusing_unapproved_pilot_fixture");
      vi.stubEnv("DATABASE_URL", databaseUrl);
      admin = postgres(databaseUrl, {
        max: 3,
        prepare: false,
        onnotice: () => {},
      });
      const identity =
        await admin`SELECT current_database() AS db,current_user AS role`;
      expect(identity).toEqual([
        { db: "test_mvp_capacity_20261105", role: "backend_test" },
      ]);
    }
    vi.stubEnv("APP_ORIGIN", "https://local.test");
    vi.stubEnv(
      "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
      "native-first-owner-hmac-key-with-32-bytes",
    );
    const manifestPath = resolve(
      process.cwd(),
      "src/modules/intelligence/infrastructure/pilot-capacity-source.json",
    );
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      path: string;
      sha256: string;
    };
    const sourceBytes = await readFile(
      resolve(
        process.cwd(),
        `src/modules/intelligence/infrastructure/${manifest.path.split("/").at(-1)}`,
      ),
    );
    expect(createHash("sha256").update(sourceBytes).digest("hex")).toBe(
      manifest.sha256,
    );
    await admin`INSERT INTO users(id,clerk_user_id) VALUES(${ownerId},${`pilot-first-owner-${ownerId}`}),(${successorOwnerId},${`pilot-first-owner-successor-${successorOwnerId}`}),(${outsiderId},${`pilot-first-owner-outsider-${outsiderId}`})`;
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Native FirstOwner capacity',${ownerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${ownerId}),(${workspaceId},${successorOwnerId})`;
    });
    actorState.userId = ownerId;
    const db = getDb();
    await db.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      await installPilotPolicyInTransaction(appTx);
    });
    const enrollment = await enrollWorkspaceOwnerInFreePilot(
      actorState as Actor,
      workspaceId,
      enrollmentOperation,
    );
    expect(enrollment.meters["intelligence.competitors"]).toMatchObject({
      mutationBindingReady: true,
      remaining: "10",
      totals: { state: "verified", used: "0", held: "0" },
    });
    const route = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/competitors/route"
    );
    postCompetitors = route.POST;
    const itemRoute = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]/route"
    );
    patchCompetitor = itemRoute.PATCH;
    deleteCompetitor = itemRoute.DELETE;
  }, 60000);

  afterAll(async () => {
    if (fixture) await fixture.close();
    else {
      await closeDb();
      if (admin) await admin.end();
    }
    vi.unstubAllEnvs();
  });

  it("creates, edits, archives by the current CAS version, then replays the exact archive", async () => {
    const collectionUrl = `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors`;
    const collectionContext = { params: Promise.resolve({ workspaceId }) };
    actorState.userId = outsiderId;
    const outsiderCreate = await postCompetitors(
      new Request(collectionUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": `outsider-create-${randomUUID()}`,
        },
        body: JSON.stringify({ name: "Outsider competitor" }),
      }),
      collectionContext,
    );
    expect(outsiderCreate.status).toBe(404);
    actorState.userId = ownerId;
    const createKey = `native-create-${randomUUID()}`;
    const create = await postCompetitors(
      new Request(collectionUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": createKey,
        },
        body: JSON.stringify({
          name: "Native capacity competitor",
          website: "https://example.com/",
        }),
      }),
      collectionContext,
    );
    expect(create.status).toBe(201);
    const created = (await create.json()).data as {
      id: string;
      version: number;
    };
    expect(created.version).toBe(1);
    const createReplay = await postCompetitors(
      new Request(collectionUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": createKey,
        },
        body: JSON.stringify({
          name: "Native capacity competitor",
          website: "https://example.com/",
        }),
      }),
      collectionContext,
    );
    expect(createReplay.status, await createReplay.clone().text()).toBe(201);
    expect((await createReplay.json()).data).toMatchObject(created);
    const changedCreateIntent = await postCompetitors(
      new Request(collectionUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": createKey,
        },
        body: JSON.stringify({ name: "Different permanent intent" }),
      }),
      collectionContext,
    );
    expect(
      changedCreateIntent.status,
      await changedCreateIntent.clone().text(),
    ).toBe(409);

    const itemUrl = `${collectionUrl}/${created.id}`;
    const itemContext = {
      params: Promise.resolve({ workspaceId, competitorId: created.id }),
    };
    const edited = await patchCompetitor(
      new Request(itemUrl, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": `native-edit-${randomUUID()}`,
        },
        body: JSON.stringify({ expectedVersion: 1, name: "Edited competitor" }),
      }),
      itemContext,
    );
    expect(edited.status).toBe(200);
    expect((await edited.json()).data.version).toBe(2);

    const duplicateWebsite = await postCompetitors(
      new Request(collectionUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": `duplicate-website-${randomUUID()}`,
        },
        body: JSON.stringify({
          name: "Duplicate website competitor",
          website: "https://example.com",
        }),
      }),
      collectionContext,
    );
    expect(duplicateWebsite.status).toBe(409);
    const [postDuplicate] = await admin`
      SELECT u.used,u.held,
        (SELECT count(*)::int FROM billing_pilot_capacity_request_bindings b WHERE b.workspace_id=${workspaceId} AND b.domain_operation='intelligence.competitor.create' AND b.request_key LIKE 'duplicate-website-%') AS duplicate_bindings
      FROM billing_pilot_usage u WHERE u.workspace_id=${workspaceId} AND u.meter='intelligence.competitors'
    `;
    expect(postDuplicate).toMatchObject({
      used: "1",
      held: "0",
      duplicate_bindings: 0,
    });

    if (!expectedPremigrationFailure) {
      const actorA = actorState as Actor;
      const transfer = await transferOwnershipWithDb(
        getDb(),
        actorA,
        workspaceId,
        successorOwnerId,
        1,
      );
      expect(transfer.ownerUserId).toBe(successorOwnerId);
      const formerOwnerAttempt = await deleteCompetitor(
        new Request(itemUrl, {
          method: "DELETE",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `former-owner-${randomUUID()}`,
          },
          body: JSON.stringify({ expectedVersion: 2 }),
        }),
        itemContext,
      );
      expect(formerOwnerAttempt.status).toBe(403);
      actorState.userId = successorOwnerId;
    }

    const archiveKey = `native-archive-${randomUUID()}`;
    const archived = await deleteCompetitor(
      new Request(itemUrl, {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": archiveKey,
        },
        body: JSON.stringify({ expectedVersion: 2 }),
      }),
      itemContext,
    );
    if (expectedPremigrationFailure) {
      expect(archived.status).toBe(500);
      const [unchanged] = await admin`
        SELECT c.version,c.archived_at,u.used,u.held,
          (SELECT count(*)::int FROM billing_pilot_capacity_effects e WHERE e.workspace_id=${workspaceId} AND e.meter='intelligence.competitors' AND e.effect='archive') AS archive_effects
        FROM intelligence_competitors c
        JOIN billing_pilot_usage u ON u.workspace_id=c.workspace_id AND u.meter='intelligence.competitors'
        WHERE c.workspace_id=${workspaceId} AND c.id=${created.id}
      `;
      expect(unchanged).toMatchObject({
        version: 2,
        archived_at: null,
        used: "1",
        held: "0",
        archive_effects: 0,
      });
      return;
    }
    expect(archived.status, await archived.clone().text()).toBe(200);
    expect((await archived.json()).data).toEqual({
      id: created.id,
      version: 3,
      archived: true,
    });
    const replay = await deleteCompetitor(
      new Request(itemUrl, {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": archiveKey,
        },
        body: JSON.stringify({ expectedVersion: 2 }),
      }),
      itemContext,
    );
    expect(replay.status, await replay.clone().text()).toBe(200);
    expect((await replay.json()).data).toEqual({
      id: created.id,
      version: 3,
      archived: true,
    });
    const [lineage] = await admin`
      SELECT u.used,u.held,
        (SELECT count(*)::int FROM billing_pilot_capacity_effects e WHERE e.workspace_id=${workspaceId} AND e.meter='intelligence.competitors') AS effects,
        (SELECT count(*)::int FROM billing_pilot_capacity_request_bindings b WHERE b.workspace_id=${workspaceId} AND b.resource_id=${created.id} AND b.state='committed') AS bindings,
        (SELECT count(*)::int FROM identity_audit_events a WHERE a.workspace_id=${workspaceId} AND a.target_id=${created.id} AND a.action IN ('intelligence.competitor.created','intelligence.competitor.archived')) AS transition_audits,
        (SELECT count(*)::int FROM billing_pilot_capacity_effects e JOIN billing_pilot_resource_allocations a ON a.id=e.allocation_id AND a.workspace_id=e.workspace_id WHERE e.workspace_id=${workspaceId} AND a.resource_id=${created.id} AND e.effect='create' AND e.actor_id=${ownerId}) AS creator_effects,
        (SELECT count(*)::int FROM billing_pilot_capacity_effects e JOIN billing_pilot_resource_allocations a ON a.id=e.allocation_id AND a.workspace_id=e.workspace_id WHERE e.workspace_id=${workspaceId} AND a.resource_id=${created.id} AND e.effect='archive' AND e.actor_id=${successorOwnerId}) AS successor_archive_effects
      FROM billing_pilot_usage u
      WHERE u.workspace_id=${workspaceId} AND u.meter='intelligence.competitors'
    `;
    expect(lineage).toMatchObject({
      used: "0",
      held: "0",
      effects: 2,
      bindings: 2,
      transition_audits: 2,
      creator_effects: 1,
      successor_archive_effects: 1,
    });

    const admitted: Array<{ id: string; version: number }> = [];
    for (let index = 0; index < 9; index += 1) {
      const response = await postCompetitors(
        new Request(collectionUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `capacity-create-${randomUUID()}`,
          },
          body: JSON.stringify({ name: `Capacity competitor ${index}` }),
        }),
        collectionContext,
      );
      expect(response.status).toBe(201);
      admitted.push(
        (await response.json()).data as { id: string; version: number },
      );
    }
    const concurrentCreates = await Promise.all(
      ["Concurrent final slot A", "Concurrent final slot B"].map((name) =>
        postCompetitors(
          new Request(collectionUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://local.test",
              "sec-fetch-site": "same-origin",
              "idempotency-key": `capacity-race-${randomUUID()}`,
            },
            body: JSON.stringify({ name }),
          }),
          collectionContext,
        ),
      ),
    );
    expect(concurrentCreates.map((response) => response.status).sort()).toEqual(
      [201, 503],
    );
    const admittedRaceResponse = concurrentCreates.find(
      (response) => response.status === 201,
    );
    expect(admittedRaceResponse).toBeDefined();
    if (!admittedRaceResponse)
      throw new Error("expected_one_concurrent_admission");
    admitted.push(
      (await admittedRaceResponse.json()).data as {
        id: string;
        version: number;
      },
    );
    const [full] = await admin`
      SELECT used,held FROM billing_pilot_usage
      WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors'
    `;
    expect(full).toMatchObject({ used: "10", held: "0" });
    const freed = admitted[0];
    if (!freed) throw new Error("expected_capacity_fixture_competitor");
    const release = await deleteCompetitor(
      new Request(`${collectionUrl}/${freed.id}`, {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": `capacity-release-${randomUUID()}`,
        },
        body: JSON.stringify({ expectedVersion: freed.version }),
      }),
      { params: Promise.resolve({ workspaceId, competitorId: freed.id }) },
    );
    expect(release.status).toBe(200);
    const refill = await postCompetitors(
      new Request(collectionUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": `capacity-refill-${randomUUID()}`,
        },
        body: JSON.stringify({ name: "Refilled competitor slot" }),
      }),
      collectionContext,
    );
    expect(refill.status).toBe(201);
    const [refilled] = await admin`
      SELECT used,held FROM billing_pilot_usage
      WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors'
    `;
    expect(refilled).toMatchObject({ used: "10", held: "0" });
  });

  it("maps an absent pilot grant to 503 at the actual create route before writes", async () => {
    const unconfiguredOwnerId = randomUUID();
    const unconfiguredWorkspaceId = randomUUID();
    await admin`INSERT INTO users(id,clerk_user_id) VALUES(${unconfiguredOwnerId},${`pilot-unconfigured-${unconfiguredOwnerId}`})`;
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${unconfiguredWorkspaceId},'Unconfigured pilot',${unconfiguredOwnerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${unconfiguredWorkspaceId},${unconfiguredOwnerId})`;
    });
    actorState.userId = unconfiguredOwnerId;
    const response = await postCompetitors(
      new Request(
        `https://local.test/api/intelligence/workspaces/${unconfiguredWorkspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `unconfigured-${randomUUID()}`,
          },
          body: JSON.stringify({ name: "Must not be written" }),
        },
      ),
      { params: Promise.resolve({ workspaceId: unconfiguredWorkspaceId }) },
    );
    expect(response.status, await response.clone().text()).toBe(503);
    expect(
      await admin`SELECT count(*)::int AS count FROM intelligence_competitors WHERE workspace_id=${unconfiguredWorkspaceId}`,
    ).toEqual([{ count: 0 }]);
  });

  it("keeps an actual storage-only legacy enrollment unavailable at the competitor create route", async () => {
    const legacyOwnerId = randomUUID();
    const legacyWorkspaceId = randomUUID();
    const enrollmentOperationId = randomUUID();
    await admin`INSERT INTO users(id,clerk_user_id) VALUES(${legacyOwnerId},${`pilot-storage-only-${legacyOwnerId}`})`;
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${legacyWorkspaceId},'Storage-only legacy grant',${legacyOwnerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${legacyWorkspaceId},${legacyOwnerId})`;
    });
    actorState.userId = legacyOwnerId;
    const actor = actorState as Actor;
    const db = getDb();
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const enrollmentLock = await beginPilotEnrollmentInTransaction(
        appTx,
        actor,
      );
      const owner = await requireWorkspaceInTransaction(
        appTx,
        actor,
        legacyWorkspaceId,
        "owner",
      );
      await recordPilotOwnerEnrollmentIntentInTransaction(
        appTx,
        actor,
        legacyWorkspaceId,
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
    const [opening] = await admin`
      SELECT totals_state FROM billing_pilot_usage WHERE workspace_id=${legacyWorkspaceId} AND meter='intelligence.competitors'
    `;
    expect(opening?.totals_state).toBe("unavailable");
    const response = await postCompetitors(
      new Request(
        `https://local.test/api/intelligence/workspaces/${legacyWorkspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `legacy-unavailable-${randomUUID()}`,
          },
          body: JSON.stringify({ name: "Unavailable legacy competitor" }),
        },
      ),
      { params: Promise.resolve({ workspaceId: legacyWorkspaceId }) },
    );
    expect(response.status, await response.clone().text()).toBe(503);
    expect(
      await admin`SELECT count(*)::int AS count FROM intelligence_competitors WHERE workspace_id=${legacyWorkspaceId}`,
    ).toEqual([{ count: 0 }]);
  });

  it("keeps a raw expired committed Intelligence receipt unavailable instead of recycling its key", async () => {
    const receiptWorkspaceId = randomUUID();
    const receiptEnrollmentId = randomUUID();
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${receiptWorkspaceId},'Expired receipt pilot',${ownerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${receiptWorkspaceId},${ownerId})`;
    });
    actorState.userId = ownerId;
    const enrollment = await enrollWorkspaceOwnerInFreePilot(
      actorState as Actor,
      receiptWorkspaceId,
      receiptEnrollmentId,
    );
    expect(
      enrollment.meters["intelligence.competitors"].mutationBindingReady,
    ).toBe(true);
    const key = `expired-raw-${randomUUID()}`;
    const originalId = randomUUID();
    await admin`
      INSERT INTO intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at)
      VALUES(${receiptWorkspaceId},${ownerId},'competitor.create',${key},${"a".repeat(64)},'committed',jsonb_build_object('id',${originalId}::text,'version',1,'outcome','created'),now()-interval '1 minute')
    `;
    const response = await postCompetitors(
      new Request(
        `https://local.test/api/intelligence/workspaces/${receiptWorkspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": key,
          },
          body: JSON.stringify({ name: "Must not recycle expired receipt" }),
        },
      ),
      { params: Promise.resolve({ workspaceId: receiptWorkspaceId }) },
    );
    expect(response.status, await response.clone().text()).toBe(503);
    expect(
      await admin`SELECT state,result->>'id' as id,expires_at < clock_timestamp() as expired
        FROM intelligence_mutation_receipts
        WHERE workspace_id=${receiptWorkspaceId} AND actor_id=${ownerId} AND operation='competitor.create' AND key=${key}`,
    ).toEqual([{ state: "committed", id: originalId, expired: true }]);
    expect(
      await admin`SELECT count(*)::int AS count FROM intelligence_competitors WHERE workspace_id=${receiptWorkspaceId}`,
    ).toEqual([{ count: 0 }]);
    expect(
      await admin`SELECT count(*)::int AS count FROM billing_pilot_capacity_request_bindings WHERE workspace_id=${receiptWorkspaceId} AND request_key=${key}`,
    ).toEqual([{ count: 0 }]);
  });

  it("commits one permanent scrubbed tombstone before returning 409 for both original and changed input", async () => {
    const [currentOwner] = await admin<{ owner_user_id: string }[]>`
      SELECT owner_user_id FROM identity_workspaces WHERE id=${workspaceId}
    `;
    if (!currentOwner) throw new Error("workspace_owner_missing_in_fixture");
    const currentOwnerId = currentOwner.owner_user_id;
    actorState.userId = currentOwnerId;
    const key = `legacy-scrubbed-${randomUUID()}`;
    await admin`
      INSERT INTO intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at)
      VALUES(${workspaceId},${currentOwnerId},'competitor.create',${key},NULL,'scrubbed',NULL,now()-interval '1 day')
    `;
    const send = (name: string) =>
      postCompetitors(
        new Request(
          `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://local.test",
              "sec-fetch-site": "same-origin",
              "idempotency-key": key,
            },
            body: JSON.stringify({ name }),
          },
        ),
        { params: Promise.resolve({ workspaceId }) },
      );
    const first = await send("Original scrubbed body");
    expect(first.status, await first.clone().text()).toBe(409);
    const afterFirst = await admin`
      SELECT b.id,b.state,b.request_digest,b.allocation_id,b.effect_id,
        (SELECT count(*)::int FROM identity_audit_events a WHERE a.workspace_id=b.workspace_id AND a.action='billing.pilot.request_blocked' AND a.target_id=b.id::text) AS blocked_audits
      FROM billing_pilot_capacity_request_bindings b
      WHERE b.workspace_id=${workspaceId} AND b.actor_id=${currentOwnerId} AND b.domain_operation='intelligence.competitor.create' AND b.request_key=${key}
    `;
    expect(afterFirst).toHaveLength(1);
    const firstBinding = afterFirst[0];
    if (!firstBinding)
      throw new Error("scrubbed_tombstone_missing_after_first_request");
    expect(firstBinding).toMatchObject({
      state: "scrubbed",
      request_digest: null,
      allocation_id: null,
      effect_id: null,
      blocked_audits: 1,
    });
    const replay = await send("Changed scrubbed body");
    expect(replay.status, await replay.clone().text()).toBe(409);
    const afterReplay = await admin`
      SELECT count(*)::int AS bindings,
        (SELECT count(*)::int FROM identity_audit_events a WHERE a.workspace_id=${workspaceId} AND a.action='billing.pilot.request_blocked' AND a.target_id=${firstBinding.id}) AS blocked_audits
      FROM billing_pilot_capacity_request_bindings b
      WHERE b.workspace_id=${workspaceId} AND b.actor_id=${currentOwnerId} AND b.domain_operation='intelligence.competitor.create' AND b.request_key=${key}
    `;
    expect(afterReplay[0]?.bindings).toBe(1);
    expect(afterReplay[0]?.blocked_audits).toBe(1);
  });

  it("opens actual active and archived competitor rows, then releases the active opening allocation through archive", async () => {
    const openingOwnerId = randomUUID();
    const openingWorkspaceId = randomUUID();
    const activeCompetitorId = randomUUID();
    const archivedCompetitorId = randomUUID();
    await admin`INSERT INTO users(id,clerk_user_id) VALUES(${openingOwnerId},${`pilot-opening-${openingOwnerId}`})`;
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${openingWorkspaceId},'Nonempty opening inventory',${openingOwnerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${openingWorkspaceId},${openingOwnerId})`;
      await tx`INSERT INTO intelligence_competitors(id,workspace_id,name,version) VALUES(${activeCompetitorId},${openingWorkspaceId},'Opening active competitor',3)`;
      await tx`INSERT INTO intelligence_competitors(id,workspace_id,name,version,archived_at) VALUES(${archivedCompetitorId},${openingWorkspaceId},'Opening archived competitor',4,now()-interval '1 day')`;
    });
    actorState.userId = openingOwnerId;
    const enrolled = await enrollWorkspaceOwnerInFreePilot(
      actorState as Actor,
      openingWorkspaceId,
      randomUUID(),
    );
    expect(enrolled.meters["intelligence.competitors"]).toMatchObject({
      mutationBindingReady: true,
      remaining: "9",
      totals: { state: "verified", used: "1", held: "0" },
    });
    const archived = await deleteCompetitor(
      new Request(
        `https://local.test/api/intelligence/workspaces/${openingWorkspaceId}/competitors/${activeCompetitorId}`,
        {
          method: "DELETE",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `opening-archive-${randomUUID()}`,
          },
          body: JSON.stringify({ expectedVersion: 3 }),
        },
      ),
      {
        params: Promise.resolve({
          workspaceId: openingWorkspaceId,
          competitorId: activeCompetitorId,
        }),
      },
    );
    expect(archived.status, await archived.clone().text()).toBe(200);
    expect((await archived.json()).data).toEqual({
      id: activeCompetitorId,
      version: 4,
      archived: true,
    });
    const [capacity] = await admin`
      SELECT u.used,u.held,
        (SELECT count(*)::int FROM billing_pilot_capacity_effects e JOIN billing_pilot_resource_allocations a ON a.id=e.allocation_id AND a.workspace_id=e.workspace_id WHERE e.workspace_id=${openingWorkspaceId} AND a.resource_id=${activeCompetitorId} AND e.effect='archive') AS archive_effects,
        (SELECT count(*)::int FROM billing_pilot_resource_allocations a WHERE a.workspace_id=${openingWorkspaceId} AND a.resource_id=${archivedCompetitorId}) AS archived_allocations
      FROM billing_pilot_usage u WHERE u.workspace_id=${openingWorkspaceId} AND u.meter='intelligence.competitors'
    `;
    expect(capacity).toMatchObject({
      used: "0",
      held: "0",
      archive_effects: 1,
      archived_allocations: 0,
    });
  });

  it("serializes two same-key route calls only after both backend transactions reach the owner fence", async () => {
    const concurrentOwnerId = randomUUID();
    const concurrentWorkspaceId = randomUUID();
    await admin`INSERT INTO users(id,clerk_user_id) VALUES(${concurrentOwnerId},${`pilot-concurrent-${concurrentOwnerId}`})`;
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${concurrentWorkspaceId},'Deterministic concurrent requests',${concurrentOwnerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${concurrentWorkspaceId},${concurrentOwnerId})`;
    });
    actorState.userId = concurrentOwnerId;
    const enrolled = await enrollWorkspaceOwnerInFreePilot(
      actorState as Actor,
      concurrentWorkspaceId,
      randomUUID(),
    );
    expect(
      enrolled.meters["intelligence.competitors"].mutationBindingReady,
    ).toBe(true);

    let signalLocked!: () => void;
    const lockAcquired = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });
    let releaseFence!: () => void;
    const fence = new Promise<void>((resolve) => {
      releaseFence = resolve;
    });
    const blocker = admin.begin(async (tx) => {
      await tx`SELECT id FROM identity_workspaces WHERE id=${concurrentWorkspaceId} FOR UPDATE`;
      signalLocked();
      await fence;
    });
    await lockAcquired;

    const key = `same-key-${randomUUID()}`;
    const send = () =>
      postCompetitors(
        new Request(
          `https://local.test/api/intelligence/workspaces/${concurrentWorkspaceId}/competitors`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://local.test",
              "sec-fetch-site": "same-origin",
              "idempotency-key": key,
            },
            body: JSON.stringify({
              name: "Single result despite two submissions",
            }),
          },
        ),
        { params: Promise.resolve({ workspaceId: concurrentWorkspaceId }) },
      );
    const requests = [send(), send()];
    let blocked: { pid: number; query: string }[] = [];
    try {
      const deadline = Date.now() + 5000;
      do {
        blocked = await admin<{ pid: number; query: string }[]>`
          SELECT pid,query FROM pg_stat_activity
          WHERE datname=current_database() AND usename=current_user
            AND wait_event_type='Lock' AND query ILIKE '%identity_workspaces%'
            AND (${!fixture}::boolean OR application_name=${fixture?.namespace ?? ""})
            AND pid<>pg_backend_pid()
          ORDER BY pid
        `;
        if (blocked.length >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      } while (Date.now() < deadline);
    } finally {
      releaseFence();
      await blocker;
    }
    expect(blocked.length).toBeGreaterThanOrEqual(2);
    expect(new Set(blocked.map((row) => row.pid)).size).toBeGreaterThanOrEqual(
      2,
    );
    const responses = await Promise.all(requests);
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    const payloads = await Promise.all(
      responses.map((response) => response.json()),
    );
    expect(payloads[0].data.id).toBe(payloads[1].data.id);
    const [lineage] = await admin`
      SELECT u.used,u.held,
        (SELECT count(*)::int FROM intelligence_competitors WHERE workspace_id=${concurrentWorkspaceId}) AS competitors,
        (SELECT count(*)::int FROM billing_pilot_capacity_request_bindings WHERE workspace_id=${concurrentWorkspaceId} AND request_key=${key}) AS bindings,
        (SELECT count(*)::int FROM intelligence_mutation_receipts WHERE workspace_id=${concurrentWorkspaceId} AND key=${key}) AS receipts
      FROM billing_pilot_usage u WHERE u.workspace_id=${concurrentWorkspaceId} AND u.meter='intelligence.competitors'
    `;
    expect(lineage).toMatchObject({
      used: "1",
      held: "0",
      competitors: 1,
      bindings: 1,
      receipts: 1,
    });
  });

  async function contestedCapacity(opening: 9 | 10) {
    const contestedOwnerId = randomUUID();
    const contestedWorkspaceId = randomUUID();
    const archivedResourceId = randomUUID();
    await admin`INSERT INTO users(id,clerk_user_id) VALUES(${contestedOwnerId},${`pilot-archive-create-${contestedOwnerId}`})`;
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${contestedWorkspaceId},'Archive/create boundary',${contestedOwnerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${contestedWorkspaceId},${contestedOwnerId})`;
      for (let index = 0; index < opening; index += 1) {
        await tx`INSERT INTO intelligence_competitors(id,workspace_id,name,version) VALUES(${index === 0 ? archivedResourceId : randomUUID()},${contestedWorkspaceId},${`Contested opening competitor ${index}`},1)`;
      }
    });
    actorState.userId = contestedOwnerId;
    const enrolled = await enrollWorkspaceOwnerInFreePilot(
      actorState as Actor,
      contestedWorkspaceId,
      randomUUID(),
    );
    expect(enrolled.meters["intelligence.competitors"]).toMatchObject({
      remaining: String(10 - opening),
      totals: { state: "verified", used: String(opening), held: "0" },
    });

    const archiveKey = `contested-archive-${randomUUID()}`;
    const createKey = `contested-create-${randomUUID()}`;
    const archive = () =>
      deleteCompetitor(
        new Request(
          `https://local.test/api/intelligence/workspaces/${contestedWorkspaceId}/competitors/${archivedResourceId}`,
          {
            method: "DELETE",
            headers: {
              "content-type": "application/json",
              origin: "https://local.test",
              "sec-fetch-site": "same-origin",
              "idempotency-key": archiveKey,
            },
            body: JSON.stringify({ expectedVersion: 1 }),
          },
        ),
        {
          params: Promise.resolve({
            workspaceId: contestedWorkspaceId,
            competitorId: archivedResourceId,
          }),
        },
      );
    const create = () =>
      postCompetitors(
        new Request(
          `https://local.test/api/intelligence/workspaces/${contestedWorkspaceId}/competitors`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://local.test",
              "sec-fetch-site": "same-origin",
              "idempotency-key": createKey,
            },
            body: JSON.stringify({ name: "Concurrent capacity refill" }),
          },
        ),
        { params: Promise.resolve({ workspaceId: contestedWorkspaceId }) },
      );
    return { contestedWorkspaceId, archive, create };
  }

  it.each(["create", "archive"] as const)(
    "keeps competitor usage monotonic when an older %s transaction acquires the owner lock last",
    async (older) => {
      const opening = older === "create" ? 10 : 9;
      const race = await contestedCapacity(opening);
      const [initial] = await admin`
        SELECT version::int FROM billing_pilot_usage
        WHERE workspace_id=${race.contestedWorkspaceId} AND meter='intelligence.competitors'`;
      const db = getDb();
      const transaction = db.transaction.bind(db);
      const later = older === "create" ? "archive" : "create";
      const statuses = { create: 0, archive: 0 };
      let overtaken = false;
      let newerTimestamp = "";
      // Start the real outer transaction, then let the other route commit on
      // a second connection before the older request enters its owner fence.
      const order = vi
        .spyOn(db, "transaction")
        .mockImplementationOnce((run, config) =>
          transaction(async (tx) => {
            statuses[later] = (await race[later]()).status;
            const [usage] = await tx.execute(sql`
              SELECT updated_at > transaction_timestamp() AS newer, updated_at::text AS stamp
              FROM billing_pilot_usage WHERE workspace_id=${race.contestedWorkspaceId}
                AND meter='intelligence.competitors'`);
            overtaken = usage.newer === true;
            newerTimestamp = String(usage.stamp);
            return run(tx);
          }, config),
        );
      try {
        statuses[older] = (await race[older]()).status;
      } finally {
        order.mockRestore();
      }
      expect(overtaken).toBe(true);
      expect(statuses).toEqual({ create: 201, archive: 200 });
      expect((await race.create()).status).toBe(201);
      expect((await race.archive()).status).toBe(200);
      const [usage] = await admin`
        SELECT used, held, version::int, updated_at >= ${newerTimestamp}::timestamptz AS monotonic,
          (SELECT count(*)::int FROM intelligence_competitors WHERE workspace_id=u.workspace_id AND archived_at IS NULL) AS active,
          (SELECT count(*)::int FROM billing_pilot_capacity_effects WHERE workspace_id=u.workspace_id AND effect='create') AS creates,
          (SELECT count(*)::int FROM billing_pilot_capacity_effects WHERE workspace_id=u.workspace_id AND effect='archive') AS archives
        FROM billing_pilot_usage u WHERE workspace_id=${race.contestedWorkspaceId}
          AND meter='intelligence.competitors'`;
      expect(usage).toMatchObject({
        used: String(opening),
        held: "0",
        active: opening,
        monotonic: true,
        version: initial.version + 3, // One hold, one capture and one release, including replays.
        creates: 1,
        archives: 1,
      });
    },
  );

  it("serializes archive and create at full opening capacity without over-admitting", async () => {
    const race = await contestedCapacity(10);
    const { contestedWorkspaceId } = race;
    let signalLocked!: () => void;
    const lockAcquired = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });
    let releaseFence!: () => void;
    const fence = new Promise<void>((resolve) => {
      releaseFence = resolve;
    });
    const blocker = admin.begin(async (tx) => {
      await tx`SELECT id FROM identity_workspaces WHERE id=${contestedWorkspaceId} FOR UPDATE`;
      signalLocked();
      await fence;
    });
    await lockAcquired;
    const archive = race.archive();
    const create = race.create();
    let blocked: { pid: number; query: string }[] = [];
    try {
      const deadline = Date.now() + 5000;
      do {
        blocked = await admin<{ pid: number; query: string }[]>`
          SELECT pid,query FROM pg_stat_activity
          WHERE datname=current_database() AND usename=current_user
            AND wait_event_type='Lock' AND query ILIKE '%identity_workspaces%'
            AND (${!fixture}::boolean OR application_name=${fixture?.namespace ?? ""})
            AND pid<>pg_backend_pid()
          ORDER BY pid
        `;
        if (blocked.length >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      } while (Date.now() < deadline);
    } finally {
      releaseFence();
      await blocker;
    }
    expect(new Set(blocked.map((row) => row.pid)).size).toBeGreaterThanOrEqual(
      2,
    );
    const [archiveResponse, createResponse] = await Promise.all([
      archive,
      create,
    ]);
    expect(archiveResponse.status, await archiveResponse.clone().text()).toBe(
      200,
    );
    expect([201, 503]).toContain(createResponse.status);
    const [capacity] = await admin`
      SELECT u.used,u.held,
        (SELECT count(*)::int FROM intelligence_competitors WHERE workspace_id=${contestedWorkspaceId} AND archived_at IS NULL) AS active_resources,
        (SELECT count(*)::int FROM billing_pilot_capacity_effects e WHERE e.workspace_id=${contestedWorkspaceId} AND e.meter='intelligence.competitors' AND e.effect='archive') AS archive_effects,
        (SELECT count(*)::int FROM billing_pilot_capacity_effects e WHERE e.workspace_id=${contestedWorkspaceId} AND e.meter='intelligence.competitors' AND e.effect='create') AS create_effects
      FROM billing_pilot_usage u WHERE u.workspace_id=${contestedWorkspaceId} AND u.meter='intelligence.competitors'
    `;
    expect(capacity?.held).toBe("0");
    expect(capacity?.used).toBe(createResponse.status === 201 ? "10" : "9");
    expect(capacity?.active_resources).toBe(Number(capacity?.used));
    expect(capacity?.archive_effects).toBe(1);
    expect(capacity?.create_effects).toBe(
      createResponse.status === 201 ? 1 : 0,
    );
  });

  it("rejects a forged proof and a prepared handle retained after its real transaction scope closes", async () => {
    const capabilityOwnerId = randomUUID();
    const capabilityWorkspaceId = randomUUID();
    await admin`INSERT INTO users(id,clerk_user_id) VALUES(${capabilityOwnerId},${`pilot-capability-${capabilityOwnerId}`})`;
    await admin.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${capabilityWorkspaceId},'Capability misuse checks',${capabilityOwnerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${capabilityWorkspaceId},${capabilityOwnerId})`;
    });
    actorState.userId = capabilityOwnerId;
    const enrollment = await enrollWorkspaceOwnerInFreePilot(
      actorState as Actor,
      capabilityWorkspaceId,
      randomUUID(),
    );
    expect(
      enrollment.meters["intelligence.competitors"].mutationBindingReady,
    ).toBe(true);
    const db = getDb();
    const secret = "native-first-owner-hmac-key-with-32-bytes";
    const key = `capability-${randomUUID()}`;
    const digest = requestDigest({ name: "Capability test" }, secret);
    const canonicalIntent = canonicalJson({
      protocol: "intelligence-pilot-owner-v1",
      domainOperation: "intelligence.competitor.create",
      requestDigest: digest,
    });
    let retained: PilotPreparedOwnerCapacity | null = null;
    await expect(
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const current = await requireWorkspaceInTransaction(
          appTx,
          actorState as Actor,
          capabilityWorkspaceId,
          "owner",
        );
        await withIntelligencePilotOwnerCapacityInTransaction(
          appTx,
          current,
          async (ports) => {
            const preparation = await ports.prepareOwnerCapacityInTransaction(
              appTx,
              current,
              {
                domainOperation: "intelligence.competitor.create",
                requestKey: key,
                canonicalIntent,
              },
            );
            expect(preparation.state).toBe("prepared");
            if (preparation.state !== "prepared")
              throw new Error("expected_prepared_owner_capacity");
            retained = preparation.prepared;
            const copied = Object.freeze({
              ...preparation.prepared,
            }) as PilotPreparedOwnerCapacity;
            expect(() =>
              ports.inspectPreparedOwnerCapacityInTransaction(
                appTx,
                current,
                copied,
              ),
            ).toThrow();
            await expect(
              ports.commitPilotOwnerCapacityInTransaction(
                appTx,
                current,
                preparation.prepared,
                Object.freeze({}) as PilotSealedOwnerCapacityProof,
              ),
            ).rejects.toThrow();
          },
        );
        throw new Error("rollback_capability_reservation");
      }),
    ).rejects.toThrow("rollback_capability_reservation");
    expect(retained).not.toBeNull();
    if (!retained) throw new Error("prepared_handle_was_not_captured");
    const retainedPrepared = retained;
    await expect(
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const current = await requireWorkspaceInTransaction(
          appTx,
          actorState as Actor,
          capabilityWorkspaceId,
          "owner",
        );
        await withIntelligencePilotOwnerCapacityInTransaction(
          appTx,
          current,
          async (ports) => {
            await ports.commitPilotOwnerCapacityInTransaction(
              appTx,
              current,
              retainedPrepared,
              Object.freeze({}) as PilotSealedOwnerCapacityProof,
            );
          },
        );
      }),
    ).rejects.toThrow();
    const [state] = await admin`
      SELECT u.used,u.held,
        (SELECT count(*)::int FROM billing_pilot_reservations r WHERE r.workspace_id=${capabilityWorkspaceId}) AS reservations,
        (SELECT count(*)::int FROM intelligence_competitors c WHERE c.workspace_id=${capabilityWorkspaceId}) AS competitors
      FROM billing_pilot_usage u WHERE u.workspace_id=${capabilityWorkspaceId} AND u.meter='intelligence.competitors'
    `;
    expect(state).toMatchObject({
      used: "0",
      held: "0",
      reservations: 0,
      competitors: 0,
    });

    const created = await postCompetitors(
      new Request(
        `https://local.test/api/intelligence/workspaces/${capabilityWorkspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": `audit-proof-create-${randomUUID()}`,
          },
          body: JSON.stringify({ name: "Actual audit-bound competitor" }),
        },
      ),
      { params: Promise.resolve({ workspaceId: capabilityWorkspaceId }) },
    );
    expect(created.status, await created.clone().text()).toBe(201);
    const { id: createdCompetitorId } = (await created.json()).data as {
      id: string;
    };
    const archiveKey = `wrong-audit-${randomUUID()}`;
    const archiveDigest = requestDigest(
      { competitorId: createdCompetitorId, expectedVersion: 1 },
      secret,
    );
    const archiveIntent = canonicalJson({
      protocol: "intelligence-pilot-owner-v1",
      domainOperation: "intelligence.competitor.archive",
      requestDigest: archiveDigest,
      resourceId: createdCompetitorId,
      expectedResourceVersion: 1,
    });
    await expect(
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const current = await requireWorkspaceInTransaction(
          appTx,
          actorState as Actor,
          capabilityWorkspaceId,
          "owner",
        );
        await withIntelligencePilotOwnerCapacityInTransaction(
          appTx,
          current,
          async (ports) => {
            const preparation = await ports.prepareOwnerCapacityInTransaction(
              appTx,
              current,
              {
                domainOperation: "intelligence.competitor.archive",
                requestKey: archiveKey,
                canonicalIntent: archiveIntent,
              },
            );
            expect(preparation.state).toBe("prepared");
            if (preparation.state !== "prepared")
              throw new Error("expected_archive_prepared");
            const view = ports.inspectPreparedOwnerCapacityInTransaction(
              appTx,
              current,
              preparation.prepared,
            );
            await appTx.execute(sql`
              UPDATE intelligence_competitors SET archived_at=now(),version=version+1,updated_at=now()
              WHERE workspace_id=${capabilityWorkspaceId}::uuid AND id=${createdCompetitorId}::uuid AND version=1
            `);
            const actualAuditId = await appendAuditReturningId(appTx, {
              workspaceId: capabilityWorkspaceId as never,
              actorUserId: capabilityOwnerId as never,
              actorKind: "user",
              action: "intelligence.competitor.archived",
              targetType: "competitor",
              targetId: createdCompetitorId,
              metadata: { outcome: "archived" },
            });
            await appTx.execute(sql`
              INSERT INTO intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at)
              VALUES(${capabilityWorkspaceId}::uuid,${capabilityOwnerId}::uuid,'competitor.archive',${archiveKey},${archiveDigest},'committed',${JSON.stringify({ id: createdCompetitorId, version: 2, outcome: "archived" })}::jsonb,now()+interval '1 day')
            `);
            const evidence =
              await readIntelligencePilotCapacityEvidenceInTransaction(
                appTx,
                current,
                view,
              );
            await expect(
              ports.verifyPreparedOwnerCapacityInTransaction(
                appTx,
                current,
                preparation.prepared,
                { ...evidence, currentResourceVersion: 3 },
                actualAuditId,
              ),
            ).rejects.toThrow();
            await expect(
              ports.verifyPreparedOwnerCapacityInTransaction(
                appTx,
                current,
                preparation.prepared,
                evidence,
                randomUUID(),
              ),
            ).rejects.toThrow();
          },
        );
        throw new Error("rollback_wrong_audit_fixture");
      }),
    ).rejects.toThrow("rollback_wrong_audit_fixture");
    const [unarchived] = await admin`
      SELECT c.version,c.archived_at,u.used,u.held,
        (SELECT count(*)::int FROM intelligence_mutation_receipts r WHERE r.workspace_id=${capabilityWorkspaceId} AND r.key=${archiveKey}) AS archive_receipts
      FROM intelligence_competitors c JOIN billing_pilot_usage u ON u.workspace_id=c.workspace_id AND u.meter='intelligence.competitors'
      WHERE c.workspace_id=${capabilityWorkspaceId} AND c.id=${createdCompetitorId}
    `;
    expect(unarchived).toMatchObject({
      version: 1,
      archived_at: null,
      used: "1",
      held: "0",
      archive_receipts: 0,
    });

    const consumedKey = `consumed-proof-${randomUUID()}`;
    const consumedDigest = requestDigest(
      { name: "Consumed proof competitor" },
      secret,
    );
    const consumedIntent = canonicalJson({
      protocol: "intelligence-pilot-owner-v1",
      domainOperation: "intelligence.competitor.create",
      requestDigest: consumedDigest,
    });
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const executor = appTx as unknown as AppTxExecutor;
      const current = await requireWorkspaceInTransaction(
        appTx,
        actorState as Actor,
        capabilityWorkspaceId,
        "owner",
      );
      await withIntelligencePilotOwnerCapacityInTransaction(
        appTx,
        current,
        async (ports) => {
          const preparation = await ports.prepareOwnerCapacityInTransaction(
            appTx,
            current,
            {
              domainOperation: "intelligence.competitor.create",
              requestKey: consumedKey,
              canonicalIntent: consumedIntent,
            },
          );
          expect(preparation.state).toBe("prepared");
          if (preparation.state !== "prepared")
            throw new Error("expected_consumed_proof_preparation");
          const view = ports.inspectPreparedOwnerCapacityInTransaction(
            appTx,
            current,
            preparation.prepared,
          );
          const repositoryBase = new IntelligenceRepository(
            async (_workspaceId, run) => run(executor),
          );
          const repository = Object.assign(
            Object.create(repositoryBase) as IntelligenceRepository,
            {
              lockWorkspace: (workspaceId: string) =>
                repositoryBase.lockWorkspace(workspaceId, executor),
              listCompetitors: (workspaceId: string) =>
                repositoryBase.listCompetitors(workspaceId, executor),
              insertCompetitor: (
                workspaceId: string,
                row: Parameters<IntelligenceRepository["insertCompetitor"]>[1],
              ) => repositoryBase.insertCompetitor(workspaceId, row, executor),
            },
          );
          const domainRow = await addPreparedCompetitor(
            repository,
            {
              workspaceId: current.workspaceId,
              userId: capabilityOwnerId,
              role: "owner",
            } as TrustedWorkspace,
            { name: "Consumed proof competitor" },
            view.resourceId,
          );
          const auditId = await appendAuditReturningId(appTx, {
            workspaceId: capabilityWorkspaceId as never,
            actorUserId: capabilityOwnerId as never,
            actorKind: "user",
            action: "intelligence.competitor.created",
            targetType: "competitor",
            targetId: domainRow.id,
            metadata: { outcome: "created" },
          });
          await repository.saveReceipt(executor, {
            workspaceId: capabilityWorkspaceId,
            actorId: capabilityOwnerId,
            operation: "competitor.create",
            key: consumedKey,
            digest: consumedDigest,
            state: "committed",
            result: { id: domainRow.id, version: 1, outcome: "created" },
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          });
          const evidence =
            await readIntelligencePilotCapacityEvidenceInTransaction(
              appTx,
              current,
              view,
            );
          const proof = await ports.verifyPreparedOwnerCapacityInTransaction(
            appTx,
            current,
            preparation.prepared,
            evidence,
            auditId,
          );
          const copiedProof = Object.freeze({
            ...proof,
          }) as PilotSealedOwnerCapacityProof;
          await expect(
            ports.commitPilotOwnerCapacityInTransaction(
              appTx,
              current,
              preparation.prepared,
              copiedProof,
            ),
          ).rejects.toThrow();
          await admin.begin(async (foreignTx) => {
            await expect(
              ports.commitPilotOwnerCapacityInTransaction(
                foreignTx as unknown as AppTx,
                current,
                preparation.prepared,
                proof,
              ),
            ).rejects.toThrow();
          });
          await ports.commitPilotOwnerCapacityInTransaction(
            appTx,
            current,
            preparation.prepared,
            proof,
          );
          await expect(
            ports.commitPilotOwnerCapacityInTransaction(
              appTx,
              current,
              preparation.prepared,
              proof,
            ),
          ).rejects.toThrow();
        },
      );
    });
  });
});
