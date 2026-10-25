import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  bootstrapWithDb,
  createWorkspaceWithDb,
  listWorkspacesWithDb,
} from "@/modules/identity/application/core";
import { runInvitationDeliveriesWithDb } from "@/modules/identity/application/run-deliveries";
import { listMembersWithDb } from "@/modules/identity/application/workspaces";
import { encodeCursor } from "@/modules/identity/domain/cursor";
import { userId } from "@/modules/identity/domain/ids";

const database = new PGlite();
const owner = "10000000-0000-4000-8000-000000000001";
const member = "10000000-0000-4000-8000-000000000002";
const outsider = "10000000-0000-4000-8000-000000000003";
const workspace = "20000000-0000-4000-8000-000000000001";
const invitation = "30000000-0000-4000-8000-000000000001";
let applicationDb: AppDb;
const ownerActor = {
  userId: userId(owner),
  clerkUserId: "user_owner",
  sessionId: "session_pglite",
} as Actor;

async function migrate(name: string) {
  const sql = await readFile(
    new URL(`../../../../drizzle/${name}`, import.meta.url),
    "utf8",
  );
  await database.exec(sql);
}

async function seedUsers() {
  await database.query(
    `insert into users (id, email, clerk_user_id) values
      ($1, 'duplicate@example.test', null),
      ($2, 'duplicate@example.test', null),
      ($3, 'member@example.test', 'user_member')`,
    [owner, outsider, member],
  );
}

describe("identity migrations on PGlite", () => {
  beforeAll(async () => {
    await migrate("0000_create_users.sql");
    await migrate("0001_sudden_salo.sql");
    await migrate("0002_identity_foundation.sql");
    await seedUsers();
    applicationDb = drizzle(database, { schema }) as unknown as AppDb;
  });
  afterAll(async () => database.close());

  it("preserves duplicate legacy emails without linking Clerk identities", async () => {
    const rows = await database.query<{
      id: string;
      clerk_user_id: string | null;
    }>(
      "select id, clerk_user_id from users where email='duplicate@example.test'",
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.map((row) => row.clerk_user_id)).toEqual([null, null]);
    await expect(
      database.query(
        "insert into users (clerk_user_id, email) values ('user_member', 'other@example.test')",
      ),
    ).rejects.toThrow();
  });

  it("enforces deferred owner membership and tenant preference relationships", async () => {
    await database.transaction(async (tx) => {
      await tx.query(
        "insert into identity_workspaces (id,name,owner_user_id) values ($1,'Owner workspace',$2)",
        [workspace, owner],
      );
      await tx.query(
        "insert into identity_memberships (workspace_id,user_id) values ($1,$2),($1,$3)",
        [workspace, owner, member],
      );
      await tx.query(
        "insert into identity_workspace_preferences (workspace_id) values ($1)",
        [workspace],
      );
    });

    await expect(
      database.query(
        "insert into identity_workspaces (id,name,owner_user_id) values ('20000000-0000-4000-8000-000000000002','Missing owner member',$1)",
        [outsider],
      ),
    ).rejects.toThrow();
    await expect(
      database.query(
        "insert into identity_member_preferences (workspace_id,user_id) values ($1,$2)",
        [workspace, outsider],
      ),
    ).rejects.toThrow();
    await database.query(
      "insert into identity_member_preferences (workspace_id,user_id) values ($1,$2)",
      [workspace, member],
    );
  });

  it("enforces invitation state, pending-email, attempt-tenant and lease uniqueness", async () => {
    await database.query(
      `insert into identity_invitations
       (id,workspace_id,email,created_by,key_id,nonce,token_hash,status,expires_at,attempt_sequence,delivery_status)
       values ($1,$2,'invite@example.test',$3,'key1','nonce1','hash1','pending',now()+interval '14 days',1,'queued')`,
      [invitation, workspace, owner],
    );
    await database.query(
      "insert into identity_invitation_attempts (workspace_id,invitation_id,sequence,status,requested_by) values ($1,$2,1,'queued',$3)",
      [workspace, invitation, owner],
    );
    await expect(
      database.query(
        `insert into identity_invitations
         (workspace_id,email,created_by,key_id,nonce,token_hash,status,expires_at)
         values ($1,'invite@example.test',$2,'key1','nonce2','hash2','pending',now()+interval '14 days')`,
        [workspace, owner],
      ),
    ).rejects.toThrow();
    await expect(
      database.query(
        "insert into identity_invitation_attempts (workspace_id,invitation_id,sequence,status,requested_by) values ($1,$2,2,'queued',$3)",
        [workspace, invitation, owner],
      ),
    ).rejects.toThrow();
    await expect(
      database.query(
        "insert into identity_invitation_attempts (workspace_id,invitation_id,sequence,status,requested_by) values ('20000000-0000-4000-8000-000000000002',$1,2,'failed',$2)",
        [invitation, owner],
      ),
    ).rejects.toThrow();
    await expect(
      database.query(
        "update identity_invitations set status='not-a-state' where id=$1",
        [invitation],
      ),
    ).rejects.toThrow();
    await database.query(
      "update identity_invitation_attempts set status='cancelled' where invitation_id=$1",
      [invitation],
    );
    await database.query(
      "update identity_invitations set status='revoked' where id=$1",
      [invitation],
    );
  });

  it("runs the application workspace operation idempotently on a real SQL adapter", async () => {
    const input = {
      name: "PGlite workspace",
      operationId: "40000000-0000-4000-8000-000000000001",
    };
    const first = await createWorkspaceWithDb(applicationDb, ownerActor, input);
    const replay = await createWorkspaceWithDb(
      applicationDb,
      ownerActor,
      input,
    );
    expect(replay.id).toBe(first.id);
    expect(replay.role).toBe("owner");
    expect(
      await database.query("select id from identity_workspaces where id=$1", [
        first.id,
      ]),
    ).toMatchObject({ rows: [{ id: first.id }] });
  });

  it("preserves a selected membership beyond the first hundred during bootstrap", async () => {
    const selected = "ffffffff-ffff-4fff-bfff-00000000016e";
    await database.transaction(async (tx) => {
      await tx.query(
        `
        insert into identity_workspaces (id,name,owner_user_id)
        select ('ffffffff-ffff-4fff-bfff-' || lpad(to_hex(256 + n),12,'0'))::uuid,
               'Workspace ' || n, $1
          from generate_series(1, 110) n
      `,
        [owner],
      );
      await tx.query(
        `
        insert into identity_memberships (workspace_id,user_id)
        select ('ffffffff-ffff-4fff-bfff-' || lpad(to_hex(256 + n),12,'0'))::uuid,
               $1
          from generate_series(1, 110) n
      `,
        [owner],
      );
      await tx.query(
        "update identity_preferences set selected_workspace_id=$2,version=7 where user_id=$1",
        [owner, selected],
      );
    });
    const result = await bootstrapWithDb(applicationDb, ownerActor);
    expect(result.selectedWorkspaceId).toBe(selected);
    expect(result.preferenceVersion).toBe(7);
    expect(result.workspaces.some((row) => row.id === selected)).toBe(true);
    expect(result.workspaces.length).toBeLessThanOrEqual(101);
  });

  it("paginates tied workspace timestamps and returns an authorized empty member page", async () => {
    const first = await listWorkspacesWithDb(
      applicationDb,
      ownerActor,
      undefined,
      2,
    );
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await listWorkspacesWithDb(
      applicationDb,
      ownerActor,
      first.nextCursor ?? undefined,
      2,
    );
    expect(second.items).toHaveLength(2);
    expect(
      second.items.some((row) =>
        first.items.some((item) => item.id === row.id),
      ),
    ).toBe(false);
    const empty = await listMembersWithDb(
      applicationDb,
      ownerActor,
      workspace,
      encodeCursor("members", new Date("2999-01-01T00:00:00.000Z"), outsider),
      10,
    );
    expect(empty).toEqual({ items: [], nextCursor: null });
    const outsiderActor = {
      ...ownerActor,
      userId: userId(outsider),
      clerkUserId: "user_outsider",
    } as Actor;
    await expect(
      listMembersWithDb(applicationDb, outsiderActor, workspace),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("recovers expired leases while disabled and labels queued delivery unavailable", async () => {
    const priorToken = process.env.INTERNAL_JOB_TOKEN;
    const priorScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "synthetic-pglite-runner-token-0123456789";
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const queuedId = "50000000-0000-4000-8000-000000000001";
    const startedId = "50000000-0000-4000-8000-000000000002";
    try {
      await database.query(
        `insert into identity_invitations
         (id,workspace_id,email,created_by,key_id,nonce,token_hash,status,expires_at,attempt_sequence,delivery_status)
         values
         ($1,$3,'queued@example.test',$2,'key1','nonce1','hash_queued','pending',now()+interval '14 days',1,'queued'),
         ($4,$3,'started@example.test',$2,'key1','nonce2','hash_started','pending',now()+interval '14 days',1,'queued')`,
        [queuedId, owner, workspace, startedId],
      );
      await database.query(
        `insert into identity_invitation_attempts
         (workspace_id,invitation_id,sequence,status,requested_by,lease_token,lease_expires_at)
         values
         ($1,$2,1,'queued',$3,null,null),
         ($1,$4,1,'started',$3,'60000000-0000-4000-8000-000000000001',now()-interval '1 minute')`,
        [workspace, queuedId, owner, startedId],
      );
      const result = await runInvitationDeliveriesWithDb(
        applicationDb,
        serviceCapabilityForCli("identity.jobs.run"),
        { limit: 1 },
        { configured: false, send: async () => ({ invitationId: "unused" }) },
      );
      expect(result.unknown).toBe(1);
      expect(result.remaining).toBe(true);
      const queuedBeforeFollowup = await database.query<{
        delivery_status: string;
      }>("select delivery_status from identity_invitations where id=$1", [
        queuedId,
      ]);
      expect(queuedBeforeFollowup.rows[0].delivery_status).toBe("queued");
      const followup = await runInvitationDeliveriesWithDb(
        applicationDb,
        serviceCapabilityForCli("identity.jobs.run"),
        { limit: 1 },
        { configured: false, send: async () => ({ invitationId: "unused" }) },
      );
      expect(followup.unknown).toBe(0);
      const rows = await database.query<{
        email: string;
        status: string;
        delivery_status: string;
      }>(
        `select email,status,delivery_status from identity_invitations
         where id in ($1,$2) order by email`,
        [queuedId, startedId],
      );
      expect(rows.rows).toEqual([
        {
          email: "queued@example.test",
          status: "pending",
          delivery_status: "unavailable",
        },
        {
          email: "started@example.test",
          status: "pending",
          delivery_status: "unknown",
        },
      ]);
      const audits = await database.query(
        "select id from identity_audit_events where target_id in ($1,$2)",
        [queuedId, startedId],
      );
      expect(audits.rows).toHaveLength(2);
      await database.query(
        "update identity_invitation_attempts set status='cancelled' where invitation_id=$1",
        [queuedId],
      );
    } finally {
      if (priorToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = priorToken;
      if (priorScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = priorScopes;
    }
  });

  it("dispatches one owner-authorized attempt and records provider evidence", async () => {
    const previous = {
      token: process.env.INTERNAL_JOB_TOKEN,
      scopes: process.env.INTERNAL_JOB_SCOPES,
      origin: process.env.APP_ORIGIN,
      signingKeys: process.env.INVITATION_SIGNING_KEYS,
      activeKey: process.env.INVITATION_ACTIVE_KEY_ID,
    };
    process.env.INTERNAL_JOB_TOKEN = "synthetic-pglite-runner-token-0123456789";
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    process.env.APP_ORIGIN = "https://app.example.test";
    process.env.INVITATION_SIGNING_KEYS =
      '{"key1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}';
    process.env.INVITATION_ACTIVE_KEY_ID = "key1";
    const id = "50000000-0000-4000-8000-000000000003";
    try {
      await database.query(
        `insert into identity_invitations
         (id,workspace_id,email,created_by,key_id,nonce,token_hash,status,expires_at,attempt_sequence,delivery_status)
         values ($1,$2,'dispatch@example.test',$3,'key1','nonce3','hash3','pending',now()+interval '14 days',1,'queued')`,
        [id, workspace, owner],
      );
      await database.query(
        "insert into identity_invitation_attempts (workspace_id,invitation_id,sequence,status,requested_by) values ($1,$2,1,'queued',$3)",
        [workspace, id, owner],
      );
      let sends = 0;
      const result = await runInvitationDeliveriesWithDb(
        applicationDb,
        serviceCapabilityForCli("identity.jobs.run"),
        {},
        {
          configured: true,
          async send(input) {
            sends++;
            expect(input.emailAddress).toBe("dispatch@example.test");
            expect(input.redirectUrl).toContain("/invitations/accept#token=");
            expect(input.timeoutMs).toBeGreaterThan(0);
            expect(input.timeoutMs).toBeLessThanOrEqual(10_000);
            return { invitationId: "clerk_invitation_test" };
          },
        },
      );
      expect(sends).toBe(1);
      expect(result.accepted).toBe(1);
      const attempt = await database.query(
        "select status,provider_invitation_id from identity_invitation_attempts where invitation_id=$1",
        [id],
      );
      expect(attempt.rows).toEqual([
        {
          status: "accepted",
          provider_invitation_id: "clerk_invitation_test",
        },
      ]);
    } finally {
      if (previous.token === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previous.token;
      if (previous.scopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previous.scopes;
      if (previous.origin === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = previous.origin;
      if (previous.signingKeys === undefined)
        delete process.env.INVITATION_SIGNING_KEYS;
      else process.env.INVITATION_SIGNING_KEYS = previous.signingKeys;
      if (previous.activeKey === undefined)
        delete process.env.INVITATION_ACTIVE_KEY_ID;
      else process.env.INVITATION_ACTIVE_KEY_ID = previous.activeKey;
    }
  });
});
