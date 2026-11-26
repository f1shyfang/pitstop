import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as identitySchema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { BrandMediaService } from "@/modules/brand/application/brand-media-service";
import { BrandService } from "@/modules/brand/application/brand-service";
import { createCreativeReadyAssociationAdapter } from "@/modules/brand/infrastructure/creative-ready-association-adapter";
import { DrizzleBrandMediaRepository } from "@/modules/brand/infrastructure/drizzle-brand-media-repository";
import {
  type BrandDatabase,
  DrizzleBrandRepository,
} from "@/modules/brand/infrastructure/drizzle-brand-repository";
import { brandMediaLinks } from "@/modules/brand/infrastructure/media-schema";
import {
  brandCommandReceipts,
  brandProducts,
  brandProfiles,
  brandPromotions,
  brandRules,
} from "@/modules/brand/infrastructure/schema";
import {
  type PlanningBillingPort,
  runRelayBatch,
} from "../application/relay-worker";
import { planningIdentityHandler } from "./identity-runtime";
import {
  type PlanningRelayDatabase,
  PostgresRelayJobStore,
} from "./postgres-relay-store";
import type { RelayGateway } from "./relay-gateway";
import { createPlanningRelayRuntime } from "./relay-runtime";

const testState = vi.hoisted(() => ({
  db: undefined as unknown,
  actorId: "80000000-0000-4000-8000-000000000002",
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  getDb: () => testState.db,
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: vi.fn(async () => ({ userId: testState.actorId })),
}));

const workspaceId = "80000000-0000-4000-8000-000000000001";
const actorId = testState.actorId;
const origin = "http://planning-brand.test";
const migrations = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0003_brand.sql",
  "0005_planning.sql",
  "0006_creative.sql",
  "0013_brand_demo_refresh_admission.sql",
];
const database = new PGlite();
let appDb: AppDb;
let brandService: BrandService;
let brandMediaService: BrandMediaService;

/**
 * Adapt the embedded driver's QueryResult to the postgres-js RowList contract
 * exposed by production AppTx.execute. Planning and Creative production
 * adapters consume that row-list directly, so keep this bridge at the test
 * driver boundary instead of teaching either adapter about PGlite results.
 */
function postgresJsAppTx(tx: object): object {
  return new Proxy(tx, {
    get(target, property) {
      if (property === "execute") {
        return async (statement: SQL) => {
          const execute = Reflect.get(target, property, target) as (
            statement: SQL,
          ) => Promise<unknown>;
          const result = await execute.call(target, statement);
          if (Array.isArray(result)) return result;
          if (
            result &&
            typeof result === "object" &&
            "rows" in result &&
            Array.isArray(result.rows)
          )
            return result.rows;
          throw new Error("PGlite returned an unsupported execute result.");
        };
      }
      return Reflect.get(target, property, target);
    },
  });
}

async function migrate(name: string) {
  await database.exec(
    await readFile(
      new URL(`../../../../drizzle/${name}`, import.meta.url),
      "utf8",
    ),
  );
}

function request(path: string, body: unknown, key: string) {
  return planningIdentityHandler(
    new Request(`${origin}/api/planning/${path}?workspaceId=${workspaceId}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": key,
        origin,
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify(body),
    }),
  );
}

async function readJson(response: Response) {
  return (await response.json()) as {
    data?: Record<string, unknown>;
    error?: { code: string; message: string };
  };
}

function required<T>(value: unknown): T {
  if (value === undefined || value === null)
    throw new Error("Expected response data was missing.");
  return value as T;
}

/** Seeds controlled Creative metadata for the real inspection adapter; no provider or object-store acceptance is implied. */
async function seedReadyCreativeMedia(input: {
  id: string;
  context: "product_image" | "custom" | "demo_video" | "pronunciation_audio";
  mime: string;
  bytes: number;
  durationMs?: number;
}) {
  await database.query(
    `INSERT INTO creative_media (
       id,workspace_id,created_by,object_key,storage_version,context,
       declared_bytes,byte_size,mime,checksum_sha256,width,height,duration_ms,
       status,upload_state,quota_state,expires_at
     ) VALUES (
       $1,$2,$3,$4,'test-version',$5,$6,$6,$7,$8,$9,$10,$11,
       'ready','complete','committed',now() + interval '1 day'
     )`,
    [
      input.id,
      workspaceId,
      actorId,
      `test/brand-ready/${input.id}`,
      input.context,
      input.bytes,
      input.mime,
      "a".repeat(64),
      input.mime.startsWith("image/") ? 640 : null,
      input.mime.startsWith("image/") ? 480 : null,
      input.durationMs ?? null,
    ],
  );
}

describe("Planning public consumer adapter with real Brand capture (PGlite)", () => {
  beforeAll(async () => {
    process.env.APP_ORIGIN = origin;
    process.env.INTERNAL_JOB_TOKEN =
      "planning-test-token-with-more-than-32-characters";
    process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
    for (const migration of migrations) await migrate(migration);
    await database.exec(
      "ALTER TABLE planning_requests ADD COLUMN pilot_protocol text",
    );
    const pgliteAppDb = drizzle(database, {
      schema: identitySchema,
    }) as unknown as AppDb;
    appDb = new Proxy(pgliteAppDb, {
      get(target, property, receiver) {
        if (property === "transaction") {
          return (
            work: (tx: unknown) => Promise<unknown>,
            ...options: [Parameters<AppDb["transaction"]>[1]?]
          ) =>
            Reflect.get(target, property, target).call(
              target,
              (tx: object) => work(postgresJsAppTx(tx)),
              ...options,
            );
        }
        return Reflect.get(target, property, receiver);
      },
    }) as AppDb;
    testState.db = appDb;
    const brandDb = drizzle(database, {
      schema: {
        brandCommandReceipts,
        brandProducts,
        brandProfiles,
        brandPromotions,
        brandRules,
        brandMediaLinks,
      },
    });
    brandService = new BrandService(
      new DrizzleBrandRepository(brandDb as unknown as BrandDatabase),
    );
    brandMediaService = new BrandMediaService(
      new DrizzleBrandMediaRepository(),
      createCreativeReadyAssociationAdapter(),
    );
    await database.query(
      "INSERT INTO users (id,clerk_user_id,email) VALUES ($1,'planning-brand-user','planning-brand@example.test')",
      [actorId],
    );
    await database.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ($1,'Planning Brand workspace',$2)",
        [workspaceId, actorId],
      );
      await tx.query(
        "INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)",
        [workspaceId, actorId],
      );
    });
  });

  afterAll(async () => {
    testState.db = undefined;
    delete process.env.APP_ORIGIN;
    delete process.env.INTERNAL_JOB_TOKEN;
    delete process.env.INTERNAL_JOB_SCOPES;
    await database.close();
  });

  it("captures revision 0 on the same authorized repeatable-read transaction, rolls back, replays frozen context, and dispatch-fences expiry", async () => {
    const createdThread = await request(
      "threads",
      { title: "Brand context", campaignId: null },
      "90000000-0000-4000-8000-000000000001",
    );
    expect(createdThread.status).toBe(200);
    const threadBody = await readJson(createdThread);
    const threadId = required<{ id: string }>(threadBody.data).id;
    const send = (
      key: string,
      expectedKnowledgeRevision: number,
      text: string,
    ) =>
      request(
        `threads/${threadId}/messages`,
        {
          text,
          intent: "general",
          brandRef: { kind: "current", expectedKnowledgeRevision },
        },
        key,
      );

    await database.exec(`
      CREATE FUNCTION reject_planning_message_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'planning.message.created' THEN
          RAISE EXCEPTION 'forced Planning message audit failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_planning_message_audit
        BEFORE INSERT ON identity_audit_events
        FOR EACH ROW EXECUTE FUNCTION reject_planning_message_audit();
    `);
    const rollback = await send(
      "90000000-0000-4000-8000-000000000002",
      0,
      "Rollback this intent",
    );
    expect(rollback.status).toBe(503);
    expect(
      (
        await database.query(
          "SELECT id FROM planning_messages WHERE workspace_id=$1 AND thread_id=$2",
          [workspaceId, threadId],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await database.query(
          "SELECT id,brand_snapshot FROM planning_requests WHERE workspace_id=$1 AND thread_id=$2",
          [workspaceId, threadId],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await database.query(
          "SELECT key FROM planning_idempotency WHERE workspace_id=$1 AND actor_id=$2 AND key=$3",
          [workspaceId, actorId, "90000000-0000-4000-8000-000000000002"],
        )
      ).rows,
    ).toEqual([]);
    await database.exec(
      "DROP TRIGGER reject_planning_message_audit ON identity_audit_events; DROP FUNCTION reject_planning_message_audit();",
    );

    const oldResponse = await send(
      "90000000-0000-4000-8000-000000000003",
      0,
      "Use the current kit",
    );
    expect(oldResponse.status).toBe(202);
    const oldBody = await readJson(oldResponse);
    const oldRequestId = required<{ id: string }>(oldBody.data?.request).id;
    const oldStored = await database.query<{
      brand_snapshot: Record<string, unknown>;
      brand_snapshot_hash: string;
      brand_knowledge_revision: number;
    }>(
      "SELECT brand_snapshot,brand_snapshot_hash,brand_knowledge_revision FROM planning_requests WHERE workspace_id=$1 AND id=$2",
      [workspaceId, oldRequestId],
    );
    expect(oldStored.rows[0]).toMatchObject({
      brand_knowledge_revision: 0,
      brand_snapshot: {
        knowledgeRevision: 0,
        media: { completeness: "complete", assets: [] },
      },
    });
    expect(oldStored.rows[0]?.brand_snapshot_hash).toBe(
      oldStored.rows[0]?.brand_snapshot.contentHash,
    );
    const originalCapturedAt = oldStored.rows[0]?.brand_snapshot.capturedAt;
    const originalHash = oldStored.rows[0]?.brand_snapshot_hash;

    await appDb.transaction(async (tx) => {
      await brandService.patchProfile({
        workspaceId,
        actorId,
        transaction: tx,
        expectedRevision: 0,
        idempotencyKey: "90000000-0000-4000-8000-000000000004",
        patch: { name: "Acme" },
      });
    });
    const replayResponse = await send(
      "90000000-0000-4000-8000-000000000003",
      0,
      "Use the current kit",
    );
    expect(replayResponse.status).toBe(202);
    const replayBody = await readJson(replayResponse);
    expect(required<{ id: string }>(replayBody.data?.message).id).toBe(
      required<{ id: string }>(oldBody.data?.message).id,
    );
    const frozen = await database.query<{
      brand_snapshot: Record<string, unknown>;
      brand_snapshot_hash: string;
      brand_knowledge_revision: number;
    }>(
      "SELECT brand_snapshot,brand_snapshot_hash,brand_knowledge_revision FROM planning_requests WHERE workspace_id=$1 AND id=$2",
      [workspaceId, oldRequestId],
    );
    expect(frozen.rows[0]).toMatchObject({
      brand_knowledge_revision: 0,
      brand_snapshot: { capturedAt: originalCapturedAt },
      brand_snapshot_hash: originalHash,
    });

    const freshResponse = await send(
      "90000000-0000-4000-8000-000000000005",
      1,
      "Use updated kit",
    );
    expect(freshResponse.status).toBe(202);
    const freshBody = await readJson(freshResponse);
    const freshRequestId = required<{ id: string }>(freshBody.data?.request).id;
    const freshStored = await database.query<{
      brand_snapshot: Record<string, unknown>;
      brand_snapshot_hash: string;
      brand_knowledge_revision: number;
    }>(
      "SELECT brand_snapshot,brand_snapshot_hash,brand_knowledge_revision FROM planning_requests WHERE workspace_id=$1 AND id=$2",
      [workspaceId, freshRequestId],
    );
    expect(freshStored.rows[0]).toMatchObject({
      brand_knowledge_revision: 1,
      brand_snapshot: { facts: { fields: { name: { value: "Acme" } } } },
    });
    expect(freshStored.rows[0]?.brand_snapshot_hash).not.toBe(originalHash);
    const countBeforeStale = await database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM planning_requests WHERE workspace_id=$1 AND thread_id=$2",
      [workspaceId, threadId],
    );
    const stale = await send(
      "90000000-0000-4000-8000-000000000006",
      0,
      "Reject stale context",
    );
    expect(stale.status).toBe(409);
    expect((await readJson(stale)).error?.code).toBe("CONFLICT");
    expect(
      (
        await database.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM planning_requests WHERE workspace_id=$1 AND thread_id=$2",
          [workspaceId, threadId],
        )
      ).rows[0]?.count,
    ).toBe(countBeforeStale.rows[0]?.count);

    const today = new Date().toISOString().slice(0, 10);
    await appDb.transaction(async (tx) => {
      await brandService.putPromotion({
        workspaceId,
        actorId,
        transaction: tx,
        expectedRevision: 1,
        idempotencyKey: "90000000-0000-4000-8000-000000000007",
        promotion: { text: "Ends today", lastDay: today },
      });
    });
    const expiringResponse = await send(
      "90000000-0000-4000-8000-000000000008",
      2,
      "Dispatch the offer",
    );
    expect(expiringResponse.status).toBe(202);
    const expiringBody = await readJson(expiringResponse);
    const expiringRequestId = required<{ id: string }>(
      expiringBody.data?.request,
    ).id;
    const expiringSnapshot = await database.query<{
      brand_snapshot: Record<string, unknown>;
    }>(
      "SELECT brand_snapshot FROM planning_requests WHERE workspace_id=$1 AND id=$2",
      [workspaceId, expiringRequestId],
    );
    expect(expiringSnapshot.rows[0]?.brand_snapshot).toMatchObject({
      promotion: { text: "Ends today", lastDay: today },
    });
    await database.query(
      "UPDATE planning_requests SET state='pending',error_code=NULL,next_attempt_at=now() WHERE workspace_id=$1 AND id=$2",
      [workspaceId, expiringRequestId],
    );

    const capability = serviceCapabilityForCli("planning.jobs.run");
    const runtime = createPlanningRelayRuntime(capability);
    const relayDatabase: PlanningRelayDatabase = {
      ...runtime.database,
      async listCandidates(limit: number) {
        const result = await database.query<{
          requestId: string;
          workspaceId: string;
          initiatorId: string;
        }>(
          `SELECT id AS "requestId",workspace_id AS "workspaceId",actor_id AS "initiatorId"
             FROM planning_requests
            WHERE (state='pending' AND next_attempt_at<=now())
               OR (state='running' AND lease_expires_at<=now())
               OR (state='failed' AND error_code='OUTCOME_UNKNOWN' AND provider_operation_id IS NOT NULL AND next_attempt_at<=now())
            ORDER BY next_attempt_at,created_at,id LIMIT $1`,
          [limit],
        );
        return result.rows;
      },
      async listSettlementCandidates(limit: number) {
        const result = await database.query<{
          requestId: string;
          workspaceId: string;
          initiatorId: string;
        }>(
          `SELECT DISTINCT o.request_id AS "requestId",o.workspace_id AS "workspaceId",
                  r.actor_id AS "initiatorId"
             FROM planning_billing_settlement_outbox o
             JOIN planning_requests r ON r.id=o.request_id AND r.workspace_id=o.workspace_id
            WHERE o.state='pending' OR (o.state='running' AND o.lease_expires_at<=now())
            ORDER BY o.request_id,o.workspace_id LIMIT $1`,
          [limit],
        );
        return result.rows;
      },
    };
    const store = new PostgresRelayJobStore(relayDatabase, runtime.authorize);
    const gateway = {
      dispatch: vi.fn(),
      reconcile: vi.fn(),
    } as unknown as RelayGateway;
    const release = vi.fn(async () => undefined);
    const billing: PlanningBillingPort = {
      reserve: vi.fn(async () => ({
        reservationId: "controlled-expiry-reservation",
      })),
      capture: vi.fn(async () => undefined),
      release,
      retainForReconciliation: vi.fn(async () => undefined),
    };
    const nextDay = new Date(Date.parse(`${today}T00:00:00.000Z`) + 86_400_000);
    const clock = [new Date(`${today}T23:59:59.000Z`), nextDay];
    const outcome = await runRelayBatch({
      store,
      billing,
      gateway,
      maxJobs: 1,
      now: () => clock.shift() ?? nextDay,
    });
    expect(outcome.unavailable).toBe(1);
    expect(runtime.gateway).toBeNull();
    expect(gateway.dispatch).not.toHaveBeenCalled();
    expect(billing.reserve).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
    const queuedRelease = await database.query<{
      action: string;
      reason: string;
      reservation_id: string;
    }>(
      `SELECT action,reason,reservation_id FROM planning_billing_settlement_outbox
        WHERE workspace_id=$1 AND request_id=$2`,
      [workspaceId, expiringRequestId],
    );
    expect(queuedRelease.rows).toEqual([
      {
        action: "release",
        reason: "BRAND_PROMOTION_EXPIRED",
        reservation_id: "controlled-expiry-reservation",
      },
    ]);
    const terminal = await database.query<{
      state: string;
      error_code: string;
    }>(
      "SELECT state,error_code FROM planning_requests WHERE workspace_id=$1 AND id=$2",
      [workspaceId, expiringRequestId],
    );
    expect(terminal.rows[0]).toEqual({
      state: "unavailable",
      error_code: "BRAND_PROMOTION_EXPIRED",
    });
    const attempt = await database.query<{
      phase: string;
      safe_evidence: string;
      billing_reservation_id: string;
      settlement_state: string;
    }>(
      `SELECT a.phase,a.safe_evidence,a.billing_reservation_id,a.settlement_state
         FROM planning_request_attempts a
        WHERE a.workspace_id=$1 AND a.request_id=$2`,
      [workspaceId, expiringRequestId],
    );
    expect(attempt.rows[0]).toMatchObject({
      phase: "confirmed_no_execution",
      safe_evidence: "BRAND_PROMOTION_EXPIRED",
      billing_reservation_id: "controlled-expiry-reservation",
      settlement_state: "release_pending",
    });
  });
  it("captures ordered ready product photos, demo, and pronunciation; later asset loss changes only future snapshots", async () => {
    const photoMainId = "91000000-0000-4000-8000-000000000001";
    const photoSecondId = "91000000-0000-4000-8000-000000000002";
    const demoId = "91000000-0000-4000-8000-000000000003";
    const audioId = "91000000-0000-4000-8000-000000000004";
    const logoId = "91000000-0000-4000-8000-000000000005";
    const revocablePhotoId = "91000000-0000-4000-8000-000000000006";

    for (const asset of [
      {
        id: photoMainId,
        context: "product_image" as const,
        mime: "image/jpeg",
        bytes: 1200,
      },
      {
        id: photoSecondId,
        context: "product_image" as const,
        mime: "image/png",
        bytes: 1800,
      },
      {
        id: demoId,
        context: "demo_video" as const,
        mime: "video/mp4",
        bytes: 2400,
        durationMs: 12_000,
      },
      {
        id: audioId,
        context: "pronunciation_audio" as const,
        mime: "audio/mpeg",
        bytes: 800,
        durationMs: 3_000,
      },
      {
        id: logoId,
        context: "custom" as const,
        mime: "image/webp",
        bytes: 900,
      },
      {
        id: revocablePhotoId,
        context: "custom" as const,
        mime: "image/jpeg",
        bytes: 1000,
      },
    ]) {
      await seedReadyCreativeMedia(asset);
    }

    let revision = (await brandService.getProfile(workspaceId)).revision;
    const productsMode = await appDb.transaction((tx) =>
      brandService.patchProfile({
        workspaceId,
        actorId,
        transaction: tx,
        idempotencyKey: "92000000-0000-4000-8000-000000000010",
        expectedRevision: revision,
        patch: { sellingMode: "products" },
      }),
    );
    revision = productsMode.committedRevision;
    const productCommit = await appDb.transaction((tx) =>
      brandService.submitProduct(
        {
          workspaceId,
          actorId,
          transaction: tx,
          idempotencyKey: "92000000-0000-4000-8000-000000000001",
          expectedRevision: revision,
          product: {
            name: "Snapshot camera",
            description: "Product with ordered media",
            photos: [
              { assetId: photoMainId, expectedAssetVersion: "1" },
              { assetId: photoSecondId, expectedAssetVersion: "1" },
            ],
            demo: { assetId: demoId, expectedAssetVersion: "1" },
          },
        },
        brandMediaService,
      ),
    );
    revision = productCommit.committedRevision;
    const productId = (productCommit.result as { id: string }).id;

    const attach = async (
      usage: "logo" | "general_photo",
      assetId: string,
      key: string,
    ) => {
      const committed = await appDb.transaction((tx) =>
        brandMediaService.attach(
          {
            workspaceId,
            actorId,
            transaction: tx,
            expectedRevision: revision,
            idempotencyKey: key,
          },
          {
            expectedRevision: revision,
            usage,
            assets: [{ assetId, expectedAssetVersion: "1" }],
          },
        ),
      );
      revision = committed.revision;
    };
    await attach("logo", logoId, "92000000-0000-4000-8000-000000000002");
    await attach(
      "general_photo",
      revocablePhotoId,
      "92000000-0000-4000-8000-000000000003",
    );

    const audioSet = await appDb.transaction((tx) =>
      brandMediaService.setPronunciationAudio(
        {
          workspaceId,
          actorId,
          transaction: tx,
          expectedRevision: revision,
          idempotencyKey: "92000000-0000-4000-8000-000000000004",
        },
        {
          expectedRevision: revision,
          text: "camera",
          assetId: audioId,
          expectedAssetVersion: "1",
        },
      ),
    );
    revision = audioSet.revision;
    const audioConfirmed = await appDb.transaction((tx) =>
      brandMediaService.confirmPronunciationAudio(
        {
          workspaceId,
          actorId,
          transaction: tx,
          expectedRevision: revision,
          idempotencyKey: "92000000-0000-4000-8000-000000000005",
        },
        { expectedRevision: revision },
      ),
    );
    revision = audioConfirmed.revision;

    const createSnapshot = async (threadKey: string, messageKey: string) => {
      const createdThread = await request(
        "threads",
        { title: "Brand media context", campaignId: null },
        threadKey,
      );
      expect(createdThread.status).toBe(200);
      const threadId = required<{ id: string }>(
        (await readJson(createdThread)).data,
      ).id;
      const response = await request(
        `threads/${threadId}/messages`,
        {
          text: "Use the current products and assets",
          intent: "general",
          brandRef: { kind: "current", expectedKnowledgeRevision: revision },
        },
        messageKey,
      );
      expect(response.status).toBe(202);
      const body = await readJson(response);
      const requestId = required<{ id: string }>(body.data?.request).id;
      const stored = await database.query<{
        brand_snapshot: Record<string, unknown>;
        brand_snapshot_hash: string;
        brand_knowledge_revision: number;
      }>(
        "SELECT brand_snapshot,brand_snapshot_hash,brand_knowledge_revision FROM planning_requests WHERE workspace_id=$1 AND id=$2",
        [workspaceId, requestId],
      );
      expect(stored.rows).toHaveLength(1);
      const snapshot = stored.rows[0];
      if (!snapshot) throw new Error("Expected persisted Brand snapshot.");
      return { requestId, snapshot };
    };

    const original = await createSnapshot(
      "92000000-0000-4000-8000-000000000006",
      "92000000-0000-4000-8000-000000000007",
    );
    const originalSnapshot = original.snapshot.brand_snapshot as {
      media: { completeness: string; assets: Array<Record<string, unknown>> };
      selectedMode: {
        products: Array<{
          id: string;
          photos: Array<Record<string, unknown>>;
          demo: Record<string, unknown> | null;
        }>;
      };
      pronunciation: {
        confirmed: boolean;
        audio: Record<string, unknown> | null;
      };
    };
    expect(original.snapshot.brand_knowledge_revision).toBe(revision);
    expect(originalSnapshot.media.completeness).toBe("complete");
    const originalAssets = originalSnapshot.media.assets;
    expect(originalAssets.map((asset) => asset.assetId)).toEqual(
      expect.arrayContaining([
        photoMainId,
        photoSecondId,
        demoId,
        audioId,
        logoId,
        revocablePhotoId,
      ]),
    );
    const selectedProduct = originalSnapshot.selectedMode.products.find(
      (product) => product.id === productId,
    );
    expect(selectedProduct?.photos.map((photo) => photo.assetId)).toEqual([
      photoMainId,
      photoSecondId,
    ]);
    expect(selectedProduct?.photos.map((photo) => photo.isMain)).toEqual([
      true,
      false,
    ]);
    expect(selectedProduct?.demo?.assetId).toBe(demoId);
    expect(originalSnapshot.pronunciation.confirmed).toBe(true);
    expect(originalSnapshot.pronunciation.audio?.assetId).toBe(audioId);

    await database.query(
      "UPDATE creative_media SET status='archived',version=version+1 WHERE workspace_id=$1 AND id=$2",
      [workspaceId, revocablePhotoId],
    );
    const later = await createSnapshot(
      "92000000-0000-4000-8000-000000000008",
      "92000000-0000-4000-8000-000000000009",
    );
    const laterSnapshot = later.snapshot
      .brand_snapshot as typeof originalSnapshot;
    expect(later.snapshot.brand_knowledge_revision).toBe(revision);
    expect(later.snapshot.brand_snapshot_hash).not.toBe(
      original.snapshot.brand_snapshot_hash,
    );
    expect(laterSnapshot.media.completeness).toBe("complete");
    expect(
      laterSnapshot.media.assets.map((asset) => asset.assetId),
    ).not.toContain(revocablePhotoId);
    expect(
      laterSnapshot.selectedMode.products
        .find((product) => product.id === productId)
        ?.photos.map((photo) => photo.assetId),
    ).toEqual([photoMainId, photoSecondId]);

    const frozen = await database.query<{
      brand_snapshot: Record<string, unknown>;
      brand_snapshot_hash: string;
      brand_knowledge_revision: number;
    }>(
      "SELECT brand_snapshot,brand_snapshot_hash,brand_knowledge_revision FROM planning_requests WHERE workspace_id=$1 AND id=$2",
      [workspaceId, original.requestId],
    );
    expect(frozen.rows[0]).toEqual(original.snapshot);
    expect(frozen.rows[0]?.brand_snapshot).toEqual(originalSnapshot);
    expect(frozen.rows[0]?.brand_snapshot_hash).toBe(
      original.snapshot.brand_snapshot_hash,
    );
  });
});
