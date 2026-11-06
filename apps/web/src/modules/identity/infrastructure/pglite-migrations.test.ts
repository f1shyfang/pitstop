import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { vector } from "@electric-sql/pglite-pgvector";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendAudit } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { identityWorkspaces } from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { beginPilotEnrollmentInTransaction } from "@/modules/billing/application/pilot-service";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import {
  bootstrapWithDb,
  createWorkspaceWithDb,
  listWorkspacesWithDb,
} from "@/modules/identity/application/core";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
  verifyPilotOwnerEnrollmentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { runInvitationDeliveriesWithDb } from "@/modules/identity/application/run-deliveries";
import { listMembersWithDb } from "@/modules/identity/application/workspaces";
import { decodeCursor, encodeCursor } from "@/modules/identity/domain/cursor";
import {
  workspaceId as brandedWorkspaceId,
  userId,
} from "@/modules/identity/domain/ids";

const database = new PGlite({ extensions: { pgcrypto, vector } });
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
const memberActor = {
  userId: userId(member),
  clerkUserId: "user_member",
  sessionId: "session_pglite_member",
} as Actor;

async function migrate(name: string) {
  const sql = await readFile(
    new URL(`../../../../drizzle/${name}`, import.meta.url),
    "utf8",
  );
  await database.exec(sql);
}

async function migrateCanonicalPrefix() {
  const journal = JSON.parse(
    await readFile(
      new URL("../../../../drizzle/meta/_journal.json", import.meta.url),
      "utf8",
    ),
  ) as { entries: Array<{ tag: string }> };
  for (const entry of journal.entries) await migrate(`${entry.tag}.sql`);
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
    await migrateCanonicalPrefix();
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

  it("rolls audit and business writes back together on mutation failure", async () => {
    const before = await database.query<{ name: string }>(
      "select name from identity_workspaces where id=$1",
      [workspace],
    );
    const attemptedName = "must roll back with audit";
    await expect(
      applicationDb.transaction(async (tx) => {
        await tx
          .update(identityWorkspaces)
          .set({ name: attemptedName })
          .where(eq(identityWorkspaces.id, workspace));
        await appendAudit(tx, {
          workspaceId: brandedWorkspaceId(workspace),
          actorUserId: userId(owner),
          actorKind: "user",
          action: "identity.workspace.renamed",
          targetType: "workspace",
          targetId: workspace,
          metadata: { fields: ["name"] },
        });
        throw new Error("force transaction rollback");
      }),
    ).rejects.toThrow("force transaction rollback");
    const after = await database.query<{ name: string }>(
      "select name from identity_workspaces where id=$1",
      [workspace],
    );
    expect(after.rows[0].name).toBe(before.rows[0].name);
    const audit = await database.query(
      `select id from identity_audit_events
       where workspace_id=$1 and target_id=$2 and action='identity.workspace.renamed'`,
      [workspace, workspace],
    );
    expect(audit.rows).toHaveLength(0);
  });

  it("enforces invitation state, pending-email, attempt-tenant and lease uniqueness", async () => {
    const inviteWorkspace = "20000000-0000-4000-8000-000000000010";
    await database.transaction(async (tx) => {
      await tx.query(
        "insert into identity_workspaces (id,name,owner_user_id) values ($1,'Invitation constraints',$2)",
        [inviteWorkspace, owner],
      );
      await tx.query(
        "insert into identity_memberships (workspace_id,user_id) values ($1,$2)",
        [inviteWorkspace, owner],
      );
    });
    await database.query(
      `insert into identity_invitations
       (id,workspace_id,email,created_by,key_id,nonce,token_hash,status,expires_at,attempt_sequence,delivery_status)
       values ($1,$2,'invite@example.test',$3,'key1','nonce1','hash1','pending',now()+interval '14 days',1,'queued')`,
      [invitation, inviteWorkspace, owner],
    );
    await database.query(
      "insert into identity_invitation_attempts (workspace_id,invitation_id,sequence,status,requested_by) values ($1,$2,1,'queued',$3)",
      [inviteWorkspace, invitation, owner],
    );
    await expect(
      database.query(
        `insert into identity_invitations
         (workspace_id,email,created_by,key_id,nonce,token_hash,status,expires_at)
         values ($1,'invite@example.test',$2,'key1','nonce2','hash2','pending',now()+interval '14 days')`,
        [inviteWorkspace, owner],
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
    await expect(
      database.query(
        "update identity_invitations set expires_at=expires_at+interval '1 second' where id=$1",
        [invitation],
      ),
    ).rejects.toThrow();
    await expect(
      database.query(
        "update identity_invitations set status='accepted' where id=$1",
        [invitation],
      ),
    ).rejects.toThrow();
    await expect(
      database.query(
        "update identity_invitations set status='revoked',revoked_at=now(),accepted_at=now() where id=$1",
        [invitation],
      ),
    ).rejects.toThrow();
    await database.query(
      "update identity_invitation_attempts set status='cancelled' where invitation_id=$1",
      [invitation],
    );
    await database.query(
      "update identity_invitations set status='revoked',revoked_at=now() where id=$1",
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
    expect(
      await database.query(
        "select purpose from identity_operations where actor_user_id=$1 and operation_id=$2",
        [owner, input.operationId],
      ),
    ).toMatchObject({ rows: [{ purpose: "workspace_create" }] });
    await expect(
      database.query(
        "update identity_operations set purpose='pilot_owner_enrollment' where actor_user_id=$1 and operation_id=$2",
        [owner, input.operationId],
      ),
    ).rejects.toThrow();
  });

  it("records and verifies explicit owner enrollment intent in one SQL transaction", async () => {
    const target = await createWorkspaceWithDb(applicationDb, ownerActor, {
      name: "Pilot owner enrollment",
      operationId: "40000000-0000-4000-8000-000000000002",
    });
    const operationId = "40000000-0000-4000-8000-000000000003";
    const policy = {
      policyVersion: PILOT_POLICY_VERSION,
      policyHash: PILOT_POLICY_HASH,
      disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
    } as const;
    const persistIntent = () =>
      applicationDb.transaction(async (tx) => {
        await beginPilotEnrollmentInTransaction(tx, ownerActor);
        await requireWorkspaceInTransaction(tx, ownerActor, target.id, "owner");
        await recordPilotOwnerEnrollmentIntentInTransaction(
          tx,
          ownerActor,
          target.id,
          operationId,
          policy,
        );
      });

    await persistIntent();
    await persistIntent();
    for (const assignment of [
      "payload_hash=repeat('0',64)",
      "actor_user_id='10000000-0000-4000-8000-000000000002'",
      "operation_id='40000000-0000-4000-8000-000000000099'",
      "result_workspace_id=NULL",
    ]) {
      await expect(
        database.query(
          `UPDATE identity_operations SET ${assignment} WHERE actor_user_id=$1 AND operation_id=$2`,
          [owner, operationId],
        ),
      ).rejects.toThrow("enrollment provenance is immutable");
    }
    await expect(
      database.query(
        "DELETE FROM identity_operations WHERE actor_user_id=$1 AND operation_id=$2",
        [owner, operationId],
      ),
    ).rejects.toThrow("enrollment operations are permanent");
    const identity = {
      actorUserId: owner,
      operationId,
      workspaceId: target.id,
      ...policy,
    };
    await applicationDb.transaction(async (tx) => {
      await expect(
        verifyPilotOwnerEnrollmentInTransaction(tx, identity),
      ).resolves.toBe(true);
      await expect(
        verifyPilotOwnerEnrollmentInTransaction(tx, {
          ...identity,
          workspaceId: workspace,
        }),
      ).resolves.toBe(false);
      await expect(
        verifyPilotOwnerEnrollmentInTransaction(tx, {
          actorUserId: owner,
          operationId: "40000000-0000-4000-8000-000000000001",
          workspaceId: target.id,
          ...policy,
        }),
      ).resolves.toBe(false);
    });
    expect(
      await database.query(
        "select count(*)::int as count from identity_audit_events where workspace_id=$1 and action='identity.workspace.pilot_enrolled'",
        [target.id],
      ),
    ).toMatchObject({ rows: [{ count: 1 }] });
    await expect(
      createWorkspaceWithDb(applicationDb, ownerActor, {
        name: "Different operation purpose",
        operationId,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      applicationDb.transaction((tx) =>
        recordPilotOwnerEnrollmentIntentInTransaction(
          tx,
          ownerActor,
          workspace,
          operationId,
          policy,
        ),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      applicationDb.transaction((tx) =>
        recordPilotOwnerEnrollmentIntentInTransaction(
          tx,
          ownerActor,
          target.id,
          operationId,
          { ...policy, policyHash: "f".repeat(64) },
        ),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    await database.query(
      "insert into identity_memberships (workspace_id,user_id) values ($1,$2)",
      [target.id, member],
    );
    await expect(
      applicationDb.transaction((tx) =>
        recordPilotOwnerEnrollmentIntentInTransaction(
          tx,
          memberActor,
          target.id,
          "40000000-0000-4000-8000-000000000004",
          policy,
        ),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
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

  it("paginates member tuples without truncating PostgreSQL microseconds", async () => {
    const secondMember = "10000000-0000-4000-8000-000000000004";
    await database.query(
      "insert into users (id,email,clerk_user_id) values ($1,'microsecond-member@example.test','user_microsecond_member')",
      [secondMember],
    );
    const microWorkspace = await createWorkspaceWithDb(
      applicationDb,
      ownerActor,
      {
        name: "Microsecond cursor workspace",
        operationId: "40000000-0000-4000-8000-000000000004",
      },
    );
    const precise = "2026-01-01T00:00:00.123456Z";
    await database.query(
      "insert into identity_memberships (workspace_id,user_id,joined_at) values ($1,$2,$3)",
      [microWorkspace.id, secondMember, precise],
    );
    await database.query(
      "update identity_memberships set joined_at=$3 where workspace_id=$1 and user_id=$2",
      [microWorkspace.id, owner, precise],
    );

    const first = await listMembersWithDb(
      applicationDb,
      ownerActor,
      microWorkspace.id,
      undefined,
      1,
    );
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    expect(decodeCursor(first.nextCursor ?? undefined, "members")?.t).toBe(
      precise,
    );
    const second = await listMembersWithDb(
      applicationDb,
      ownerActor,
      microWorkspace.id,
      first.nextCursor ?? undefined,
      1,
    );
    expect(second.items).toHaveLength(1);
    expect(second.items[0].userId).not.toBe(first.items[0].userId);
    expect(second.nextCursor).toBeNull();
  });

  it("recovers expired leases while disabled and labels queued delivery unavailable", async () => {
    const priorToken = process.env.INTERNAL_JOB_TOKEN;
    const priorScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "synthetic-pglite-runner-token-0123456789";
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const queuedId = "50000000-0000-4000-8000-000000000001";
    const startedId = "50000000-0000-4000-8000-000000000002";
    const events: unknown[] = [];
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
        {
          emit: (event) => {
            events.push(event);
            throw new Error("email-canary provider-body-canary");
          },
        },
      );
      expect(result.unknown).toBe(1);
      expect(result.remaining).toBe(true);
      expect(events).toContainEqual({
        action: "delivery_outcome",
        outcome: "unknown",
        code: "lease_expired",
        count: 1,
      });
      expect(events).toContainEqual({
        action: "delivery_queue",
        count: 1,
        ageSeconds: expect.any(Number),
      });
      expect(events).toContainEqual({
        action: "delivery_expired_started",
        count: 0,
      });
      expect(events).toContainEqual({ action: "delivery_unknown", count: 1 });
      const queuedBeforeFollowup = await database.query<{
        delivery_status: string;
      }>("select delivery_status from identity_invitations where id=$1", [
        queuedId,
      ]);
      expect(queuedBeforeFollowup.rows[0].delivery_status).toBe("queued");
      const followupEvents: unknown[] = [];
      const followup = await runInvitationDeliveriesWithDb(
        applicationDb,
        serviceCapabilityForCli("identity.jobs.run"),
        { limit: 1 },
        { configured: false, send: async () => ({ invitationId: "unused" }) },
        { emit: (event) => followupEvents.push(event) },
      );
      expect(followup.unknown).toBe(0);
      expect(followupEvents).toContainEqual({
        action: "delivery_outcome",
        outcome: "unavailable",
        code: "provider_unconfigured",
        count: 1,
      });
      const repeatedEvents: unknown[] = [];
      await runInvitationDeliveriesWithDb(
        applicationDb,
        serviceCapabilityForCli("identity.jobs.run"),
        { limit: 1 },
        { configured: false, send: async () => ({ invitationId: "unused" }) },
        { emit: (event) => repeatedEvents.push(event) },
      );
      expect(repeatedEvents).not.toContainEqual(
        expect.objectContaining({
          action: "delivery_outcome",
          outcome: "unavailable",
        }),
      );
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

  it("honors the runner batch limit while cancelling removed-requester jobs", async () => {
    const priorToken = process.env.INTERNAL_JOB_TOKEN;
    const priorScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN = "synthetic-pglite-runner-token-0123456789";
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const removedWorkspace = await createWorkspaceWithDb(
      applicationDb,
      ownerActor,
      {
        name: "Removed requester runner",
        operationId: "30000000-0000-4000-8000-000000000091",
      },
    );
    const firstId = "50000000-0000-4000-8000-000000000091";
    const secondId = "50000000-0000-4000-8000-000000000092";
    try {
      await database.query(
        `insert into identity_invitations
         (id,workspace_id,email,created_by,key_id,nonce,token_hash,status,expires_at,attempt_sequence,delivery_status)
         values
         ($1,$3,'removed-one@example.test',$2,'key1','removednonce1','removedhash1','pending',now()+interval '14 days',1,'queued'),
         ($4,$3,'removed-two@example.test',$2,'key1','removednonce2','removedhash2','pending',now()+interval '14 days',1,'queued')`,
        [firstId, owner, removedWorkspace.id, secondId],
      );
      await database.query(
        `insert into identity_invitation_attempts
         (workspace_id,invitation_id,sequence,status,requested_by,created_at)
         values
         ($1,$2,1,'queued',$3,now()-interval '2 minutes'),
         ($1,$4,1,'queued',$3,now()-interval '1 minute')`,
        [removedWorkspace.id, firstId, member, secondId],
      );
      const provider = {
        configured: true,
        async send() {
          throw new Error("removed requester must never reach provider");
        },
      };
      const first = await runInvitationDeliveriesWithDb(
        applicationDb,
        serviceCapabilityForCli("identity.jobs.run"),
        { limit: 1 },
        provider,
      );
      expect(first.cancelled).toBe(1);
      expect(first.remaining).toBe(true);
      const afterFirst = await database.query<{
        id: string;
        status: string;
      }>(
        `select invitation_id as id,status from identity_invitation_attempts
         where invitation_id in ($1,$2) order by invitation_id`,
        [firstId, secondId],
      );
      expect(afterFirst.rows.map((row) => row.status)).toEqual([
        "cancelled",
        "queued",
      ]);
      const second = await runInvitationDeliveriesWithDb(
        applicationDb,
        serviceCapabilityForCli("identity.jobs.run"),
        { limit: 1 },
        provider,
      );
      expect(second.cancelled).toBe(1);
      expect(second.remaining).toBe(false);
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
      const events: unknown[] = [];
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
        {
          emit: (event) => {
            events.push(event);
            throw new Error("email-canary provider-body-canary");
          },
        },
      );
      expect(sends).toBe(1);
      expect(result.accepted).toBe(1);
      expect(events).toContainEqual({
        action: "delivery_claim",
        outcome: "started",
        count: 1,
      });
      expect(events).toContainEqual({
        action: "delivery_outcome",
        outcome: "accepted",
        code: "provider_accepted",
        count: 1,
      });
      expect(JSON.stringify(events)).not.toMatch(
        /dispatch@example\.test|token=|clerk_invitation_test/,
      );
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

  it("rechecks the genuine service capability before delivery reconciliation", async () => {
    const previousToken = process.env.INTERNAL_JOB_TOKEN;
    const previousScopes = process.env.INTERNAL_JOB_SCOPES;
    const previousOrigin = process.env.APP_ORIGIN;
    const previousSigningKeys = process.env.INVITATION_SIGNING_KEYS;
    const previousActiveKey = process.env.INVITATION_ACTIVE_KEY_ID;
    const id = crypto.randomUUID();
    process.env.INTERNAL_JOB_TOKEN = "synthetic-pglite-runner-token-0123456789";
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    process.env.APP_ORIGIN = "https://app.example.test";
    process.env.INVITATION_SIGNING_KEYS =
      '{"key1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}';
    process.env.INVITATION_ACTIVE_KEY_ID = "key1";
    let revokeAfterReconcileLocks = false;
    const guardedDb = new Proxy(applicationDb, {
      get(target, property) {
        if (property !== "transaction") {
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (callback: (tx: AppTx) => Promise<unknown>) =>
          target.transaction(async (tx) => {
            let lockedRows = 0;
            const guardedTx = new Proxy(tx, {
              get(txTarget, txProperty) {
                const value = Reflect.get(txTarget, txProperty, txTarget);
                if (txProperty === "execute")
                  return async (...args: unknown[]) => {
                    const result = await Reflect.apply(
                      value as (...values: unknown[]) => unknown,
                      txTarget,
                      args,
                    );
                    if (revokeAfterReconcileLocks && ++lockedRows === 2)
                      process.env.INTERNAL_JOB_SCOPES = "billing.jobs.run";
                    return result;
                  };
                return typeof value === "function"
                  ? value.bind(txTarget)
                  : value;
              },
            }) as AppTx;
            return callback(guardedTx);
          });
      },
    }) as AppDb;
    try {
      await database.query(
        `insert into identity_invitations
         (id,workspace_id,email,created_by,key_id,nonce,token_hash,status,expires_at,attempt_sequence,delivery_status)
         values ($1,$2,'capability-check@example.test',$3,'key1','nonce-cap','hash-cap','pending',now()+interval '14 days',1,'queued')`,
        [id, workspace, owner],
      );
      await database.query(
        "insert into identity_invitation_attempts (workspace_id,invitation_id,sequence,status,requested_by) values ($1,$2,1,'queued',$3)",
        [workspace, id, owner],
      );
      await expect(
        runInvitationDeliveriesWithDb(
          guardedDb,
          serviceCapabilityForCli("identity.jobs.run"),
          {},
          {
            configured: true,
            async send() {
              revokeAfterReconcileLocks = true;
              return { invitationId: "provider-accepted" };
            },
          },
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const state = await database.query<{
        status: string;
        delivery_status: string;
      }>(
        `select a.status,i.delivery_status from identity_invitation_attempts a
         join identity_invitations i on i.id=a.invitation_id where i.id=$1`,
        [id],
      );
      expect(state.rows).toEqual([
        { status: "started", delivery_status: "queued" },
      ]);
    } finally {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      if (previousOrigin === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = previousOrigin;
      if (previousSigningKeys === undefined)
        delete process.env.INVITATION_SIGNING_KEYS;
      else process.env.INVITATION_SIGNING_KEYS = previousSigningKeys;
      if (previousActiveKey === undefined)
        delete process.env.INVITATION_ACTIVE_KEY_ID;
      else process.env.INVITATION_ACTIVE_KEY_ID = previousActiveKey;
    }
  });
});
