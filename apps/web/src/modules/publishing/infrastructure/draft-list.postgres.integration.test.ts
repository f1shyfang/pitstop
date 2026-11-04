import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  makeDraftListPage,
  parseDraftListQuery,
} from "../application/draft-list";
import { PublishingRepository } from "./repository";
import * as schema from "./schema";

const databaseUrl = process.env.SLOWLANE_SCHEDULING_TEST_DATABASE_URL;
const attestedDataDirectory = process.env.SLOWLANE_SCHEDULING_TEST_DATA_DIR;
if (Boolean(databaseUrl) !== Boolean(attestedDataDirectory)) {
  throw new Error(
    "Set both SLOWLANE_SCHEDULING_TEST_DATABASE_URL and SLOWLANE_SCHEDULING_TEST_DATA_DIR to run native draft-list tests.",
  );
}
const explicitlyConfigured = Boolean(databaseUrl && attestedDataDirectory);
const client = databaseUrl
  ? postgres(databaseUrl, { max: 4, prepare: false, connect_timeout: 5 })
  : null;
const db = client ? drizzle(client, { schema }) : null;

type Fixture = {
  workspaceId: string;
  ownerId: string;
  member: Actor;
};

function actor(userId: string): Actor {
  return {
    userId,
    clerkUserId: `native-${userId}`,
    sessionId: `native-session-${userId}`,
  } as unknown as Actor;
}

async function createFixture(): Promise<Fixture> {
  if (!client) throw new Error("Native PostgreSQL target was not configured");
  const workspaceId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  await client.begin(async (connection) => {
    await connection`INSERT INTO users(id,email) VALUES
      (${ownerId},${`${ownerId}@draft-list.test`}),
      (${memberId},${`${memberId}@draft-list.test`})`;
    await connection`INSERT INTO identity_workspaces(id,name,owner_user_id)
      VALUES (${workspaceId},'Native draft-list fixture',${ownerId})`;
    await connection`INSERT INTO identity_memberships(workspace_id,user_id)
      VALUES (${workspaceId},${ownerId}),(${workspaceId},${memberId})`;
  });
  return { workspaceId, ownerId, member: actor(memberId) };
}

async function cleanupFixture(fixture: Fixture) {
  if (!client) return;
  await client.begin(async (connection) => {
    await connection`DELETE FROM publishing_placements WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM identity_audit_events WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM identity_memberships WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM identity_workspaces WHERE id=${fixture.workspaceId}`;
    await connection`DELETE FROM users WHERE id=${fixture.ownerId} OR id=${fixture.member.userId}`;
  });
}

async function insertPlacements(fixture: Fixture) {
  if (!client) throw new Error("Native PostgreSQL target was not configured");
  const rows = [
    {
      id: "00000000-0000-0000-0000-00000000000a",
      at: "2026-11-04T01:02:03.123000Z",
    },
    {
      id: "00000000-0000-0000-0000-000000000002",
      at: "2026-11-04T01:02:03.123456Z",
    },
    {
      id: "00000000-0000-0000-0000-000000000001",
      at: "2026-11-04T01:02:03.123456Z",
    },
    {
      id: "00000000-0000-0000-0000-000000000004",
      at: "2026-11-04T01:02:03.123455Z",
    },
    {
      id: "00000000-0000-0000-0000-000000000003",
      at: "2026-11-04T01:02:03.123001Z",
    },
  ];
  for (const row of rows) {
    await client`INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,created_by,updated_at)
      VALUES (${row.id}::uuid,${fixture.workspaceId}::uuid,${randomUUID()}::uuid,'native-draft-list',${fixture.ownerId}::uuid,${row.at}::timestamptz)`;
  }
}

async function rawExpected(fixture: Fixture) {
  if (!client) throw new Error("Native PostgreSQL target was not configured");
  return client<{ id: string; state: string; updatedAt: string }[]>`
    SELECT id::text AS id,state,
      to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
    FROM publishing_placements WHERE workspace_id=${fixture.workspaceId}::uuid
    ORDER BY updated_at DESC,id DESC
  `;
}

describe.skipIf(!explicitlyConfigured)(
  "Publishing native draft-list precision",
  () => {
    beforeAll(async () => {
      if (!client || !attestedDataDirectory)
        throw new Error("Native target was not configured");
      const [server] = await client<{ data_directory: string }[]>`
      SELECT current_setting('data_directory') AS data_directory
    `;
      if (!server) throw new Error("PostgreSQL data directory was unavailable");
      expect(await realpath(server.data_directory)).toBe(
        await realpath(attestedDataDirectory),
      );
    });

    afterAll(async () => {
      if (client) await client.end({ timeout: 5 });
    });

    it("traverses native microseconds and UUID ties through real Identity admission", async () => {
      if (!client) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      try {
        await insertPlacements(fixture);
        const expected = await rawExpected(fixture);
        const actual: Array<{ id: string; state: string; updatedAt: string }> =
          [];
        let cursor: string | null = null;
        for (
          let pageNumber = 0;
          pageNumber < expected.length;
          pageNumber += 1
        ) {
          const query = parseDraftListQuery(
            new URLSearchParams(
              cursor
                ? `limit=1&cursor=${encodeURIComponent(cursor)}`
                : "limit=1",
            ),
            fixture.workspaceId,
          );
          if (!db) throw new Error("Native target was not configured");
          const page = await db.transaction(async (transaction) => {
            const tx = transaction as unknown as AppTx;
            await requireWorkspaceInTransaction(
              tx,
              fixture.member,
              fixture.workspaceId,
              "member",
            );
            const repository = new PublishingRepository(
              tx,
              fixture.workspaceId,
            );
            const rows = await repository.listDrafts(query);
            return makeDraftListPage(query, rows);
          });
          actual.push(...page.items);
          cursor = page.nextCursor;
        }
        expect(cursor).toBeNull();
        expect(actual).toEqual(
          expected.map(({ id, state, updatedAt }) => ({
            id,
            state,
            updatedAt,
          })),
        );
        expect(actual.map(({ updatedAt }) => updatedAt)).toEqual([
          "2026-11-04T01:02:03.123456Z",
          "2026-11-04T01:02:03.123456Z",
          "2026-11-04T01:02:03.123455Z",
          "2026-11-04T01:02:03.123001Z",
          "2026-11-04T01:02:03.123000Z",
        ]);
        expect(actual.map(({ id }) => id)).toEqual([
          "00000000-0000-0000-0000-000000000002",
          "00000000-0000-0000-0000-000000000001",
          "00000000-0000-0000-0000-000000000004",
          "00000000-0000-0000-0000-000000000003",
          "00000000-0000-0000-0000-00000000000a",
        ]);
      } finally {
        await cleanupFixture(fixture);
      }
    });
  },
);
