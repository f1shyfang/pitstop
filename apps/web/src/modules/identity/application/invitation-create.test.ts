import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  afterAll,
  afterEach,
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function deferredVoid() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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

async function fixture(options: { duplicateContactFirst?: boolean } = {}) {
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
  const duplicateContactId = crypto.randomUUID();
  const insertDuplicateContact = () =>
    applicationDb.insert(users).values({
      id: duplicateContactId,
      clerkUserId: `user_nonmember_${crypto.randomUUID()}`,
      email: primaryEmail,
    });
  if (options.duplicateContactFirst) await insertDuplicateContact();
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
  if (!options.duplicateContactFirst) await insertDuplicateContact();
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
    duplicateContactId,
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

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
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

  it.each([true, false])(
    "treats a verified secondary member address as a no-op with duplicate contact order %s",
    async (duplicateContactFirst) => {
      const f = await fixture({ duplicateContactFirst });
      const secondary = `secondary-${crypto.randomUUID()}@example.test`;
      await applicationDb
        .update(users)
        .set({ email: secondary })
        .where(eq(users.id, f.legacyMemberUserId));
      const duplicateContacts = await applicationDb
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, f.primaryEmail));
      expect(duplicateContacts.map(({ id }) => id)).toContain(f.memberUserId);
      expect(duplicateContacts.map(({ id }) => id)).toContain(
        f.duplicateContactId,
      );
      expect(duplicateContacts).toHaveLength(2);
      const lookup = vi.fn(async (subject: string) =>
        profileFor(subject, f, secondary),
      );
      const verifyEmail = createBoundedClerkMemberEmailReader(
        async () => lookup,
      );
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
    },
  );

  it.each([true, false])(
    "detects a primary-email member despite duplicate contact insertion order %s",
    async (duplicateContactFirst) => {
      const f = await fixture({ duplicateContactFirst });
      const contacts = await applicationDb
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, f.primaryEmail));
      expect(contacts.map(({ id }) => id)).toContain(f.memberUserId);
      expect(contacts.map(({ id }) => id)).toContain(f.duplicateContactId);
      expect(contacts).toHaveLength(2);
      const lookup = vi.fn(async (subject: string) => ({
        id: subject,
        emailAddresses:
          subject === f.memberClerkId
            ? [
                {
                  emailAddress: f.primaryEmail,
                  verification: { status: "verified" },
                },
              ]
            : [],
      }));
      const reader = createBoundedClerkMemberEmailReader(async () => lookup);

      const result = await createInvitation(
        f.actor,
        f.workspaceId,
        f.primaryEmail,
        { hasVerifiedMemberEmail: reader },
      );

      expect(result).toEqual({ invitation: null, outcome: "already_member" });
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(
        await applicationDb
          .select()
          .from(identityInvitations)
          .where(eq(identityInvitations.workspaceId, f.workspaceId)),
      ).toHaveLength(0);
    },
  );

  it.each(["subject-change", "member-rejoin"] as const)(
    "fails with conflict when the owner-fenced snapshot changes during provider read: %s",
    async (change) => {
      const f = await fixture();
      const reader = vi.fn(async () => {
        if (change === "subject-change") {
          await applicationDb
            .update(users)
            .set({ clerkUserId: `${f.memberClerkId}_changed` })
            .where(eq(users.id, f.memberUserId));
        } else {
          await applicationDb
            .delete(identityMemberships)
            .where(eq(identityMemberships.userId, f.memberUserId));
          await applicationDb.insert(identityMemberships).values({
            workspaceId: f.workspaceId,
            userId: f.memberUserId,
          });
        }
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
    },
  );

  it("denies a lost owner at the final fence without creating invitation state", async () => {
    const f = await fixture();
    const reader = vi.fn(async () => {
      await applicationDb
        .update(identityWorkspaces)
        .set({ ownerUserId: f.memberUserId })
        .where(eq(identityWorkspaces.id, f.workspaceId));
      return false;
    });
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
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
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

  it("does not inspect provider profiles for a non-owner", async () => {
    const f = await fixture();
    const outsiderClerkId = `user_outsider_${crypto.randomUUID()}`;
    mocks.auth.mockResolvedValue({
      userId: outsiderClerkId,
      sessionId: "outsider-session",
    });
    mocks.currentUser.mockResolvedValue({
      id: outsiderClerkId,
      primaryEmailAddressId: "outsider-email",
      emailAddresses: [
        {
          id: "outsider-email",
          emailAddress: "outsider@example.test",
          verification: { status: "verified" },
        },
      ],
    });
    const outsider = await provisionActor();
    const reader = vi.fn(async () => false);

    await expect(
      createInvitation(outsider, f.workspaceId, "new@example.test", {
        hasVerifiedMemberEmail: reader,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(reader).not.toHaveBeenCalled();
  });

  it("fails closed on provider failure with no invitation, attempt, or audit writes", async () => {
    const f = await fixture();
    const reader = createBoundedClerkMemberEmailReader(async () => async () => {
      throw new Error("provider secret detail");
    });
    const transactionSpy = vi.spyOn(applicationDb, "transaction");

    await expect(
      createInvitation(f.actor, f.workspaceId, "new@example.test", {
        hasVerifiedMemberEmail: reader,
      }),
    ).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
      message: "Invitation member verification is unavailable.",
    });
    expect(transactionSpy).toHaveBeenCalledTimes(1);
    transactionSpy.mockRestore();
    expect(
      await applicationDb
        .select()
        .from(identityInvitations)
        .where(eq(identityInvitations.workspaceId, f.workspaceId)),
    ).toHaveLength(0);
    expect(
      await applicationDb
        .select()
        .from(identityInvitationAttempts)
        .where(eq(identityInvitationAttempts.workspaceId, f.workspaceId)),
    ).toHaveLength(0);
    expect(
      await applicationDb
        .select()
        .from(identityAuditEvents)
        .where(eq(identityAuditEvents.workspaceId, f.workspaceId)),
    ).toHaveLength(0);
  });

  it.each(["late-match", "late-nonmatch", "late-rejection"] as const)(
    "does not open the final transaction after timeout with %s provider work",
    async (lateOutcome) => {
      vi.useFakeTimers();
      const f = await fixture();
      const pending = new Map<string, ReturnType<typeof deferred<unknown>>>();
      const lookup = vi.fn((subject: string) => {
        const request = deferred<unknown>();
        pending.set(subject, request);
        return request.promise;
      });
      const reader = createBoundedClerkMemberEmailReader(async () => lookup, {
        concurrency: 1,
      });
      const transactionSpy = vi.spyOn(applicationDb, "transaction");
      const creation = createInvitation(
        f.actor,
        f.workspaceId,
        "new@example.test",
        { hasVerifiedMemberEmail: reader },
      );
      const failed = expect(creation).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
      });

      await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(5_000);
      await failed;
      expect(transactionSpy).toHaveBeenCalledTimes(1);

      const [subject, outstanding] = pending.entries().next().value ?? [];
      if (!subject || !outstanding)
        throw new Error("Expected a pending synthetic provider request.");
      if (lateOutcome === "late-match") {
        outstanding.resolve({
          id: subject,
          emailAddresses: [
            {
              emailAddress: "new@example.test",
              verification: { status: "verified" },
            },
          ],
        });
      } else if (lateOutcome === "late-nonmatch") {
        outstanding.resolve({ id: subject, emailAddresses: [] });
      } else {
        outstanding.reject(new Error("late provider rejection"));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(transactionSpy).toHaveBeenCalledTimes(1);
      transactionSpy.mockRestore();
      vi.useRealTimers();
      expect(
        await applicationDb
          .select()
          .from(identityInvitations)
          .where(eq(identityInvitations.workspaceId, f.workspaceId)),
      ).toHaveLength(0);
      expect(
        await applicationDb
          .select()
          .from(identityInvitationAttempts)
          .where(eq(identityInvitationAttempts.workspaceId, f.workspaceId)),
      ).toHaveLength(0);
      expect(
        await applicationDb
          .select()
          .from(identityAuditEvents)
          .where(eq(identityAuditEvents.workspaceId, f.workspaceId)),
      ).toHaveLength(0);
    },
  );

  it("leaves an existing pending invitation and attempt unchanged", async () => {
    const f = await fixture();
    const email = `pending-${crypto.randomUUID()}@example.test`;
    const id = crypto.randomUUID();
    const createdAt = new Date();
    await applicationDb.transaction(async (tx) => {
      await tx.insert(identityInvitations).values({
        id,
        workspaceId: f.workspaceId,
        email,
        createdBy: f.actor.userId,
        keyId: "existing-key",
        nonce: "existing-nonce",
        tokenHash: crypto.randomUUID().replaceAll("-", ""),
        status: "pending",
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 14 * 24 * 60 * 60 * 1000),
        deliveryStatus: "queued",
        attemptSequence: 1,
      });
      await tx.insert(identityInvitationAttempts).values({
        workspaceId: f.workspaceId,
        invitationId: id,
        sequence: 1,
        status: "queued",
        requestedBy: f.actor.userId,
      });
    });
    const beforeInvitation = await applicationDb
      .select()
      .from(identityInvitations)
      .where(eq(identityInvitations.id, id));
    const beforeAttempts = await applicationDb
      .select()
      .from(identityInvitationAttempts)
      .where(eq(identityInvitationAttempts.invitationId, id));
    const beforeAudits = await applicationDb
      .select()
      .from(identityAuditEvents)
      .where(eq(identityAuditEvents.workspaceId, f.workspaceId));
    const reader = vi.fn(async () => false);

    const result = await createInvitation(f.actor, f.workspaceId, email, {
      hasVerifiedMemberEmail: reader,
    });

    expect(result).toEqual({
      invitation: expect.objectContaining({ id }),
      outcome: "existing_pending",
    });
    expect(reader).toHaveBeenCalledTimes(1);
    expect(
      await applicationDb
        .select()
        .from(identityInvitations)
        .where(eq(identityInvitations.id, id)),
    ).toEqual(beforeInvitation);
    expect(
      await applicationDb
        .select()
        .from(identityInvitationAttempts)
        .where(eq(identityInvitationAttempts.invitationId, id)),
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

  it("caps genuinely new invitations at twenty per owner and workspace per rolling hour", async () => {
    const f = await fixture();
    process.env.INVITATION_SIGNING_KEYS = JSON.stringify({
      test: "B".repeat(43),
    });
    process.env.INVITATION_ACTIVE_KEY_ID = "test";
    const reader = vi.fn(async () => false);

    for (let index = 0; index < 20; index++) {
      const result = await createInvitation(
        f.actor,
        f.workspaceId,
        `invite-${index}@example.test`,
        { hasVerifiedMemberEmail: reader },
      );
      expect(result.outcome).toBe("created");
    }

    expect(
      (
        await createInvitation(
          f.actor,
          f.workspaceId,
          "invite-0@example.test",
          {
            hasVerifiedMemberEmail: reader,
          },
        )
      ).outcome,
    ).toBe("existing_pending");
    reader.mockResolvedValueOnce(true);
    expect(
      (
        await createInvitation(f.actor, f.workspaceId, f.primaryEmail, {
          hasVerifiedMemberEmail: reader,
        })
      ).outcome,
    ).toBe("already_member");

    await expect(
      createInvitation(f.actor, f.workspaceId, "invite-21@example.test", {
        hasVerifiedMemberEmail: reader,
      }),
    ).rejects.toMatchObject({
      code: "RATE_LIMITED",
      status: 429,
      fields: { retryAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) },
    });
    expect(
      await applicationDb
        .select()
        .from(identityInvitations)
        .where(eq(identityInvitations.workspaceId, f.workspaceId)),
    ).toHaveLength(20);
  });

  it("returns the first admissible retry time when history already exceeds the cap", async () => {
    const f = await fixture();
    process.env.INVITATION_SIGNING_KEYS = JSON.stringify({
      test: "B".repeat(43),
    });
    process.env.INVITATION_ACTIVE_KEY_ID = "test";
    const now = Date.now();
    const createdAt = Array.from(
      { length: 21 },
      (_, index) => new Date(now - (21 - index) * 60_000),
    );
    await applicationDb.insert(identityInvitations).values(
      createdAt.map((created, index) => ({
        id: crypto.randomUUID(),
        workspaceId: f.workspaceId,
        email: `prior-${index}@example.test`,
        createdBy: f.actor.userId,
        keyId: "test",
        nonce: `prior-nonce-${index}`,
        tokenHash: String(index).padStart(64, "0"),
        status: "revoked" as const,
        createdAt: created,
        expiresAt: new Date(created.getTime() + 14 * 24 * 60 * 60 * 1000),
        revokedAt: created,
      })),
    );
    const expectedRetryAt = new Date(createdAt[1].getTime() + 60 * 60 * 1000);
    let rateLimitError: unknown;
    try {
      await createInvitation(f.actor, f.workspaceId, "after-cap@example.test", {
        hasVerifiedMemberEmail: async () => false,
      });
    } catch (error) {
      rateLimitError = error;
    }
    expect(rateLimitError).toMatchObject({
      code: "RATE_LIMITED",
      fields: { retryAt: expectedRetryAt.toISOString() },
    });

    vi.setSystemTime(expectedRetryAt);
    await expect(
      createInvitation(f.actor, f.workspaceId, "after-cap@example.test", {
        hasVerifiedMemberEmail: async () => false,
      }),
    ).resolves.toMatchObject({ outcome: "created" });
  });
});

const nativeDatabaseUrl = process.env.SLOWLANE_IDENTITY_NOOP_DATABASE_URL;

describe.skipIf(!nativeDatabaseUrl)(
  "createInvitation on the guarded isolated native PostgreSQL database",
  () => {
    let admin: ReturnType<typeof postgres> | undefined;
    let primaryClient: ReturnType<typeof postgres> | undefined;
    let barrierClient: ReturnType<typeof postgres> | undefined;
    let nativeDb: AppDb;
    let isolatedSchema: string | undefined;
    let isolatedSchemaCreated = false;

    async function migrate(sqlText: string) {
      if (!primaryClient)
        throw new Error("Native database is not initialized.");
      for (const statement of sqlText
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await primaryClient.unsafe(statement);
    }

    async function nativeFixture() {
      if (!nativeDb) throw new Error("Native database is not initialized.");
      const clerkSubject = `native-owner-${crypto.randomUUID()}`;
      mocks.auth.mockResolvedValue({
        userId: clerkSubject,
        sessionId: `native-session-${crypto.randomUUID()}`,
      });
      mocks.currentUser.mockResolvedValue({
        id: clerkSubject,
        primaryEmailAddressId: "native-owner-email",
        emailAddresses: [
          {
            id: "native-owner-email",
            emailAddress: `owner-${crypto.randomUUID()}@example.test`,
            verification: { status: "verified" },
          },
        ],
      });
      const actor = await provisionActor();
      const memberUserId = crypto.randomUUID();
      const memberSubject = `native-member-${crypto.randomUUID()}`;
      await nativeDb.insert(users).values({
        id: memberUserId,
        clerkUserId: memberSubject,
        email: `primary-${crypto.randomUUID()}@example.test`,
      });
      const workspaceId = crypto.randomUUID();
      await nativeDb.transaction(async (tx) => {
        await tx.insert(identityWorkspaces).values({
          id: workspaceId,
          name: "Native invitation no-op fixture",
          ownerUserId: actor.userId,
        });
        await tx.insert(identityMemberships).values([
          { workspaceId, userId: actor.userId },
          { workspaceId, userId: memberUserId },
        ]);
      });
      return { actor, memberSubject, memberUserId, workspaceId };
    }

    beforeAll(async () => {
      if (!nativeDatabaseUrl)
        throw new Error("The guarded native database URL is required.");
      const expectedOid =
        process.env.SLOWLANE_IDENTITY_NOOP_EXPECTED_DATABASE_OID;
      if (!expectedOid || !/^[1-9][0-9]*$/.test(expectedOid))
        throw new Error(
          "A root-verified positive expected database OID is required before native setup.",
        );
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(nativeDatabaseUrl);
      } catch {
        throw new Error("The guarded native database URL is invalid.");
      }
      if (
        parsedUrl.protocol !== "postgres:" ||
        parsedUrl.hostname !== "127.0.0.1" ||
        parsedUrl.port !== "55432" ||
        parsedUrl.username !== "slowlane_test" ||
        parsedUrl.password !== "" ||
        parsedUrl.pathname !== "/slowlane_test_identity_noop_20261026" ||
        parsedUrl.search !== "" ||
        parsedUrl.hash !== ""
      )
        throw new Error(
          "The guarded native database URL must identify the exact isolated local target.",
        );

      admin = postgres(nativeDatabaseUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 3,
        idle_timeout: 5,
      });
      const [identity] = await admin<
        {
          database_name: string;
          current_user: string;
          database_owner: string;
          database_oid: string;
          server_version: string;
          user_tables: number;
        }[]
      >`
        select
          current_database() as database_name,
          current_user as current_user,
          pg_get_userbyid(datdba) as database_owner,
          oid::text as database_oid,
          current_setting('server_version') as server_version,
          (select count(*)::int from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
           where c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
             and n.nspname not in ('pg_catalog', 'information_schema')
             and n.nspname not like 'pg_toast%') as user_tables
        from pg_database
        where datname = current_database()
      `;
      if (
        identity?.database_name !== "slowlane_test_identity_noop_20261026" ||
        identity.current_user !== "slowlane_test" ||
        identity.database_owner !== "slowlane_test" ||
        identity.database_oid !== expectedOid ||
        !/^18\.6(?:\D|$)/.test(identity.server_version) ||
        identity.user_tables !== 0
      )
        throw new Error(
          "The native target failed its database identity, owner, version, OID, or empty-database preflight.",
        );

      isolatedSchema = `identity_invitation_noop_${crypto.randomUUID().replaceAll("-", "")}`;
      await admin.unsafe(`create schema "${isolatedSchema}"`);
      isolatedSchemaCreated = true;
      const options = {
        max: 1,
        prepare: false,
        connect_timeout: 3,
        idle_timeout: 5,
        connection: {
          search_path: isolatedSchema,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      } as const;
      primaryClient = postgres(nativeDatabaseUrl, options);
      barrierClient = postgres(nativeDatabaseUrl, options);
      await migrate(
        await readFile(
          new URL("../../../../drizzle/0000_create_users.sql", import.meta.url),
          "utf8",
        ),
      );
      await migrate(
        await readFile(
          new URL("../../../../drizzle/0001_sudden_salo.sql", import.meta.url),
          "utf8",
        ),
      );
      const foundation = (
        await readFile(
          new URL(
            "../../../../drizzle/0002_identity_foundation.sql",
            import.meta.url,
          ),
          "utf8",
        )
      ).replaceAll('"public".', `"${isolatedSchema}".`);
      await migrate(foundation);
      nativeDb = drizzlePostgres(primaryClient, { schema }) as unknown as AppDb;
      mocks.getDb.mockReturnValue(nativeDb);
    }, 30_000);

    afterAll(async () => {
      if (barrierClient) await barrierClient.end({ timeout: 3 });
      if (primaryClient) await primaryClient.end({ timeout: 3 });
      if (admin) {
        if (isolatedSchemaCreated && isolatedSchema)
          await admin.unsafe(
            `drop schema if exists "${isolatedSchema}" cascade`,
          );
        await admin.end({ timeout: 3 });
      }
    });

    it("uses the actual native membership rows for a verified-member no-op", async () => {
      const f = await nativeFixture();
      const client = primaryClient;
      if (!client) throw new Error("Native database is not initialized.");
      const email = `secondary-${crypto.randomUUID()}@example.test`;
      const lookup = vi.fn(async (subject: string) => ({
        id: subject,
        emailAddresses: [
          {
            emailAddress: `primary-${crypto.randomUUID()}@example.test`,
            verification: { status: "verified" },
          },
          ...(subject === f.memberSubject
            ? [{ emailAddress: email, verification: { status: "verified" } }]
            : []),
        ],
      }));
      const reader = createBoundedClerkMemberEmailReader(async () => lookup);

      const result = await createInvitation(f.actor, f.workspaceId, email, {
        hasVerifiedMemberEmail: reader,
      });

      expect(result).toEqual({ invitation: null, outcome: "already_member" });
      expect(lookup).toHaveBeenCalledTimes(2);
      const invitations = await client`
        select id from identity_invitations where workspace_id=${f.workspaceId}
      `;
      const attempts = await client`
        select id from identity_invitation_attempts where workspace_id=${f.workspaceId}
      `;
      expect(invitations).toHaveLength(0);
      expect(attempts).toHaveLength(0);
    });

    it("conflicts after a cross-connection membership remove and rejoin at the provider barrier", async () => {
      const f = await nativeFixture();
      const client = primaryClient;
      const concurrentClient = barrierClient;
      if (!client || !concurrentClient)
        throw new Error("Native database connections are not initialized.");
      const entered = deferredVoid();
      const release = deferredVoid();
      const reader = vi.fn(async () => {
        entered.resolve();
        await release.promise;
        return false;
      });
      const creation = createInvitation(
        f.actor,
        f.workspaceId,
        `new-${crypto.randomUUID()}@example.test`,
        { hasVerifiedMemberEmail: reader },
      );
      await entered.promise;
      await concurrentClient.begin(async (tx) => {
        await tx`
          delete from identity_memberships
          where workspace_id=${f.workspaceId} and user_id=${f.memberUserId}
        `;
        await tx`
          insert into identity_memberships (workspace_id,user_id)
          values (${f.workspaceId},${f.memberUserId})
        `;
      });
      release.resolve();

      await expect(creation).rejects.toMatchObject({ code: "CONFLICT" });
      expect(reader).toHaveBeenCalledTimes(1);
      expect(
        await client`
          select id from identity_invitations where workspace_id=${f.workspaceId}
        `,
      ).toHaveLength(0);
      expect(
        await client`
          select id from identity_invitation_attempts where workspace_id=${f.workspaceId}
        `,
      ).toHaveLength(0);
    });
  },
);
