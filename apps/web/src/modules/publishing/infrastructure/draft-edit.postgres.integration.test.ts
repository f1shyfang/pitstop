import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { DraftEditIntent } from "../application/draft-edit";
import { editUnscheduledDraft } from "../application/draft-edit";
import { PublishingRepository } from "./repository";
import * as schema from "./schema";

const databaseUrl = process.env.SLOWLANE_SCHEDULING_TEST_DATABASE_URL;
const attestedDataDirectory = process.env.SLOWLANE_SCHEDULING_TEST_DATA_DIR;
if (Boolean(databaseUrl) !== Boolean(attestedDataDirectory)) {
  throw new Error(
    "Set both SLOWLANE_SCHEDULING_TEST_DATABASE_URL and SLOWLANE_SCHEDULING_TEST_DATA_DIR to run native draft-edit tests.",
  );
}
const explicitlyConfigured = Boolean(databaseUrl && attestedDataDirectory);
const client =
  databaseUrl && attestedDataDirectory
    ? postgres(databaseUrl, { max: 6, prepare: false, connect_timeout: 5 })
    : null;
const db = client ? drizzle(client, { schema }) : null;

type NativeFixture = {
  workspaceId: string;
  ownerId: string;
  memberId: string;
  owner: Actor;
  member: Actor;
  draftId: string;
  createRequestKey: string;
  createRequestDigest: string;
};

type EditHooks = {
  onBackendPid?: (pid: number) => void;
  afterEdit?: (succeeded: boolean) => void;
  holdUntil?: Promise<void>;
};

function resultRows<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : (value as { rows: T[] }).rows;
}

function actor(userId: string, suffix: string): Actor {
  return {
    userId,
    clerkUserId: `native-${suffix}`,
    sessionId: `native-session-${suffix}`,
  } as unknown as Actor;
}

async function createFixture(): Promise<NativeFixture> {
  if (!client || !db)
    throw new Error("Native PostgreSQL target was not configured");
  const workspaceId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const owner = actor(ownerId, "owner");
  const member = actor(memberId, "member");
  const createRequestKey = randomUUID();
  const createRequestDigest = "native-original-create-digest";

  await client.begin(async (connection) => {
    await connection`INSERT INTO users(id,email) VALUES
      (${ownerId},${`${ownerId}@draft-edit.test`}),
      (${memberId},${`${memberId}@draft-edit.test`})`;
    await connection`INSERT INTO identity_workspaces(id,name,owner_user_id)
      VALUES (${workspaceId},'Native draft edit fixture',${ownerId})`;
    await connection`INSERT INTO identity_memberships(workspace_id,user_id) VALUES
      (${workspaceId},${ownerId}), (${workspaceId},${memberId})`;
  });

  const created = await db.transaction(async (tx) => {
    const context = await requireWorkspaceInTransaction(
      tx as unknown as AppTx,
      owner,
      workspaceId,
      "owner",
    );
    return new PublishingRepository(
      tx as unknown as AppTx,
      workspaceId,
    ).createDraft({
      requestKey: createRequestKey,
      requestDigest: createRequestDigest,
      draftPayload: {
        caption: "Original draft caption",
        creativeVersionId: null,
        mediaId: null,
      },
      actorUserId: context.actor.userId,
    });
  });

  return {
    workspaceId,
    ownerId,
    memberId,
    owner,
    member,
    draftId: created.id,
    createRequestKey,
    createRequestDigest,
  };
}

function editIntent(
  fixture: NativeFixture,
  requestKey: string,
  caption: string,
): DraftEditIntent {
  return {
    requestKey,
    draftId: fixture.draftId,
    expectedRevision: 1,
    caption,
  };
}

async function editWithIdentity(
  fixture: NativeFixture,
  editor: Actor,
  intent: DraftEditIntent,
  hooks: EditHooks = {},
) {
  if (!db) throw new Error("Native PostgreSQL target was not configured");
  let backendSignaled = false;
  let editFinishedSignaled = false;
  const signalEditFinished = (succeeded: boolean) => {
    if (editFinishedSignaled) return;
    editFinishedSignaled = true;
    hooks.afterEdit?.(succeeded);
  };
  return db.transaction(async (tx) => {
    try {
      const [backend] = resultRows<{ pid: number | string }>(
        await tx.execute(sql`SELECT pg_backend_pid() AS pid`),
      );
      if (!backend) throw new Error("PostgreSQL backend PID was unavailable");
      hooks.onBackendPid?.(Number(backend.pid));
      backendSignaled = true;
      const context = await requireWorkspaceInTransaction(
        tx as unknown as AppTx,
        editor,
        fixture.workspaceId,
        "member",
      );
      const result = await editUnscheduledDraft(
        tx as unknown as AppTx,
        context,
        intent,
      );
      signalEditFinished(true);
      if (hooks.holdUntil) await hooks.holdUntil;
      return result;
    } finally {
      signalEditFinished(false);
      if (!backendSignaled) hooks.onBackendPid?.(-1);
    }
  });
}

async function readDraftState(fixture: NativeFixture) {
  if (!client) throw new Error("Native PostgreSQL target was not configured");
  const [state] = await client<
    {
      state: string;
      revision: number;
      payload: { caption: string; creativeVersionId: null; mediaId: null };
      created_by: string;
      request_key: string;
      request_digest: string;
      created_at: string;
      commands: number;
      audits: number;
    }[]
  >`
    SELECT p.state, p.current_revision AS revision, p.draft_payload AS payload,
      p.created_by, p.request_key, p.request_digest, p.created_at::text AS created_at,
      (SELECT count(*)::int FROM publishing_commands c
       WHERE c.workspace_id=p.workspace_id) AS commands,
      (SELECT count(*)::int FROM identity_audit_events a
       WHERE a.workspace_id=p.workspace_id AND a.target_type='placement'
         AND a.target_id=p.id::text AND a.action='publishing.placement.changed') AS audits
    FROM publishing_placements p
    WHERE p.workspace_id=${fixture.workspaceId}::uuid AND p.id=${fixture.draftId}::uuid
  `;
  return state;
}

async function waitUntilBackendIsBlockedOnLock(pid: number) {
  if (!client) throw new Error("Native PostgreSQL target was not configured");
  if (pid <= 0)
    throw new Error("A transaction did not report its PostgreSQL PID");
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const [backend] = await client<{ wait_event_type: string | null }[]>`
      SELECT wait_event_type FROM pg_stat_activity WHERE pid=${pid}
    `;
    if (backend?.wait_event_type === "Lock") return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(
    `PostgreSQL backend ${pid} did not block on the workspace lock`,
  );
}

async function cleanupFixture(fixture: NativeFixture) {
  if (!client) return;
  await client.begin(async (connection) => {
    await connection`DELETE FROM publishing_commands WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM identity_audit_events WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM publishing_placements WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM identity_memberships WHERE workspace_id=${fixture.workspaceId}`;
    await connection`DELETE FROM identity_workspaces WHERE id=${fixture.workspaceId}`;
    await connection`DELETE FROM users WHERE id IN (${fixture.ownerId},${fixture.memberId})`;
  });
}

describe.skipIf(!explicitlyConfigured)(
  "Publishing native unscheduled draft edits",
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

    it("serializes different edit keys at one revision to one winner", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      let firstEditFinished!: (succeeded: boolean) => void;
      let releaseFirst!: () => void;
      let contenderPid!: (pid: number) => void;
      const firstEdited = new Promise<boolean>((resolve) => {
        firstEditFinished = resolve;
      });
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const contenderBackend = new Promise<number>((resolve) => {
        contenderPid = resolve;
      });
      const transactions: Promise<unknown>[] = [];

      try {
        const original = await readDraftState(fixture);
        if (!original) throw new Error("Draft fixture was not persisted");
        const firstIntent = editIntent(
          fixture,
          randomUUID(),
          "First edit wins",
        );
        const secondIntent = editIntent(
          fixture,
          randomUUID(),
          "Stale competing edit",
        );
        const first = editWithIdentity(fixture, fixture.member, firstIntent, {
          afterEdit: firstEditFinished,
          holdUntil: firstGate,
        });
        transactions.push(first);
        if (!(await firstEdited)) await first;

        const second = editWithIdentity(fixture, fixture.member, secondIntent, {
          onBackendPid: contenderPid,
        });
        transactions.push(second);
        await waitUntilBackendIsBlockedOnLock(await contenderBackend);
        releaseFirst();

        await expect(first).resolves.toEqual({
          id: fixture.draftId,
          state: "draft",
          revision: 2,
        });
        await expect(second).rejects.toMatchObject({ code: "CONFLICT" });
        expect(await readDraftState(fixture)).toMatchObject({
          state: "draft",
          revision: 2,
          payload: {
            caption: "First edit wins",
            creativeVersionId: null,
            mediaId: null,
          },
          created_by: fixture.ownerId,
          request_key: fixture.createRequestKey,
          request_digest: fixture.createRequestDigest,
          created_at: original.created_at,
          commands: 1,
          audits: 1,
        });
      } finally {
        releaseFirst();
        await Promise.allSettled(transactions);
        await cleanupFixture(fixture);
      }
    });

    it("replays the same edit receipt once when identical commands contend", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      let firstEditFinished!: (succeeded: boolean) => void;
      let releaseFirst!: () => void;
      let contenderPid!: (pid: number) => void;
      const firstEdited = new Promise<boolean>((resolve) => {
        firstEditFinished = resolve;
      });
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const contenderBackend = new Promise<number>((resolve) => {
        contenderPid = resolve;
      });
      const transactions: Promise<unknown>[] = [];

      try {
        const original = await readDraftState(fixture);
        if (!original) throw new Error("Draft fixture was not persisted");
        const intent = editIntent(fixture, randomUUID(), "Exactly once");
        const first = editWithIdentity(fixture, fixture.member, intent, {
          afterEdit: firstEditFinished,
          holdUntil: firstGate,
        });
        transactions.push(first);
        if (!(await firstEdited)) await first;

        const replay = editWithIdentity(fixture, fixture.member, intent, {
          onBackendPid: contenderPid,
        });
        transactions.push(replay);
        await waitUntilBackendIsBlockedOnLock(await contenderBackend);
        releaseFirst();

        const result = { id: fixture.draftId, state: "draft", revision: 2 };
        await expect(first).resolves.toEqual(result);
        await expect(replay).resolves.toEqual(result);
        expect(await readDraftState(fixture)).toMatchObject({
          state: "draft",
          revision: 2,
          payload: {
            caption: "Exactly once",
            creativeVersionId: null,
            mediaId: null,
          },
          created_by: fixture.ownerId,
          request_key: fixture.createRequestKey,
          request_digest: fixture.createRequestDigest,
          created_at: original.created_at,
          commands: 1,
          audits: 1,
        });
      } finally {
        releaseFirst();
        await Promise.allSettled(transactions);
        await cleanupFixture(fixture);
      }
    });

    it("rechecks membership before replaying a queued successful key", async () => {
      if (!client || !db) throw new Error("Native target was not configured");
      const fixture = await createFixture();
      let revocationHasLock!: (hasLock: boolean) => void;
      let releaseRevocation!: () => void;
      let replayPid!: (pid: number) => void;
      const revocationLocked = new Promise<boolean>((resolve) => {
        revocationHasLock = resolve;
      });
      const revocationGate = new Promise<void>((resolve) => {
        releaseRevocation = resolve;
      });
      const replayBackend = new Promise<number>((resolve) => {
        replayPid = resolve;
      });
      const transactions: Promise<unknown>[] = [];

      try {
        const original = await readDraftState(fixture);
        if (!original) throw new Error("Draft fixture was not persisted");
        const intent = editIntent(
          fixture,
          randomUUID(),
          "Receipt cannot bypass membership",
        );
        const firstResult = await editWithIdentity(
          fixture,
          fixture.member,
          intent,
        );
        const revocation = db.transaction(async (tx) => {
          let hasLock = false;
          try {
            await requireWorkspaceInTransaction(
              tx as unknown as AppTx,
              fixture.owner,
              fixture.workspaceId,
              "owner",
            );
            await tx.execute(sql`
              DELETE FROM identity_memberships
              WHERE workspace_id=${fixture.workspaceId} AND user_id=${fixture.memberId}
            `);
            hasLock = true;
            revocationHasLock(true);
            await revocationGate;
          } finally {
            if (!hasLock) revocationHasLock(false);
          }
        });
        transactions.push(revocation);
        if (!(await revocationLocked)) await revocation;

        const replay = editWithIdentity(fixture, fixture.member, intent, {
          onBackendPid: replayPid,
        });
        transactions.push(replay);
        await waitUntilBackendIsBlockedOnLock(await replayBackend);
        releaseRevocation();

        await revocation;
        await expect(replay).rejects.toMatchObject({ code: "NOT_FOUND" });
        const [membership] = await client<{ members: number }[]>`
        SELECT count(*)::int AS members FROM identity_memberships
        WHERE workspace_id=${fixture.workspaceId}::uuid AND user_id=${fixture.memberId}::uuid
      `;
        expect(membership?.members).toBe(0);
        expect(await readDraftState(fixture)).toMatchObject({
          state: "draft",
          revision: firstResult.revision,
          payload: {
            caption: "Receipt cannot bypass membership",
            creativeVersionId: null,
            mediaId: null,
          },
          created_by: fixture.ownerId,
          request_key: fixture.createRequestKey,
          request_digest: fixture.createRequestDigest,
          created_at: original.created_at,
          commands: 1,
          audits: 1,
        });
      } finally {
        releaseRevocation();
        await Promise.allSettled(transactions);
        await cleanupFixture(fixture);
      }
    });
  },
);
