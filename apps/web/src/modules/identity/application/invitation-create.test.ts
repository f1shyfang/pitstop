import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import { provisionActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  identityAuditEvents,
  identityInvitationAttempts,
  identityInvitations,
  identityMemberships,
  identityWorkspaces,
  users,
} from "@/lib/db/schema";
import { createInvitation } from "@/modules/identity/application/invitations";
import { createBoundedClerkMemberEmailReader } from "@/modules/identity/infrastructure/clerk-member-email-reader";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  currentUser: vi.fn(),
  clerkClient: vi.fn(),
  getDb: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
  clerkClient: mocks.clerkClient,
}));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));

const database = new PGlite();
let applicationDb: AppDb;
const originalEnvironment = {
  signingKeys: process.env.INVITATION_SIGNING_KEYS,
  activeKeyId: process.env.INVITATION_ACTIVE_KEY_ID,
  delivery: process.env.INVITATION_DELIVERY,
  verifiedGate: process.env.CLERK_WORKSPACE_INVITES_VERIFIED,
};

async function migrate(name: string) {
  const sql = await readFile(
    new URL(`../../../../drizzle/${name}`, import.meta.url),
    "utf8",
  );
  await database.exec(sql);
}

function profileFor(
  subject: string,
  f: { actor: { clerkUserId: string }; primaryEmail: string },
  secondaryEmail: string,
) {
  return {
    id: subject,
    emailAddresses: [
      {
        emailAddress:
          subject === f.actor.clerkUserId
            ? "owner@example.test"
            : f.primaryEmail,
        verification: { status: "verified" },
      },
      ...(subject === f.actor.clerkUserId
        ? []
        : [
            {
              emailAddress: secondaryEmail,
              verification: { status: "verified" },
            },
          ]),
    ],
  };
}

async function fixture() {
  const ownerClerkId = `user_owner_${crypto.randomUUID()}`;
  const primaryEmail = `primary-${crypto.randomUUID()}@example.test`;
  const memberClerkId = `user_member_${crypto.randomUUID()}`;
  const legacyMemberUserId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  mocks.auth.mockResolvedValue({ userId: ownerClerkId, sessionId: "session" });
  mocks.currentUser.mockResolvedValue({
    id: ownerClerkId,
    primaryEmailAddressId: "owner-email",
    emailAddresses: [
      {
        id: "owner-email",
        emailAddress: `owner-${crypto.randomUUID()}@example.test`,
        verification: { status: "verified" },
      },
    ],
  });
  const actor = await provisionActor();
  const memberUserId = crypto.randomUUID();
  await applicationDb.insert(users).values([
    {
      id: memberUserId,
      clerkUserId: memberClerkId,
      email: primaryEmail,
    },
    {
      id: legacyMemberUserId,
      clerkUserId: null,
      email: "legacy-member@example.test",
    },
  ]);
  await applicationDb.transaction(async (tx) => {
    await tx.insert(identityWorkspaces).values({
      id: workspaceId,
      name: "Invitation create fixture",
      ownerUserId: actor.userId,
    });
    await tx.insert(identityMemberships).values([
      { workspaceId, userId: actor.userId },
      { workspaceId, userId: memberUserId },
      { workspaceId, userId: legacyMemberUserId },
    ]);
  });
  return {
    actor,
    legacyMemberUserId,
    memberClerkId,
    memberUserId,
    primaryEmail,
    workspaceId,
  };
}

describe("createInvitation membership verification", () => {
  beforeAll(async () => {
    await migrate("0000_create_users.sql");
    await migrate("0001_sudden_salo.sql");
    await migrate("0002_identity_foundation.sql");
    applicationDb = drizzle(database, { schema }) as unknown as AppDb;
    mocks.getDb.mockReturnValue(applicationDb);
  });

  beforeEach(() => {
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    process.env.INVITATION_SIGNING_KEYS = "";
    process.env.INVITATION_ACTIVE_KEY_ID = "";
    process.env.INVITATION_DELIVERY = "disabled";
    process.env.CLERK_WORKSPACE_INVITES_VERIFIED = "false";
  });

  afterAll(async () => {
    const restore = (
      key: keyof typeof originalEnvironment,
      envName: string,
    ) => {
      const value = originalEnvironment[key];
      if (value === undefined) delete process.env[envName];
      else process.env[envName] = value;
    };
    restore("signingKeys", "INVITATION_SIGNING_KEYS");
    restore("activeKeyId", "INVITATION_ACTIVE_KEY_ID");
    restore("delivery", "INVITATION_DELIVERY");
    restore("verifiedGate", "CLERK_WORKSPACE_INVITES_VERIFIED");
    await database.close();
  });

  it("treats a verified secondary member address as a no-op without requiring token configuration", async () => {
    const f = await fixture();
    const secondary = `secondary-${crypto.randomUUID()}@example.test`;
    await applicationDb
      .update(users)
      .set({ email: secondary })
      .where(eq(users.id, f.legacyMemberUserId));
    const lookup = vi.fn(async (subject: string) =>
      profileFor(subject, f, secondary),
    );
    const verifyEmail = createBoundedClerkMemberEmailReader(async () => lookup);
    const reader = vi.fn((subjects: readonly string[], email: string) =>
      verifyEmail(subjects, email),
    );
    const expiredCreatedAt = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    const expiredId = crypto.randomUUID();
    await applicationDb.insert(identityInvitations).values({
      id: expiredId,
      workspaceId: f.workspaceId,
      email: secondary,
      createdBy: f.actor.userId,
      keyId: "expired-key",
      nonce: "expired-nonce",
      tokenHash: crypto.randomUUID().replaceAll("-", ""),
      status: "pending",
      createdAt: expiredCreatedAt,
      expiresAt: new Date(
        expiredCreatedAt.getTime() + 14 * 24 * 60 * 60 * 1000,
      ),
      deliveryStatus: "unavailable",
      attemptSequence: 1,
    });
    const before = {
      invitations: await applicationDb.select().from(identityInvitations),
      attempts: await applicationDb.select().from(identityInvitationAttempts),
      audits: await applicationDb
        .select()
        .from(identityAuditEvents)
        .where(eq(identityAuditEvents.workspaceId, f.workspaceId)),
    };

    const result = await createInvitation(
      f.actor,
      f.workspaceId,
      ` ${secondary.toUpperCase()} `,
      { hasVerifiedMemberEmail: reader },
    );

    expect(result).toEqual({ invitation: null, outcome: "already_member" });
    expect(reader).toHaveBeenCalledTimes(1);
    expect(reader.mock.calls[0]?.[0].toSorted()).toEqual(
      [f.actor.clerkUserId, f.memberClerkId].toSorted(),
    );
    expect(reader.mock.calls[0]?.[1]).toBe(secondary);
    expect(lookup).toHaveBeenCalledTimes(2);
    const [legacyMember] = await applicationDb
      .select()
      .from(users)
      .where(eq(users.id, f.legacyMemberUserId));
    expect(legacyMember?.clerkUserId).toBeNull();
    expect(legacyMember?.email).toBe(secondary);
    expect(await applicationDb.select().from(identityInvitations)).toEqual(
      before.invitations,
    );
    expect(
      await applicationDb.select().from(identityInvitationAttempts),
    ).toEqual(before.attempts);
    expect(
      await applicationDb
        .select()
        .from(identityAuditEvents)
        .where(eq(identityAuditEvents.workspaceId, f.workspaceId)),
    ).toEqual(before.audits);
  });

  it("fails with conflict when the owner-fenced membership snapshot changes during the provider read", async () => {
    const f = await fixture();
    const reader = vi.fn(async () => {
      await applicationDb
        .update(users)
        .set({ clerkUserId: `${f.memberClerkId}_changed` })
        .where(eq(users.id, f.memberUserId));
      return false;
    });
    process.env.INVITATION_SIGNING_KEYS = JSON.stringify({
      test: "A".repeat(43),
    });
    process.env.INVITATION_ACTIVE_KEY_ID = "test";
    const beforeInvitations = await applicationDb
      .select()
      .from(identityInvitations);
    const beforeAttempts = await applicationDb
      .select()
      .from(identityInvitationAttempts);
    const beforeAudits = await applicationDb
      .select()
      .from(identityAuditEvents)
      .where(eq(identityAuditEvents.workspaceId, f.workspaceId));

    await expect(
      createInvitation(f.actor, f.workspaceId, "new@example.test", {
        hasVerifiedMemberEmail: reader,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(reader).toHaveBeenCalledTimes(1);
    expect(await applicationDb.select().from(identityInvitations)).toEqual(
      beforeInvitations,
    );
    expect(
      await applicationDb.select().from(identityInvitationAttempts),
    ).toEqual(beforeAttempts);
    expect(
      await applicationDb
        .select()
        .from(identityAuditEvents)
        .where(eq(identityAuditEvents.workspaceId, f.workspaceId)),
    ).toEqual(beforeAudits);
  });

  it("creates a normal invitation after a complete no-match read", async () => {
    const f = await fixture();
    process.env.INVITATION_SIGNING_KEYS = JSON.stringify({
      test: "B".repeat(43),
    });
    process.env.INVITATION_ACTIVE_KEY_ID = "test";
    const reader = vi.fn(async () => false);

    const result = await createInvitation(
      f.actor,
      f.workspaceId,
      "new-member@example.test",
      { hasVerifiedMemberEmail: reader },
    );

    expect(result.outcome).toBe("created");
    expect(result.invitation?.email).toBe("new-member@example.test");
    expect(reader).toHaveBeenCalledTimes(1);
    const rows = await applicationDb
      .select()
      .from(identityInvitationAttempts)
      .where(eq(identityInvitationAttempts.workspaceId, f.workspaceId));
    expect(rows).toHaveLength(1);
  });
});
