import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Socket } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as identitySchema from "@/lib/db/schema";
import { transferOwnershipWithDb } from "@/modules/identity/application/workspaces";
import * as advertisingSchema from "./schema";

const fixture = vi.hoisted(() => ({
  db: undefined as unknown,
  clerkUserId: "clerk-status-owner" as string | null,
}));
vi.mock("@/lib/db", () => ({ getDb: () => fixture.db }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkUserId,
    sessionId: fixture.clerkUserId ? "session-status-test" : null,
  }),
  currentUser: async () => null,
}));

import { GET as operationStatusRoute } from "@/app/api/advertising/[workspaceId]/operations/[operationId]/route";

const workspaceA = "10000000-0000-0000-0000-000000000001";
const workspaceB = "10000000-0000-4000-8000-000000000002";
const foreignWorkspace = "10000000-0000-4000-8000-000000000003";
const ownerId = "20000000-0000-4000-8000-000000000001";
const memberId = "20000000-0000-4000-8000-000000000002";
const successorOwnerId = "20000000-0000-4000-8000-000000000003";
const foreignOwnerId = "20000000-0000-4000-8000-000000000004";
const sentinel = "STATUS_SECRET_SENTINEL_6b4a2f";
const stepKinds = [
  "campaign",
  "ad_set",
  "image_upload",
  "ad_creative",
  "ad",
  "activate_ad",
  "activate_ad_set",
  "activate_campaign",
] as const;
const providerEnvironmentKeys = [
  "META_ADS_APP_ID",
  "META_ADS_APP_SECRET",
  "META_ADS_API_VERSION",
];
const migrationFiles = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0008_advertising.sql",
];
let client: PGlite | undefined;
let db: AppDb;
let originalProviderEnvironment:
  | Map<string, PropertyDescriptor | undefined>
  | undefined;
let stepReadQueries: Array<{ query: string; params: unknown[] }> = [];
let allQueries: string[] = [];

function restoreProviderEnvironment(): void {
  if (!originalProviderEnvironment) return;
  for (const [key, descriptor] of originalProviderEnvironment) {
    if (descriptor === undefined) delete process.env[key];
    else Object.defineProperty(process.env, key, descriptor);
  }
  originalProviderEnvironment = undefined;
}

async function responseData(response: Response) {
  return (await response.json()) as {
    data?: Record<string, unknown>;
    error?: { code: string; message: string };
  };
}

function request(
  targetWorkspace = workspaceA,
  operationId = "30000000-0000-0000-0000-000000000001",
) {
  return new Request(
    `https://app.example.test/api/advertising/${targetWorkspace}/operations/${operationId}`,
  );
}

async function withOutboundBlocked<T>(run: () => Promise<T>): Promise<T> {
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  const socketDescriptor = Object.getOwnPropertyDescriptor(
    Socket.prototype,
    "connect",
  );
  let fetchCalls = 0;
  let socketCalls = 0;
  try {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: async () => {
        fetchCalls += 1;
        throw new Error("Operation status attempted outbound fetch.");
      },
    });
    Object.defineProperty(Socket.prototype, "connect", {
      configurable: true,
      writable: true,
      value: (..._args: unknown[]) => {
        socketCalls += 1;
        throw new Error("Operation status attempted outbound socket activity.");
      },
    });
    const result = await run();
    expect(fetchCalls).toBe(0);
    expect(socketCalls).toBe(0);
    return result;
  } finally {
    if (fetchDescriptor)
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    else Reflect.deleteProperty(globalThis, "fetch");
    if (socketDescriptor)
      Object.defineProperty(Socket.prototype, "connect", socketDescriptor);
    else Reflect.deleteProperty(Socket.prototype, "connect");
  }
}

async function getStatus(targetWorkspace = workspaceA, operationId?: string) {
  return withOutboundBlocked(() =>
    operationStatusRoute(request(targetWorkspace, operationId)),
  );
}

async function readMigration(file: string) {
  return readFile(
    new URL(`../../../../drizzle/${file}`, import.meta.url),
    "utf8",
  );
}

async function seedWorkspaceIdentity() {
  await db.insert(identitySchema.users).values([
    {
      id: ownerId,
      clerkUserId: "clerk-status-owner",
      email: "status-owner@example.test",
    },
    {
      id: memberId,
      clerkUserId: "clerk-status-member",
      email: "status-member@example.test",
    },
    {
      id: successorOwnerId,
      clerkUserId: "clerk-status-successor",
      email: "status-successor@example.test",
    },
    {
      id: foreignOwnerId,
      clerkUserId: "clerk-status-foreign",
      email: "status-foreign@example.test",
    },
  ]);
  await db.transaction(async (tx) => {
    await tx.execute(sql`set constraints all deferred`);
    await tx.insert(identitySchema.identityWorkspaces).values([
      { id: workspaceA, name: "Status A", ownerUserId: ownerId },
      { id: workspaceB, name: "Status B", ownerUserId: ownerId },
      {
        id: foreignWorkspace,
        name: "Status foreign",
        ownerUserId: foreignOwnerId,
      },
    ]);
    await tx.insert(identitySchema.identityMemberships).values([
      { workspaceId: workspaceA, userId: ownerId },
      { workspaceId: workspaceA, userId: memberId },
      { workspaceId: workspaceA, userId: successorOwnerId },
      { workspaceId: workspaceB, userId: ownerId },
      { workspaceId: workspaceB, userId: memberId },
      { workspaceId: workspaceB, userId: successorOwnerId },
      { workspaceId: foreignWorkspace, userId: foreignOwnerId },
    ]);
  });
}

async function seedAdvertisingParents() {
  await db.insert(advertisingSchema.advertisingConnections).values([
    {
      id: "40000000-0000-4000-8000-000000000001",
      workspaceId: workspaceA,
      provider: "meta",
      providerSubject: "status-connection-a",
      secretRef: sentinel,
      state: "connected",
    },
    {
      id: "40000000-0000-4000-8000-000000000002",
      workspaceId: workspaceB,
      provider: "meta",
      providerSubject: "status-connection-b",
      secretRef: sentinel,
      state: "connected",
    },
    {
      id: "40000000-0000-4000-8000-000000000003",
      workspaceId: foreignWorkspace,
      provider: "meta",
      providerSubject: "status-connection-foreign",
      secretRef: sentinel,
      state: "connected",
    },
  ]);
  await db.insert(advertisingSchema.advertisingAccounts).values([
    {
      id: "50000000-0000-4000-8000-000000000001",
      workspaceId: workspaceA,
      connectionId: "40000000-0000-4000-8000-000000000001",
      provider: "meta",
      externalAccountId: "act_status_a",
      name: "Status A account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      state: "connected",
      verifiedAt: new Date("2026-10-26T00:00:00.000Z"),
    },
    {
      id: "50000000-0000-4000-8000-000000000002",
      workspaceId: workspaceB,
      connectionId: "40000000-0000-4000-8000-000000000002",
      provider: "meta",
      externalAccountId: "act_status_b",
      name: "Status B account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      state: "connected",
      verifiedAt: new Date("2026-10-26T00:00:00.000Z"),
    },
    {
      id: "50000000-0000-4000-8000-000000000003",
      workspaceId: foreignWorkspace,
      connectionId: "40000000-0000-4000-8000-000000000003",
      provider: "meta",
      externalAccountId: "act_status_foreign",
      name: "Foreign account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      state: "connected",
      verifiedAt: new Date("2026-10-26T00:00:00.000Z"),
    },
  ]);
  await db.insert(advertisingSchema.advertisingCampaigns).values([
    {
      id: "60000000-0000-4000-8000-000000000001",
      workspaceId: workspaceA,
      accountId: "50000000-0000-4000-8000-000000000001",
      name: "Status A campaign",
    },
    {
      id: "60000000-0000-4000-8000-000000000002",
      workspaceId: workspaceB,
      accountId: "50000000-0000-4000-8000-000000000002",
      name: "Status B campaign",
    },
    {
      id: "60000000-0000-4000-8000-000000000003",
      workspaceId: foreignWorkspace,
      accountId: "50000000-0000-4000-8000-000000000003",
      name: "Foreign campaign",
    },
  ]);
}

async function seedOperation(
  input: {
    id?: string;
    workspaceId?: string;
    campaignId?: string;
    state?: string;
    kind?: string;
    acceptedAt?: Date | null;
    steps?: Array<{ ordinal: number; kind: string; state?: string }>;
    creationOperationId?: string | null;
  } = {},
) {
  const selectedWorkspace = input.workspaceId ?? workspaceA;
  const campaignId =
    input.campaignId ??
    {
      [workspaceA]: "60000000-0000-4000-8000-000000000001",
      [workspaceB]: "60000000-0000-4000-8000-000000000002",
      [foreignWorkspace]: "60000000-0000-4000-8000-000000000003",
    }[selectedWorkspace] ??
    "60000000-0000-4000-8000-000000000001";
  const id = input.id ?? randomUUID();
  const reviewId = randomUUID();
  const operationKind = input.kind ?? "create_paused";
  const now = new Date("2026-10-26T12:34:56.123Z");
  await db.insert(advertisingSchema.advertisingReviews).values({
    id: reviewId,
    workspaceId: selectedWorkspace,
    campaignId,
    kind: operationKind,
    creationOperationId: input.creationOperationId ?? null,
    actorId: ownerId,
    campaignRevision: 1,
    canonicalSnapshot: { sentinel },
    snapshotHash: "a".repeat(64),
    dependencyVersions: { sentinel },
    ...(operationKind === "activate"
      ? {
          providerInventory: { adSetIds: ["remote-set"], adIds: ["remote-ad"] },
          providerFingerprint: "b".repeat(64),
          providerObservedAt: now,
        }
      : {}),
    expiresAt: new Date("2026-10-27T12:34:56.123Z"),
  });
  await db.insert(advertisingSchema.advertisingOperations).values({
    id,
    workspaceId: selectedWorkspace,
    campaignId,
    reviewId,
    kind: operationKind,
    creationOperationId: input.creationOperationId ?? null,
    actorId: ownerId,
    requestKey: `status-${id}`,
    requestHash: "c".repeat(64),
    snapshot: { sentinel },
    snapshotHash: "a".repeat(64),
    accountRevision: 1,
    connectionRevision: 1,
    state: input.state ?? "queued",
    fence: 1,
    leaseOwner: sentinel,
    leaseExpiresAt: now,
    outcome: { sentinel },
    safeError: sentinel,
    acceptedAt: input.acceptedAt ?? null,
    createdAt: now,
    updatedAt: now,
  });
  if (input.steps?.length) {
    await db.insert(advertisingSchema.advertisingOperationSteps).values(
      input.steps.map((step) => ({
        workspaceId: selectedWorkspace,
        operationId: id,
        ordinal: step.ordinal,
        kind: step.kind,
        stableProviderKey: `${sentinel}-${step.ordinal}`,
        requestHash: "d".repeat(64),
        request: { sentinel },
        state: step.state ?? "prepared",
        providerId: sentinel,
        safeEvidence: { sentinel },
        fence: 1,
        createdAt: now,
        updatedAt: now,
      })),
    );
  }
  return { id, reviewId, campaignId, workspaceId: selectedWorkspace };
}

async function persistedSnapshot() {
  const names = [
    ["advertising_operations", "id"],
    ["advertising_operation_steps", "operation_id, ordinal"],
    ["advertising_reviews", "id"],
    ["advertising_campaigns", "id"],
    ["advertising_remote_objects", "id"],
    ["advertising_audit_events", "id"],
    ["advertising_connections", "id"],
    ["advertising_accounts", "id"],
  ] as const;
  const rows: Record<string, unknown> = {};
  for (const [table, ordering] of names) {
    const result = await client!.query<{ rows: unknown[] }>(
      `SELECT COALESCE(json_agg(to_jsonb(row_value) ORDER BY ${ordering}), '[]'::json) AS rows FROM ${table} AS row_value`,
    );
    rows[table] = result.rows[0]?.rows;
  }
  const audits = await client!.query<{ rows: unknown[] }>(`
    SELECT COALESCE(json_agg(to_jsonb(row_value) ORDER BY id), '[]'::json) AS rows
    FROM identity_audit_events AS row_value WHERE action LIKE 'advertising.%'
  `);
  rows.identity_audit_events = audits.rows[0]?.rows;
  return rows;
}

beforeEach(async () => {
  originalProviderEnvironment = new Map(
    providerEnvironmentKeys.map((key) => [
      key,
      Object.getOwnPropertyDescriptor(process.env, key),
    ]),
  );
  stepReadQueries = [];
  allQueries = [];
  try {
    for (const key of providerEnvironmentKeys) delete process.env[key];
    // PGlite is only the embedded database adapter. The route, Actor lookup,
    // Identity owner transaction, status handler and SQL repository are real.
    // Directly seeded rows represent persisted history; they do not prove
    // review preflight, Creative readiness, Billing admission, or provider work.
    client = new PGlite();
    for (const file of migrationFiles)
      await client.exec(await readMigration(file));
    const applicationSchema = { ...identitySchema, ...advertisingSchema };
    db = drizzle(client, {
      schema: applicationSchema,
      logger: {
        logQuery(query, params) {
          allQueries.push(query);
          if (/from\s+"?advertising_operation_steps"?/i.test(query))
            stepReadQueries.push({ query, params });
        },
      },
    }) as unknown as AppDb;
    fixture.db = db;
    fixture.clerkUserId = "clerk-status-owner";
    await seedWorkspaceIdentity();
    await seedAdvertisingParents();
  } catch (error) {
    try {
      await client?.close();
    } finally {
      client = undefined;
      fixture.db = undefined;
      restoreProviderEnvironment();
    }
    throw error;
  }
});

afterEach(async () => {
  fixture.db = undefined;
  fixture.clerkUserId = "clerk-status-owner";
  try {
    await client?.close();
  } finally {
    client = undefined;
    restoreProviderEnvironment();
  }
});

describe("authenticated Advertising persisted operation status GET", () => {
  it("reads non-RFC UUID workspace and operation IDs and returns only safe progress fields", async () => {
    const created = await seedOperation({
      id: "30000000-0000-0000-0000-000000000001",
      steps: stepKinds
        .slice(0, 5)
        .map((kind, ordinal) => ({ ordinal, kind, state: "confirmed" }))
        .reverse(),
      state: "accepted",
      acceptedAt: new Date("2026-10-26T12:35:00.000Z"),
    });
    const activation = await seedOperation({
      id: "30000000-0000-4000-8000-000000000002",
      kind: "activate",
      creationOperationId: created.id,
      steps: stepKinds
        .slice(5)
        .map((kind, ordinal) => ({ ordinal, kind, state: "prepared" }))
        .reverse(),
    });
    await db
      .update(advertisingSchema.advertisingConnections)
      .set({ state: "disconnected" })
      .where(
        eq(advertisingSchema.advertisingConnections.workspaceId, workspaceA),
      );
    await db
      .update(advertisingSchema.advertisingAccounts)
      .set({ state: "disconnected" })
      .where(eq(advertisingSchema.advertisingAccounts.workspaceId, workspaceA));
    const before = await persistedSnapshot();

    const response = await getStatus(workspaceA, created.id);
    expect(response.status).toBe(200);
    const body = await responseData(response);
    expect(body.data).toMatchObject({
      id: created.id,
      campaignId: created.campaignId,
      kind: "create_paused",
      state: "accepted",
      createdAt: "2026-10-26T12:34:56.123Z",
      updatedAt: "2026-10-26T12:34:56.123Z",
      acceptedAt: "2026-10-26T12:35:00.000Z",
      steps: stepKinds
        .slice(0, 5)
        .map((kind, ordinal) => ({ ordinal, kind, state: "confirmed" })),
    });
    const data = body.data!;
    expect(Object.keys(data).sort()).toEqual([
      "acceptedAt",
      "campaignId",
      "createdAt",
      "id",
      "kind",
      "state",
      "steps",
      "updatedAt",
    ]);
    const steps = data.steps as Array<Record<string, unknown>>;
    expect(steps).toHaveLength(5);
    expect(
      steps.every(
        (step) => Object.keys(step).sort().join(",") === "kind,ordinal,state",
      ),
    ).toBe(true);
    expect(JSON.stringify(body)).not.toContain(sentinel);
    const activationResponse = await getStatus(workspaceA, activation.id);
    expect((await responseData(activationResponse)).data).toMatchObject({
      kind: "activate",
      steps: stepKinds
        .slice(5)
        .map((kind, ordinal) => ({ ordinal, kind, state: "prepared" })),
    });
    expect(await persistedSnapshot()).toEqual(before);
  });

  it("preserves each persisted operation state and null acceptedAt", async () => {
    const states = [
      "queued",
      "running",
      "reconciliation_required",
      "accepted",
      "rejected",
      "manual_resolution_required",
    ];
    const rows = [];
    for (let index = 0; index < states.length; index += 1) {
      rows.push(
        await seedOperation({
          id: `31000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
          state: states[index],
          acceptedAt:
            states[index] === "accepted"
              ? new Date("2026-10-26T12:35:00.000Z")
              : null,
          steps: [{ ordinal: 0, kind: "campaign", state: "prepared" }],
        }),
      );
    }
    const before = await persistedSnapshot();
    for (let index = 0; index < rows.length; index += 1) {
      const response = await getStatus(workspaceA, rows[index]!.id);
      expect(response.status).toBe(200);
      expect((await responseData(response)).data).toMatchObject({
        state: states[index],
        acceptedAt:
          states[index] === "accepted" ? "2026-10-26T12:35:00.000Z" : null,
      });
    }
    expect(await persistedSnapshot()).toEqual(before);
  });

  it("returns all 1601 supported steps and observes the SQL lookahead bound", async () => {
    const created = await seedOperation({
      id: "32000000-0000-4000-8000-000000000001",
      steps: Array.from({ length: 1_601 }, (_, ordinal) => ({
        ordinal,
        kind: "campaign",
        state: "prepared",
      })),
    });
    const before = await persistedSnapshot();
    const response = await getStatus(workspaceA, created.id);
    expect(response.status).toBe(200);
    const steps = (await responseData(response)).data?.steps as Array<
      Record<string, unknown>
    >;
    expect(steps).toHaveLength(1_601);
    expect(steps[0]).toMatchObject({
      ordinal: 0,
      kind: "campaign",
      state: "prepared",
    });
    expect(steps.at(-1)).toMatchObject({
      ordinal: 1_600,
      kind: "campaign",
      state: "prepared",
    });
    expect(stepReadQueries.at(-1)?.query.toLowerCase()).toMatch(
      /limit\s+\$\d+/,
    );
    expect(stepReadQueries.at(-1)?.params).toContain(1_602);
    expect(await persistedSnapshot()).toEqual(before);
  });

  it("rejects overflow, empty, gapped and unknown-kind progress as one static conflict", async () => {
    const invalid = [
      await seedOperation({
        id: "33000000-0000-4000-8000-000000000001",
        steps: Array.from({ length: 1_602 }, (_, ordinal) => ({
          ordinal,
          kind: "campaign",
        })),
      }),
      await seedOperation({ id: "33000000-0000-4000-8000-000000000002" }),
      await seedOperation({
        id: "33000000-0000-4000-8000-000000000003",
        steps: [{ ordinal: 1, kind: "campaign" }],
      }),
      await seedOperation({
        id: "33000000-0000-4000-8000-000000000005",
        steps: [
          { ordinal: 0, kind: "campaign" },
          { ordinal: 2, kind: "ad_set" },
        ],
      }),
      await seedOperation({
        id: "33000000-0000-4000-8000-000000000004",
        steps: [{ ordinal: 0, kind: sentinel }],
      }),
    ];
    const before = await persistedSnapshot();
    for (const row of invalid) {
      const response = await getStatus(workspaceA, row.id);
      expect(response.status).toBe(409);
      const body = await responseData(response);
      expect(body.error).toEqual({
        code: "CONFLICT",
        message: "Stored operation progress is unavailable.",
        requestId: expect.any(String),
      });
      expect(body.data).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain(sentinel);
    }
    expect(await persistedSnapshot()).toEqual(before);

    const beforeConstraintAttempts = await persistedSnapshot();
    const boundedOperation = invalid[0]!;
    await expect(
      client!.query(
        `
      INSERT INTO advertising_operation_steps
        (workspace_id, operation_id, ordinal, kind, stable_provider_key, request_hash, request, state, fence)
      VALUES ($1,$2,-1,'campaign','negative-ordinal',$3,'{}'::jsonb,'prepared',1)
    `,
        [workspaceA, boundedOperation.id, "e".repeat(64)],
      ),
    ).rejects.toThrow();
    await expect(
      client!.query(
        `
      INSERT INTO advertising_operation_steps
        (workspace_id, operation_id, ordinal, kind, stable_provider_key, request_hash, request, state, fence)
      VALUES ($1,$2,0,'campaign','duplicate-ordinal',$3,'{}'::jsonb,'prepared',1)
    `,
        [workspaceA, boundedOperation.id, "e".repeat(64)],
      ),
    ).rejects.toThrow();
    expect(await persistedSnapshot()).toEqual(beforeConstraintAttempts);
  });

  it("keeps missing and foreign-parent operation lookups neutral and enforces canonical tenant parents", async () => {
    const local = await seedOperation({
      id: "34000000-0000-4000-8000-000000000001",
      steps: [{ ordinal: 0, kind: "campaign" }],
    });
    const workspaceBOperation = await seedOperation({
      id: "34000000-0000-4000-8000-000000000002",
      workspaceId: workspaceB,
      steps: [{ ordinal: 0, kind: "campaign" }],
    });
    const before = await persistedSnapshot();
    const missing = await getStatus(
      workspaceA,
      "34000000-0000-4000-8000-000000000099",
    );
    const crossTenant = await getStatus(workspaceA, workspaceBOperation.id);
    expect(missing.status).toBe(404);
    expect(crossTenant.status).toBe(404);
    const missingBody = await responseData(missing);
    const crossTenantBody = await responseData(crossTenant);
    expect(missingBody).toMatchObject({
      error: { code: "NOT_FOUND", message: "Resource not found" },
    });
    expect(crossTenantBody).toMatchObject({
      error: { code: "NOT_FOUND", message: "Resource not found" },
    });
    expect(missingBody.data).toBeUndefined();
    expect(crossTenantBody.data).toBeUndefined();
    const positive = await getStatus(workspaceA, local.id);
    expect((await responseData(positive)).data?.campaignId).toBe(
      local.campaignId,
    );
    const validB = await getStatus(workspaceB, workspaceBOperation.id);
    expect(validB.status).toBe(200);
    expect((await responseData(validB)).data?.id).toBe(workspaceBOperation.id);
    const queryOverride = await withOutboundBlocked(() =>
      operationStatusRoute(
        new Request(
          `https://app.example.test/api/advertising/${workspaceA}/operations/${local.id}?operationId=${workspaceBOperation.id}`,
        ),
      ),
    );
    expect((await responseData(queryOverride)).data?.id).toBe(local.id);
    // Invoke the exported GET handler directly with a body-bearing Request;
    // the production path selector remains the pathname alone.
    const bodyOverride = await withOutboundBlocked(() =>
      operationStatusRoute(
        new Request(
          `https://app.example.test/api/advertising/${workspaceA}/operations/${local.id}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ operationId: workspaceBOperation.id }),
          },
        ),
      ),
    );
    expect((await responseData(bodyOverride)).data?.id).toBe(local.id);
    expect(await persistedSnapshot()).toEqual(before);

    const invalidReviewId = randomUUID();
    await db.insert(advertisingSchema.advertisingReviews).values({
      id: invalidReviewId,
      workspaceId: workspaceA,
      campaignId: local.campaignId,
      actorId: ownerId,
      campaignRevision: 1,
      canonicalSnapshot: {},
      snapshotHash: "e".repeat(64),
      dependencyVersions: {},
      expiresAt: new Date("2026-10-27T00:00:00.000Z"),
    });
    const beforeFailedInsert = await persistedSnapshot();
    await expect(
      client!.query(
        `
      INSERT INTO advertising_operations
        (id, workspace_id, campaign_id, review_id, actor_id, request_key, request_hash,
         snapshot, snapshot_hash, account_revision, connection_revision, state)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'{}'::jsonb,$8,1,1,'queued')
    `,
        [
          randomUUID(),
          workspaceA,
          "60000000-0000-4000-8000-000000000002",
          invalidReviewId,
          ownerId,
          `bad-parent-${randomUUID()}`,
          "f".repeat(64),
          "e".repeat(64),
        ],
      ),
    ).rejects.toThrow();
    expect(await persistedSnapshot()).toEqual(beforeFailedInsert);
  });

  it("re-authorizes owner policy, transfer and foreign membership through actual Identity", async () => {
    // The existing Identity audit writer requires RFC-profile UUID bits; the
    // PostgreSQL-only UUID selector case is covered independently above.
    const operation = await seedOperation({
      id: "35000000-0000-4000-8000-000000000001",
      workspaceId: workspaceB,
      steps: [{ ordinal: 0, kind: "campaign" }],
    });
    const before = await persistedSnapshot();
    const ownerResponse = await getStatus(workspaceB, operation.id);
    expect(ownerResponse.status).toBe(200);

    fixture.clerkUserId = "clerk-status-member";
    const memberResponse = await getStatus(workspaceB, operation.id);
    expect(memberResponse.status).toBe(403);

    fixture.clerkUserId = "clerk-status-foreign";
    const foreignResponse = await getStatus(workspaceB, operation.id);
    expect(foreignResponse.status).toBe(404);
    expect(await persistedSnapshot()).toEqual(before);

    fixture.clerkUserId = "clerk-status-owner";
    const ownerActor = await requireActor();
    await transferOwnershipWithDb(
      db,
      ownerActor,
      workspaceB,
      successorOwnerId,
      1,
    );
    const beforeTransferredReads = await persistedSnapshot();
    fixture.clerkUserId = "clerk-status-owner";
    const transferredOldOwner = await getStatus(workspaceB, operation.id);
    expect(transferredOldOwner.status).toBe(403);
    fixture.clerkUserId = "clerk-status-successor";
    const transferredNewOwner = await getStatus(workspaceB, operation.id);
    expect(transferredNewOwner.status).toBe(200);
    expect((await responseData(transferredNewOwner)).data?.id).toBe(
      operation.id,
    );
    expect(await persistedSnapshot()).toEqual(beforeTransferredReads);
  });

  it("denies unauthenticated sessions and unknown Clerk users through actual Actor lookup", async () => {
    const operation = await seedOperation({
      id: "35500000-0000-4000-8000-000000000001",
      steps: [{ ordinal: 0, kind: "campaign" }],
    });
    const before = await persistedSnapshot();
    fixture.clerkUserId = null;
    const unauthenticated = await getStatus(workspaceA, operation.id);
    expect(unauthenticated.status).toBe(401);
    expect((await responseData(unauthenticated)).error?.code).toBe(
      "UNAUTHENTICATED",
    );
    fixture.clerkUserId = "clerk-status-unknown-user";
    const unknownUser = await getStatus(workspaceA, operation.id);
    expect(unknownUser.status).toBe(409);
    expect((await responseData(unknownUser)).error?.code).toBe("CONFLICT");
    expect(await persistedSnapshot()).toEqual(before);
  });

  it("rejects malformed path selectors before authentication or database access", async () => {
    fixture.clerkUserId = null;
    const beforeQueries = allQueries.length;
    const malformed = [
      request(
        "10000000-0000-4000-8000-000000000001",
        "400000000000-4000-8000-0000-000000000001",
      ),
      request(
        "100000000000-4000-8000-0000-000000000001",
        "30000000-0000-4000-8000-000000000001",
      ),
      request(
        "10000000-0000-4000-8000-00000000000z",
        "30000000-0000-4000-8000-000000000001",
      ),
      request(
        "10000000-0000-4000-8000-000000000001",
        "30000000-0000-4000-8000-00000000000z",
      ),
    ];
    for (const malformedRequest of malformed) {
      const response = await withOutboundBlocked(() =>
        operationStatusRoute(malformedRequest),
      );
      expect(response.status).toBe(400);
      expect((await responseData(response)).error?.code).toBe(
        "VALIDATION_ERROR",
      );
    }
    expect(allQueries).toHaveLength(beforeQueries);
  });

  it("returns a sanitized internal error when the persisted step query fails", async () => {
    const operation = await seedOperation({
      id: "36000000-0000-4000-8000-000000000001",
      steps: [{ ordinal: 0, kind: "campaign" }],
    });
    const before = await persistedSnapshot();
    await client!.exec(
      "ALTER TABLE advertising_operation_steps RENAME TO advertising_operation_steps_for_test",
    );
    try {
      const response = await getStatus(workspaceA, operation.id);
      expect(response.status).toBe(500);
      const body = await responseData(response);
      expect(body.error?.code).toBe("INTERNAL_ERROR");
      expect(body.data).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain(sentinel);
    } finally {
      await client!.exec(
        "ALTER TABLE advertising_operation_steps_for_test RENAME TO advertising_operation_steps",
      );
    }
    expect(await persistedSnapshot()).toEqual(before);
  });
});
