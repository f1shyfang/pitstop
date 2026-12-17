import { readFile } from "node:fs/promises";
import { Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";

const fixture = vi.hoisted(() => ({
  db: undefined as unknown,
  clerkUserId: "clerk-owner" as string | null,
}));
vi.mock("@/lib/db", () => ({ getDb: () => fixture.db }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkUserId,
    sessionId: fixture.clerkUserId ? "session-calendar-test" : null,
  }),
  currentUser: async () => null,
}));

import { GET as planningRoute } from "@/app/api/planning/[...segments]/route";
import { GET as calendarRoute } from "@/app/api/publishing/workspaces/[workspaceId]/calendar/route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const otherWorkspaceId = "00000000-0000-4000-8000-000000000099";
const ownerId = "00000000-0000-4000-8000-000000000002";
const memberId = "00000000-0000-4000-8000-000000000003";
const outsiderId = "00000000-0000-4000-8000-000000000004";
const firstAccountId = "10000000-0000-4000-8000-000000000001";
const otherAccountId = "10000000-0000-4000-8000-000000000099";
const migrationFiles = [
  "../../../../drizzle/0000_create_users.sql",
  "../../../../drizzle/0001_sudden_salo.sql",
  "../../../../drizzle/0002_identity_foundation.sql",
  "../../../../drizzle/0007_publishing.sql",
  "../../../../drizzle/0015_publishing_scheduling.sql",
].map((path) => fileURLToPath(new URL(path, import.meta.url)));
let engine: PGlite | undefined;
const isolatedEnvironmentKeys = [
  "TIKTOK_CLIENT_KEY",
  "TIKTOK_CLIENT_SECRET",
  "META_APP_ID",
  "META_APP_SECRET",
  "META_GRAPH_VERSION",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "LINKEDIN_CLIENT_ID",
  "LINKEDIN_CLIENT_SECRET",
  "LINKEDIN_VERSION",
  "PUBLISHING_KEYRING_ACTIVE_ID",
  "PUBLISHING_KEYRING_KEYS",
  "APP_ORIGIN",
];
let originalEnvironment: Map<string, string | undefined> | undefined;

function restoreEnvironment(): void {
  if (!originalEnvironment) return;
  for (const [key, value] of originalEnvironment) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  originalEnvironment = undefined;
}

async function responseData(response: Response) {
  return (await response.json()) as {
    data?: {
      workspaceId: string;
      from: string;
      to: string;
      displayTimeZone: string;
      coverage: { dateBasis: string; plannedDrafts: string };
      items: Array<Record<string, unknown>>;
      nextCursor: string | null;
    };
    error?: { code: string; message: string };
  };
}

function request(
  targetWorkspaceId = workspaceId,
  query = "from=2026-10-01T00%3A00%3A00Z&to=2026-10-02T00%3A00%3A00Z&timezone=UTC",
) {
  return new Request(
    `https://app.example.test/api/publishing/workspaces/${targetWorkspaceId}/calendar?${query}`,
  );
}

async function seedAccount(id: string, targetWorkspaceId = workspaceId) {
  await engine!.query(
    `INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
     VALUES ($1,$2,'instagram',$3,'Calendar fixture')`,
    [id, targetWorkspaceId, `subject-${id}`],
  );
}

async function seedPlacement(input: {
  id: string;
  targetWorkspaceId?: string;
  state?: string;
  currentRevision?: number;
  snapshots?: Array<{ revision: number; scheduledAt: string }>;
  accountId?: string;
  timeZone?: string;
  chosenOffset?: string;
}) {
  const wid = input.targetWorkspaceId ?? workspaceId;
  const currentRevision = input.currentRevision ?? 1;
  const accountId = input.accountId ?? firstAccountId;
  await engine!.query(
    `INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,state,current_revision,created_by)
     VALUES ($1,$2,$3,repeat('a',64),$4,$5,$6)`,
    [
      input.id,
      wid,
      input.id,
      input.state ?? "scheduled",
      currentRevision,
      ownerId,
    ],
  );
  for (const snapshot of input.snapshots ?? []) {
    await engine!.query(
      `INSERT INTO publishing_placement_snapshots(
        workspace_id,placement_id,revision,creative_version_id,media_id,media_sha256,media_bytes,
        media_content_type,account_id,mode,caption,audience,disclosures,disclosure_policy_revision,
        source_revision,provider_options,scheduled_at,time_zone,chosen_offset,snapshot_digest
      ) VALUES ($1,$2,$3,$4,$5,repeat('b',64),1,'image/png',$6,'instagram_reels','fixture','public',
        '[]'::jsonb,1,1,'{}'::jsonb,$7::timestamptz,$8,$9,repeat('c',64))`,
      [
        wid,
        input.id,
        snapshot.revision,
        `20000000-0000-4000-8000-${String(snapshot.revision).padStart(12, "0")}`,
        `30000000-0000-4000-8000-${String(snapshot.revision).padStart(12, "0")}`,
        accountId,
        snapshot.scheduledAt,
        input.timeZone ?? "UTC",
        input.chosenOffset ?? "+00:00",
      ],
    );
  }
}

async function countUnchangedDomainRows() {
  const result = await engine!.query<{
    audit: number;
    jobs: number;
    attempts: number;
    commands: number;
    allowanceDays: number;
    allowanceReservations: number;
    credentials: number;
  }>(`
    SELECT
      (SELECT count(*)::int FROM identity_audit_events) AS audit,
      (SELECT count(*)::int FROM publishing_jobs) AS jobs,
      (SELECT count(*)::int FROM publishing_attempts) AS attempts,
      (SELECT count(*)::int FROM publishing_commands) AS commands,
      (SELECT count(*)::int FROM publishing_allowance_days) AS "allowanceDays",
      (SELECT count(*)::int FROM publishing_allowance_reservations) AS "allowanceReservations",
      (SELECT count(*)::int FROM publishing_credential_vault) AS credentials
  `);
  return result.rows[0];
}

async function withOutboundBlocked<T>(run: () => Promise<T>): Promise<T> {
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  const socketDescriptor = Object.getOwnPropertyDescriptor(
    Socket.prototype,
    "connect",
  );
  let fetchCalls = 0;
  let socketCalls = 0;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async () => {
      fetchCalls += 1;
      throw new Error("Calendar GET attempted outbound fetch.");
    },
  });
  Object.defineProperty(Socket.prototype, "connect", {
    configurable: true,
    writable: true,
    value: (..._args: unknown[]) => {
      socketCalls += 1;
      throw new Error("Calendar GET attempted outbound socket activity.");
    },
  });
  try {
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

beforeEach(async () => {
  originalEnvironment = new Map(
    isolatedEnvironmentKeys.map((key) => [key, process.env[key]]),
  );
  for (const key of isolatedEnvironmentKeys) delete process.env[key];
  try {
    engine = new PGlite();
    for (const path of migrationFiles) {
      const migration = await readFile(path, "utf8");
      await engine.exec(
        migration.replace(/^--> statement-breakpoint\s*$/gm, ""),
      );
    }
    fixture.db = drizzle(engine);
    fixture.clerkUserId = "clerk-owner";
    await applyPublishingConnectionComponentColumns(engine);
    await engine.exec("BEGIN");
    await engine.query(
      "INSERT INTO users(id,email,clerk_user_id) VALUES ($1,'owner@example.test','clerk-owner'),($2,'member@example.test','clerk-member'),($3,'outside@example.test','clerk-outsider')",
      [ownerId, memberId, outsiderId],
    );
    await engine.query(
      "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES ($1,'Calendar A',$2),($3,'Calendar B',$2)",
      [workspaceId, ownerId, otherWorkspaceId],
    );
    await engine.query(
      "INSERT INTO identity_memberships(workspace_id,user_id) VALUES ($1,$2),($1,$3),($4,$2)",
      [workspaceId, ownerId, memberId, otherWorkspaceId],
    );
    await engine.exec("COMMIT");
    await seedAccount(firstAccountId);
    await seedAccount(otherAccountId, otherWorkspaceId);
  } catch (error) {
    try {
      await engine?.close();
    } finally {
      engine = undefined;
      restoreEnvironment();
    }
    throw error;
  }
});

afterEach(async () => {
  fixture.db = undefined;
  fixture.clerkUserId = "clerk-owner";
  try {
    await engine?.close();
  } finally {
    engine = undefined;
    restoreEnvironment();
  }
});

describe("authenticated Publishing snapshot calendar GET", () => {
  it("delegates the mounted Planning month with exact tenant-scoped cursor paging", async () => {
    if (!engine) throw new Error("Missing Calendar database");
    vi.stubEnv(
      "PLANNING_CURSOR_SECRET",
      "controlled-calendar-cursor-proof-0001",
    );
    try {
      await engine.query(
        "INSERT INTO identity_preferences(user_id,timezone,version) VALUES ($1,'Australia/Sydney',7),($2,'Australia/Sydney',7)",
        [ownerId, memberId],
      );
      const first = "40000000-0000-4000-8000-000000000031";
      const second = "40000000-0000-4000-8000-000000000032";
      const last = "40000000-0000-4000-8000-000000000033";
      await seedPlacement({
        id: first,
        snapshots: [
          { revision: 1, scheduledAt: "2026-09-30T14:00:00.000001Z" },
        ],
      });
      await seedPlacement({
        id: second,
        snapshots: [
          { revision: 1, scheduledAt: "2026-09-30T14:00:00.000001Z" },
        ],
      });
      await seedPlacement({
        id: last,
        snapshots: [
          { revision: 1, scheduledAt: "2026-10-31T12:59:59.999999Z" },
        ],
      });
      await seedPlacement({
        id: "40000000-0000-4000-8000-000000000034",
        snapshots: [
          { revision: 1, scheduledAt: "2026-09-30T13:59:59.999999Z" },
        ],
      });
      await seedPlacement({
        id: "40000000-0000-4000-8000-000000000035",
        currentRevision: 2,
        snapshots: [
          { revision: 1, scheduledAt: "2026-10-01T01:00:00Z" },
          { revision: 2, scheduledAt: "2026-10-31T13:00:00Z" },
        ],
      });
      await seedPlacement({
        id: "40000000-0000-4000-8000-000000000036",
        state: "draft",
      });
      await seedPlacement({
        id: "40000000-0000-4000-8000-000000000037",
        targetWorkspaceId: otherWorkspaceId,
        accountId: otherAccountId,
        snapshots: [{ revision: 1, scheduledAt: "2026-10-02T00:00:00Z" }],
      });
      const before = await countUnchangedDomainRows();
      const planning = (query: Record<string, string> = {}) =>
        planningRoute(
          new Request(
            `https://app.example.test/api/planning/calendar?${new URLSearchParams(
              {
                workspaceId,
                month: "2026-10",
                pageSize: "1",
                ...query,
              },
            )}`,
          ),
        );
      const initial = await withOutboundBlocked(() => planning());
      expect(initial.status).toBe(200);
      const page = (await initial.json()).data;
      expect(page).toMatchObject({
        month: "2026-10",
        timezone: "Australia/Sydney",
        preferenceVersion: 7,
        coverage: { publishing: "available" },
        items: [
          {
            source: "publishing",
            id: first,
            status: "scheduled",
            campaignId: null,
            title: "fixture",
            sourceVersion: "1",
            accountRef: { kind: "organic", id: firstAccountId },
            href: `/strategy/calendar?month=2026-10&placementId=${first}`,
          },
        ],
      });
      expect(page.nextCursor).toEqual(expect.any(String));
      const secondResponse = await planning({ cursor: page.nextCursor });
      expect(secondResponse.status).toBe(200);
      const secondPage = (await secondResponse.json()).data;
      expect(secondPage.items.map((item: { id: string }) => item.id)).toEqual([
        second,
      ]);
      const lastResponse = await planning({ cursor: secondPage.nextCursor });
      expect(lastResponse.status).toBe(200);
      expect((await lastResponse.json()).data).toMatchObject({
        items: [{ id: last }],
        nextCursor: null,
      });

      const rejects = async (query: Record<string, string> = {}) => {
        const response = await planning({ cursor: page.nextCursor, ...query });
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({
          error: { code: "VALIDATION_ERROR" },
        });
      };
      await rejects({ workspaceId: otherWorkspaceId });
      await rejects({ month: "2026-11" });
      await rejects({ cursor: `${page.nextCursor}x` });
      fixture.clerkUserId = "clerk-member";
      await rejects();
      fixture.clerkUserId = "clerk-owner";
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 3_600_001);
      try {
        await rejects();
      } finally {
        clock.mockRestore();
      }
      await engine.query(
        "UPDATE identity_preferences SET version=8 WHERE user_id=$1",
        [ownerId],
      );
      await rejects();
      expect(await countUnchangedDomainRows()).toEqual(before);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("binds the preferred calendar read to the authenticated actor's saved timezone and version", async () => {
    fixture.clerkUserId = "clerk-member";
    await engine!.query(
      "INSERT INTO identity_preferences(user_id,timezone,version) VALUES ($1,'UTC',7),($2,'Australia/Sydney',7)",
      [ownerId, memberId],
    );
    const query = "from=2026-10-01T00:00:00Z&to=2026-10-02T00:00:00Z";
    const requested = (timezone: string, version?: number) =>
      calendarRoute(
        request(
          workspaceId,
          `${query}&timezone=${encodeURIComponent(timezone)}${version === undefined ? "" : `&preferenceVersion=${version}`}`,
        ),
      );
    const response = await requested("Australia/Sydney", 7);
    expect(response.status).toBe(200);
    expect(await responseData(response)).toMatchObject({
      data: { displayTimeZone: "Australia/Sydney", preferenceVersion: 7 },
    });

    const wrongActorZone = await requested("UTC", 7);
    expect(wrongActorZone.status).toBe(409);
    expect(await responseData(wrongActorZone)).toMatchObject({
      error: { code: "CONFLICT", fields: { preferenceVersion: "stale" } },
    });

    await engine!.query(
      "UPDATE identity_preferences SET timezone='Pacific/Auckland',version=8 WHERE user_id=$1",
      [memberId],
    );
    expect((await requested("Australia/Sydney", 7)).status).toBe(409);
    const refreshed = await requested("Pacific/Auckland", 8);
    expect(await responseData(refreshed)).toMatchObject({
      data: { displayTimeZone: "Pacific/Auckland", preferenceVersion: 8 },
    });

    await engine!.query(
      "UPDATE identity_preferences SET timezone='Invalid/Zone',version=9 WHERE user_id=$1",
      [memberId],
    );
    const unavailable = await requested("UTC", 9);
    expect(unavailable.status).toBe(409);
    expect(await responseData(unavailable)).toMatchObject({
      error: { code: "CONFLICT", fields: { timezone: "unavailable" } },
    });

    const temporaryOverride = await responseData(await requested("UTC"));
    expect(temporaryOverride.data?.displayTimeZone).toBe("UTC");
    expect(temporaryOverride.data).not.toHaveProperty("preferenceVersion");
  });

  it("reads current persisted snapshots in a stable microsecond keyset without provider credentials", async () => {
    const ids = [
      "40000000-0000-4000-8000-000000000001",
      // PostgreSQL permits non-RFC UUID version/variant bits; the cursor must
      // round-trip the exact last key on this nonterminal page.
      "40000000-0000-4000-8000-000000000002",
      "40000001-0000-0000-0000-000000000003",
      "40000000-0000-4000-8000-000000000004",
      "40000000-0000-4000-8000-000000000005",
      "40000000-0000-4000-8000-000000000006",
      "40000000-0000-4000-8000-000000000007",
    ];
    await seedPlacement({
      id: ids[0]!,
      state: "awaiting_user_action",
      snapshots: [{ revision: 1, scheduledAt: "2026-09-30T23:59:59.999999Z" }],
    });
    await seedPlacement({
      id: ids[1]!,
      state: "blocked",
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T00:00:00.000000Z" }],
    });
    await seedPlacement({
      id: ids[2]!,
      state: "failed",
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T00:00:00.000000Z" }],
    });
    await seedPlacement({
      id: ids[3]!,
      state: "dispatching",
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T00:00:00.000001Z" }],
    });
    await seedPlacement({
      id: ids[4]!,
      state: "cancelled",
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T23:59:59.999999Z" }],
    });
    await seedPlacement({
      id: ids[5]!,
      state: "published",
      snapshots: [{ revision: 1, scheduledAt: "2026-10-02T00:00:00.000000Z" }],
    });
    await seedPlacement({ id: ids[6]!, state: "draft" });
    const foreignId = "49000000-0000-4000-8000-000000000001";
    await seedPlacement({
      id: foreignId,
      targetWorkspaceId: otherWorkspaceId,
      accountId: otherAccountId,
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T00:00:00.000000Z" }],
    });
    const before = await countUnchangedDomainRows();

    const first = await withOutboundBlocked(() =>
      calendarRoute(
        request(
          workspaceId,
          "from=2026-10-01T00%3A00%3A00.000000Z&to=2026-10-02T00%3A00%3A00.000000Z&timezone=UTC&limit=2",
        ),
      ),
    );
    expect(first.status).toBe(200);
    const firstPage = (await responseData(first)).data!;
    expect(firstPage).toMatchObject({
      workspaceId,
      from: "2026-10-01T00:00:00.000000Z",
      to: "2026-10-02T00:00:00.000000Z",
      displayTimeZone: "UTC",
      coverage: {
        dateBasis: "current_snapshot_scheduled_at",
        plannedDrafts: "dated_current_snapshots",
      },
    });
    expect(firstPage.items.map((item) => item.placementId)).toEqual([
      ids[1],
      ids[2],
    ]);
    expect(firstPage.items.map((item) => item.scheduledAt)).toEqual([
      "2026-10-01T00:00:00.000000Z",
      "2026-10-01T00:00:00.000000Z",
    ]);
    expect(firstPage.nextCursor).toBeTruthy();

    const second = await withOutboundBlocked(() =>
      calendarRoute(
        request(
          workspaceId,
          `from=2026-10-01T00%3A00%3A00.000000Z&to=2026-10-02T00%3A00%3A00.000000Z&timezone=UTC&limit=2&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
        ),
      ),
    );
    expect(second.status).toBe(200);
    const secondPage = (await responseData(second)).data!;
    expect(secondPage.items.map((item) => item.placementId)).toEqual([
      ids[3],
      ids[4],
    ]);
    expect(secondPage.nextCursor).toBeNull();
    expect(await countUnchangedDomainRows()).toEqual(before);
  });

  it("enforces the half-open boundary at microsecond precision and rejects nanoseconds before SQL", async () => {
    const id = "41000000-0000-4000-8000-000000000001";
    await seedPlacement({
      id,
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T12:00:00.000001Z" }],
    });
    const atFrom = await calendarRoute(
      request(
        workspaceId,
        "from=2026-10-01T12%3A00%3A00.000001Z&to=2026-10-01T12%3A00%3A00.000002Z&timezone=UTC",
      ),
    );
    expect(
      (await responseData(atFrom)).data?.items.map((item) => item.placementId),
    ).toEqual([id]);
    const afterFrom = await calendarRoute(
      request(
        workspaceId,
        "from=2026-10-01T12%3A00%3A00.000002Z&to=2026-10-01T12%3A00%3A00.000003Z&timezone=UTC",
      ),
    );
    expect((await responseData(afterFrom)).data?.items).toEqual([]);
    const atTo = await calendarRoute(
      request(
        workspaceId,
        "from=2026-10-01T12%3A00%3A00.000000Z&to=2026-10-01T12%3A00%3A00.000001Z&timezone=UTC",
      ),
    );
    expect((await responseData(atTo)).data?.items).toEqual([]);
    const afterTo = await calendarRoute(
      request(
        workspaceId,
        "from=2026-10-01T12%3A00%3A00.000000Z&to=2026-10-01T12%3A00%3A00.000002Z&timezone=UTC",
      ),
    );
    expect(
      (await responseData(afterTo)).data?.items.map((item) => item.placementId),
    ).toEqual([id]);
    for (const invalidQuery of [
      "from=2026-10-01T12%3A00%3A00.000001001Z&to=2026-10-01T12%3A00%3A00.000002Z&timezone=UTC",
      "from=2026-10-01T12%3A00%3A00.000000Z&to=2026-10-01T12%3A00%3A00.000001001Z&timezone=UTC",
    ]) {
      const invalid = await calendarRoute(request(workspaceId, invalidQuery));
      expect(invalid.status).toBe(400);
      expect((await responseData(invalid)).error?.code).toBe(
        "VALIDATION_ERROR",
      );
    }
  });

  it("returns a fresh authorized workspace B snapshot and omits historical-only revisions", async () => {
    const freshB = "42000000-0000-4000-8000-000000000001";
    const staleRevision = "42000000-0000-4000-8000-000000000002";
    await seedPlacement({
      id: freshB,
      targetWorkspaceId: otherWorkspaceId,
      accountId: otherAccountId,
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T08:00:00.000001Z" }],
    });
    await seedPlacement({
      id: staleRevision,
      targetWorkspaceId: otherWorkspaceId,
      currentRevision: 2,
      accountId: otherAccountId,
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T08:00:00.000002Z" }],
    });

    const response = await calendarRoute(request(otherWorkspaceId));
    expect(response.status).toBe(200);
    const page = (await responseData(response)).data!;
    expect(page.workspaceId).toBe(otherWorkspaceId);
    expect(page.items.map((item) => item.placementId)).toEqual([freshB]);
  });

  it("changes display dates with the selected zone while preserving stored schedule and cursor facts", async () => {
    const firstId = "43000000-0000-4000-8000-000000000001";
    const secondId = "43000000-0000-4000-8000-000000000002";
    await seedPlacement({
      id: firstId,
      snapshots: [{ revision: 1, scheduledAt: "2026-01-01T14:00:00.000001Z" }],
    });
    await seedPlacement({
      id: secondId,
      snapshots: [{ revision: 1, scheduledAt: "2026-01-01T15:00:00.000001Z" }],
    });

    const utc = await calendarRoute(
      request(
        workspaceId,
        "from=2026-01-01T00%3A00%3A00.000000Z&to=2026-01-03T00%3A00%3A00.000000Z&timezone=UTC&limit=1",
      ),
    );
    const sydney = await calendarRoute(
      request(
        workspaceId,
        "from=2026-01-01T00%3A00%3A00.000000Z&to=2026-01-03T00%3A00%3A00.000000Z&timezone=Australia%2FSydney&limit=1",
      ),
    );
    expect(utc.status).toBe(200);
    expect(sydney.status).toBe(200);
    const utcPage = (await responseData(utc)).data!;
    const sydneyPage = (await responseData(sydney)).data!;
    expect(utcPage.items[0]).toMatchObject({
      placementId: firstId,
      scheduledAt: "2026-01-01T14:00:00.000001Z",
      displayDate: "2026-01-01",
    });
    expect(sydneyPage.items[0]).toMatchObject({
      placementId: firstId,
      scheduledAt: "2026-01-01T14:00:00.000001Z",
      displayDate: "2026-01-02",
    });
    const decodeCursorFacts = (cursor: string | null) => {
      expect(cursor).toBeTruthy();
      const payload = JSON.parse(
        Buffer.from(cursor!, "base64url").toString("utf8"),
      ) as {
        scheduledAt: string;
        placementId: string;
      };
      return {
        scheduledAt: payload.scheduledAt,
        placementId: payload.placementId,
      };
    };
    expect(decodeCursorFacts(utcPage.nextCursor)).toEqual({
      scheduledAt: "2026-01-01T14:00:00.000001Z",
      placementId: firstId,
    });
    expect(decodeCursorFacts(sydneyPage.nextCursor)).toEqual({
      scheduledAt: "2026-01-01T14:00:00.000001Z",
      placementId: firstId,
    });
  });

  it("uses only the current snapshot revision and excludes unsnapshotted drafts", async () => {
    const ids = [
      "42000000-0000-4000-8000-000000000001",
      "42000000-0000-4000-8000-000000000002",
      "42000000-0000-4000-8000-000000000003",
    ];
    await seedPlacement({
      id: ids[0]!,
      state: "scheduled",
      currentRevision: 2,
      snapshots: [
        { revision: 1, scheduledAt: "2026-10-01T12:00:00.000000Z" },
        { revision: 2, scheduledAt: "2026-10-03T12:00:00.000000Z" },
      ],
    });
    await seedPlacement({
      id: ids[1]!,
      state: "draft",
      currentRevision: 2,
      snapshots: [
        { revision: 1, scheduledAt: "2026-10-03T12:00:00.000000Z" },
        { revision: 2, scheduledAt: "2026-10-01T12:00:00.000000Z" },
      ],
    });
    await seedPlacement({ id: ids[2]!, state: "draft" });
    const response = await calendarRoute(request());
    expect((await responseData(response)).data?.items).toEqual([
      expect.objectContaining({
        placementId: ids[1],
        revision: 2,
        state: "draft",
      }),
    ]);
  });

  it("re-authorizes every page and rejects foreign or unauthenticated workspace access", async () => {
    const id = "43000000-0000-4000-8000-000000000001";
    const id2 = "43000000-0000-4000-8000-000000000002";
    await seedPlacement({
      id,
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T12:00:00.000000Z" }],
    });
    await seedPlacement({
      id: id2,
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T13:00:00.000000Z" }],
    });
    const owner = await calendarRoute(request());
    expect(owner.status).toBe(200);
    fixture.clerkUserId = "clerk-member";
    const member = await calendarRoute(
      request(
        workspaceId,
        "from=2026-10-01T00%3A00%3A00Z&to=2026-10-02T00%3A00%3A00Z&timezone=UTC&limit=1",
      ),
    );
    expect(member.status).toBe(200);
    const memberPage = (await responseData(member)).data!;
    expect(memberPage.nextCursor).toBeTruthy();
    fixture.clerkUserId = "clerk-owner";
    const foreignCursor = await calendarRoute(
      request(
        otherWorkspaceId,
        `from=${encodeURIComponent(memberPage.from)}&to=${encodeURIComponent(memberPage.to)}&timezone=${memberPage.displayTimeZone}&limit=1&cursor=${encodeURIComponent(memberPage.nextCursor!)}`,
      ),
    );
    expect(foreignCursor.status).toBe(400);
    fixture.clerkUserId = "clerk-outsider";
    expect((await calendarRoute(request())).status).toBe(404);
    fixture.clerkUserId = null;
    expect((await calendarRoute(request())).status).toBe(401);
    fixture.clerkUserId = "clerk-member";
    await engine!.query(
      "DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2",
      [workspaceId, memberId],
    );
    const stalePage = await calendarRoute(
      request(
        workspaceId,
        `from=${encodeURIComponent(memberPage.from)}&to=${encodeURIComponent(memberPage.to)}&timezone=${memberPage.displayTimeZone}&limit=1&cursor=${encodeURIComponent(memberPage.nextCursor!)}`,
      ),
    );
    expect(stalePage.status).toBe(404);
  });

  it("projects DST folds, UTC microseconds, and UTC-year boundary dates through the actual route", async () => {
    const foldA = "44000000-0000-4000-8000-000000000001";
    const foldB = "44000000-0000-4000-8000-000000000002";
    await seedPlacement({
      id: foldA,
      snapshots: [{ revision: 1, scheduledAt: "2026-04-04T15:30:00.000001Z" }],
    });
    await seedPlacement({
      id: foldB,
      snapshots: [{ revision: 1, scheduledAt: "2026-04-04T16:30:00.000001Z" }],
    });
    const foldQuery =
      "from=2026-04-04T00%3A00%3A00.000000Z&to=2026-04-06T00%3A00%3A00.000000Z&timezone=Australia%2FSydney";
    const foldResponse = await calendarRoute(request(workspaceId, foldQuery));
    const folds = (await responseData(foldResponse)).data!.items;
    expect(folds.map((item) => item.displayTime)).toEqual([
      "02:30:00.000001",
      "02:30:00.000001",
    ]);
    expect(folds.map((item) => item.displayOffset)).toEqual([
      "+11:00",
      "+10:00",
    ]);
    const low = "45000000-0000-4000-8000-000000000001";
    const high = "45000000-0000-4000-8000-000000000002";
    await seedPlacement({
      id: low,
      snapshots: [{ revision: 1, scheduledAt: "0001-01-01T00:00:00.000000Z" }],
    });
    await seedPlacement({
      id: high,
      snapshots: [{ revision: 1, scheduledAt: "9999-12-31T12:00:00.000000Z" }],
    });
    const yearOne = await calendarRoute(
      request(
        workspaceId,
        "from=0001-01-01T00%3A00%3A00.000000Z&to=0001-01-01T00%3A00%3A00.000001Z&timezone=UTC",
      ),
    );
    expect((await responseData(yearOne)).data?.items[0]).toMatchObject({
      placementId: low,
      scheduledAt: "0001-01-01T00:00:00.000000Z",
    });
    const year9999 = await calendarRoute(
      request(
        workspaceId,
        "from=9999-12-31T12%3A00%3A00.000000Z&to=9999-12-31T12%3A00%3A00.000001Z&timezone=Pacific%2FKiritimati",
      ),
    );
    expect((await responseData(year9999)).data?.items[0]).toMatchObject({
      placementId: high,
      scheduledAt: "9999-12-31T12:00:00.000000Z",
      displayDate: "+010000-01-01",
    });
  });
});

it("filters publication state before the 100-row cutoff and retains bounded current-state continuation", async () => {
  for (let index = 1; index <= 100; index++)
    await seedPlacement({
      id: `41000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      state: "scheduled",
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T01:00:00.000000Z" }],
    });
  const first = "42000000-0000-4000-8000-000000000001",
    second = "42000000-0000-4000-8000-000000000002";
  for (const id of [first, second])
    await seedPlacement({
      id,
      state: "failed",
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T02:00:00.000001Z" }],
    });
  const before = await countUnchangedDomainRows();
  const base =
    "from=2026-10-01T00%3A00%3A00Z&to=2026-10-02T00%3A00%3A00Z&timezone=UTC";
  const legacy = await withOutboundBlocked(() =>
    calendarRoute(request(workspaceId, `${base}&limit=100`)),
  );
  const old = await responseData(legacy);
  expect(legacy.status).toBe(200);
  expect(old.data?.items).toHaveLength(100);
  expect(old.data).not.toHaveProperty("state");
  expect(old.data?.items.every((item) => item.state === "scheduled")).toBe(
    true,
  );
  const response = await withOutboundBlocked(() =>
    calendarRoute(request(workspaceId, `${base}&limit=1&state=failed`)),
  );
  expect(response.status).toBe(200);
  const initial = await responseData(response);
  expect(initial.data).toMatchObject({
    state: "failed",
    items: [{ placementId: first, state: "failed" }],
  });
  expect(initial.data?.nextCursor).toBeTruthy();
  for (const suffix of ["state=scheduled&", ""]) {
    const wrong = await calendarRoute(
      request(
        workspaceId,
        `${base}&${suffix}cursor=${encodeURIComponent(initial.data?.nextCursor ?? "")}`,
      ),
    );
    expect(wrong.status).toBe(400);
  }
  const next = await withOutboundBlocked(() =>
    calendarRoute(
      request(
        workspaceId,
        `${base}&limit=1&state=failed&cursor=${encodeURIComponent(initial.data?.nextCursor ?? "")}`,
      ),
    ),
  );
  expect(next.status).toBe(200);
  expect((await responseData(next)).data).toMatchObject({
    items: [{ placementId: second, state: "failed" }],
    nextCursor: null,
  });
  expect(await countUnchangedDomainRows()).toEqual(before);
});
it("reads each existing state from current dated snapshots and rejects invalid or cross-filter reads without effects", async () => {
  const states = [
    "draft",
    "scheduled",
    "dispatching",
    "processing",
    "awaiting_user_action",
    "published",
    "blocked",
    "failed",
    "outcome_unknown",
    "cancelled",
  ];
  for (const [index, state] of states.entries())
    await seedPlacement({
      id: `43000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      state,
      snapshots: [{ revision: 1, scheduledAt: "2026-10-01T01:00:00.000001Z" }],
    });
  await seedPlacement({
    id: "44000000-0000-4000-8000-000000000001",
    state: "draft",
  });
  const before = await countUnchangedDomainRows();
  const base =
    "from=2026-10-01T00%3A00%3A00Z&to=2026-10-02T00%3A00%3A00Z&timezone=UTC";
  for (const state of states) {
    const response = await withOutboundBlocked(() =>
      calendarRoute(request(workspaceId, `${base}&state=${state}`)),
    );
    expect(response.status).toBe(200);
    const value = (await responseData(response)).data;
    expect(value).toMatchObject({ state, items: [{ state }] });
    expect(value?.items).toHaveLength(1);
  }
  for (const suffix of [
    "state=all",
    "state=ready",
    "state=",
    "state=failed&state=failed",
    "state=failed&state=scheduled",
  ]) {
    expect(
      (await calendarRoute(request(workspaceId, `${base}&${suffix}`))).status,
    ).toBe(400);
  }
  const first = await responseData(
    await calendarRoute(request(workspaceId, `${base}&limit=1`)),
  );
  expect(first.data?.nextCursor).toBeTruthy();
  expect(
    (
      await calendarRoute(
        request(
          workspaceId,
          `${base}&state=failed&cursor=${encodeURIComponent(first.data?.nextCursor ?? "")}`,
        ),
      )
    ).status,
  ).toBe(400);
  fixture.clerkUserId = "clerk-outsider";
  expect(
    (await calendarRoute(request(workspaceId, `${base}&state=failed`))).status,
  ).toBe(404);
  fixture.clerkUserId = "clerk-member";
  expect(
    (await calendarRoute(request(workspaceId, `${base}&state=failed`))).status,
  ).toBe(200);
  fixture.clerkUserId = null;
  expect(
    (await calendarRoute(request(workspaceId, `${base}&state=failed`))).status,
  ).toBe(401);
  expect(await countUnchangedDomainRows()).toEqual(before);
});
