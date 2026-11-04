import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { type AppTx, closeDb, getDb } from "@/lib/db";
import { transferOwnershipWithDb } from "@/modules/identity/application/workspaces";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import { installPilotPolicyInTransaction } from "./pilot-repository";

const actorState = vi.hoisted(() => ({
  userId: "",
  clerkUserId: "pilot-first-owner-native",
  sessionId: "pilot-first-owner-native-session",
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor: async () => actorState }));

const databaseUrl = process.env.PILOT_INTELLIGENCE_OWNER_TEST_DATABASE_URL;
const expectedPremigrationFailure =
  process.env.PILOT_EXPECT_PREMIGRATION_ARCHIVE_REJECTION === "1";
const suite = databaseUrl ? describe : describe.skip;
suite("native Intelligence FirstOwner capacity lifecycle", () => {
  const ownerId = randomUUID();
  const successorOwnerId = randomUUID();
  const outsiderId = randomUUID();
  const workspaceId = randomUUID();
  const enrollmentOperation = randomUUID();
  let admin: ReturnType<typeof postgres>;
  let postCompetitors: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/route").POST;
  let patchCompetitor: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]/route").PATCH;
  let deleteCompetitor: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]/route").DELETE;

  beforeAll(async () => {
    if (!databaseUrl)
      throw new Error("PILOT_INTELLIGENCE_OWNER_TEST_DATABASE_URL_required");
    const target = new URL(databaseUrl);
    if (
      target.hostname !== "127.0.0.1" ||
      target.pathname !== "/test_mvp_capacity_20261105"
    )
      throw new Error("refusing_unapproved_pilot_fixture");
    vi.stubEnv("DATABASE_URL", databaseUrl);
    vi.stubEnv("APP_ORIGIN", "https://local.test");
    vi.stubEnv(
      "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
      "native-first-owner-hmac-key-with-32-bytes",
    );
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
    await closeDb();
    if (admin) await admin.end();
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
    admitted.push(
      (await admittedRaceResponse!.json()).data as {
        id: string;
        version: number;
      },
    );
    const [full] = await admin`
      SELECT used,held FROM billing_pilot_usage
      WHERE workspace_id=${workspaceId} AND meter='intelligence.competitors'
    `;
    expect(full).toMatchObject({ used: "10", held: "0" });
    const freed = admitted[0]!;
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
});
