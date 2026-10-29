import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  identityAuditEvents,
  identityInvitations,
  identityMemberships,
  identityWorkspaces,
} from "@/lib/db/schema";
import {
  acceptInvitation,
  createInvitation,
  revokeInvitation,
} from "@/modules/identity/application/invitations";
import { userId } from "@/modules/identity/domain/ids";
import { reconstructInvitationToken } from "@/modules/identity/infrastructure/invitation-token";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  getDb: vi.fn(),
  requireActor: vi.fn(),
}));
const memberEmailReader = vi.fn(
  async (_subjects: readonly string[], _normalizedEmail: string) => false,
);
vi.mock("@clerk/nextjs/server", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/auth/actor", () => ({ requireActor: mocks.requireActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));

const database = new PGlite();
const owner = "10000000-0000-4000-8000-000000000031";
const recipient = "10000000-0000-4000-8000-000000000032";
const recipientClerkId = "user_lifecycle_recipient";
const ownerActor = {
  userId: userId(owner),
  clerkUserId: "user_lifecycle_owner",
  sessionId: "session_owner",
} as Actor;
const recipientActor = {
  userId: userId(recipient),
  clerkUserId: recipientClerkId,
  sessionId: "session_recipient",
} as Actor;
let applicationDb: AppDb;
const signingKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

async function migrate(name: string) {
  const sql = await readFile(
    new URL(`../../../../drizzle/${name}`, import.meta.url),
    "utf8",
  );
  await database.exec(sql);
}

async function createOwnerWorkspace(label: string) {
  const id = crypto.randomUUID();
  await applicationDb.transaction(async (tx) => {
    await tx.insert(identityWorkspaces).values({
      id,
      name: label,
      ownerUserId: owner,
    });
    await tx.insert(identityMemberships).values({
      workspaceId: id,
      userId: owner,
    });
  });
  return id;
}

async function invite(workspaceId: string, email: string) {
  const result = await createInvitation(ownerActor, workspaceId, email, {
    hasVerifiedMemberEmail: memberEmailReader,
  });
  expect(memberEmailReader).toHaveBeenCalledWith(
    [ownerActor.clerkUserId],
    email,
  );
  expect(result.outcome).toBe("created");
  if (!result.invitation) throw new Error("Expected an invitation record");
  const [row] = await applicationDb
    .select()
    .from(identityInvitations)
    .where(eq(identityInvitations.id, result.invitation.id))
    .limit(1);
  return {
    row,
    token: reconstructInvitationToken(row.id, row.keyId, row.nonce),
  };
}

describe("invitation lifecycle application services", () => {
  const environment = {
    signingKeys: process.env.INVITATION_SIGNING_KEYS,
    activeKeyId: process.env.INVITATION_ACTIVE_KEY_ID,
    delivery: process.env.INVITATION_DELIVERY,
    verifiedGate: process.env.CLERK_WORKSPACE_INVITES_VERIFIED,
  };

  beforeAll(async () => {
    await migrate("0000_create_users.sql");
    await migrate("0001_sudden_salo.sql");
    await migrate("0003_identity_foundation.sql");
    applicationDb = drizzle(database, { schema }) as unknown as AppDb;
    await applicationDb.insert(schema.users).values([
      {
        id: owner,
        clerkUserId: "user_lifecycle_owner",
        email: "lifecycle-owner@example.test",
      },
      {
        id: recipient,
        clerkUserId: recipientClerkId,
        email: "recipient-primary@example.test",
      },
    ]);
    process.env.INVITATION_SIGNING_KEYS = JSON.stringify({ test: signingKey });
    process.env.INVITATION_ACTIVE_KEY_ID = "test";
    process.env.INVITATION_DELIVERY = "disabled";
    process.env.CLERK_WORKSPACE_INVITES_VERIFIED = "false";
    mocks.getDb.mockReturnValue(applicationDb);
  });

  afterAll(async () => {
    if (environment.signingKeys === undefined)
      delete process.env.INVITATION_SIGNING_KEYS;
    else process.env.INVITATION_SIGNING_KEYS = environment.signingKeys;
    if (environment.activeKeyId === undefined)
      delete process.env.INVITATION_ACTIVE_KEY_ID;
    else process.env.INVITATION_ACTIVE_KEY_ID = environment.activeKeyId;
    if (environment.delivery === undefined)
      delete process.env.INVITATION_DELIVERY;
    else process.env.INVITATION_DELIVERY = environment.delivery;
    if (environment.verifiedGate === undefined)
      delete process.env.CLERK_WORKSPACE_INVITES_VERIFIED;
    else
      process.env.CLERK_WORKSPACE_INVITES_VERIFIED = environment.verifiedGate;
    await database.close();
  });

  beforeEach(() => {
    memberEmailReader.mockReset();
    mocks.requireActor.mockReset();
    mocks.currentUser.mockReset();
    mocks.requireActor.mockResolvedValue(recipientActor);
  });

  it("accepts a verified non-primary email, supports same-actor replay, and does not restore removed membership", async () => {
    const workspace = await createOwnerWorkspace("Verified secondary");
    const email = "secondary-invite@example.test";
    const { row, token } = await invite(workspace, email);
    mocks.currentUser.mockResolvedValue({
      id: recipientClerkId,
      emailAddresses: [
        {
          emailAddress: "recipient-primary@example.test",
          verification: { status: "unverified" },
        },
        { emailAddress: email, verification: { status: "verified" } },
      ],
    });

    const accepted = await acceptInvitation(token);
    expect(accepted).toMatchObject({
      workspaceId: workspace,
      outcome: "joined",
      membershipActive: true,
    });
    const replay = await acceptInvitation(token);
    expect(replay).toMatchObject({
      outcome: "already_accepted",
      membershipActive: true,
    });
    await applicationDb
      .delete(identityMemberships)
      .where(
        and(
          eq(identityMemberships.workspaceId, workspace),
          eq(identityMemberships.userId, recipient),
        ),
      );
    const replayAfterRemoval = await acceptInvitation(token);
    expect(replayAfterRemoval).toMatchObject({
      outcome: "already_accepted",
      membershipActive: false,
    });
    const [saved] = await applicationDb
      .select()
      .from(identityInvitations)
      .where(eq(identityInvitations.id, row.id));
    expect(saved.status).toBe("accepted");
    const acceptedAudits = await applicationDb
      .select()
      .from(identityAuditEvents)
      .where(eq(identityAuditEvents.action, "identity.invitation.accepted"));
    expect(acceptedAudits).toHaveLength(1);
  });

  it("rejects a different verified address without accepting or adding membership", async () => {
    const workspace = await createOwnerWorkspace("Verified address match");
    const { row, token } = await invite(workspace, "required@example.test");
    mocks.currentUser.mockResolvedValue({
      id: recipientClerkId,
      emailAddresses: [
        {
          emailAddress: "other@example.test",
          verification: { status: "verified" },
        },
      ],
    });

    await expect(acceptInvitation(token)).rejects.toMatchObject({
      code: "INVITATION_INVALID",
    });
    const [saved] = await applicationDb
      .select()
      .from(identityInvitations)
      .where(eq(identityInvitations.id, row.id));
    expect(saved.status).toBe("pending");
    const membership = await applicationDb
      .select()
      .from(identityMemberships)
      .where(
        and(
          eq(identityMemberships.workspaceId, workspace),
          eq(identityMemberships.userId, recipient),
        ),
      );
    expect(membership).toHaveLength(0);
  });

  it("commits expiry before reporting invalid and preserves revoked terminal state", async () => {
    const workspace = await createOwnerWorkspace("Terminal outcomes");
    const expired = await invite(workspace, "expired@example.test");
    const createdAt = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    await applicationDb
      .update(identityInvitations)
      .set({
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 14 * 24 * 60 * 60 * 1000),
      })
      .where(eq(identityInvitations.id, expired.row.id));
    mocks.currentUser.mockResolvedValue({
      id: recipientClerkId,
      emailAddresses: [
        {
          emailAddress: "expired@example.test",
          verification: { status: "verified" },
        },
      ],
    });
    await expect(acceptInvitation(expired.token)).rejects.toMatchObject({
      code: "INVITATION_INVALID",
    });
    const expiredRevoke = await revokeInvitation(
      ownerActor,
      workspace,
      expired.row.id,
    );
    expect(expiredRevoke.invitation.status).toBe("expired");

    const revoked = await invite(workspace, "revoked@example.test");
    const revokeResult = await revokeInvitation(
      ownerActor,
      workspace,
      revoked.row.id,
    );
    expect(revokeResult.invitation.status).toBe("revoked");
    mocks.currentUser.mockResolvedValue({
      id: recipientClerkId,
      emailAddresses: [
        {
          emailAddress: "revoked@example.test",
          verification: { status: "verified" },
        },
      ],
    });
    await expect(acceptInvitation(revoked.token)).rejects.toMatchObject({
      code: "INVITATION_INVALID",
    });
    const [savedExpired] = await applicationDb
      .select()
      .from(identityInvitations)
      .where(eq(identityInvitations.id, expired.row.id));
    const [savedRevoked] = await applicationDb
      .select()
      .from(identityInvitations)
      .where(eq(identityInvitations.id, revoked.row.id));
    expect(savedExpired.status).toBe("expired");
    expect(savedRevoked.status).toBe("revoked");
  });
});
