import "server-only";
import { eq } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { type AppTx, getDb } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { type UserId, userId } from "@/modules/identity/domain/ids";
export type Actor = Readonly<{
  userId: UserId;
  clerkUserId: string;
  sessionId: string;
  readonly __actor: unique symbol;
}>;
let clerkServerModule:
  | Promise<typeof import("@clerk/nextjs/server")>
  | undefined;
function loadClerkServer() {
  // Share module loading only; auth() still resolves each request's session.
  if (!clerkServerModule) clerkServerModule = import("@clerk/nextjs/server");
  return clerkServerModule;
}
export async function requireActor(
  options: { tx?: AppTx } = {},
): Promise<Actor> {
  const { auth } = await loadClerkServer();
  const session = await auth();
  if (!session.userId || !session.sessionId)
    throw new IdentityError("UNAUTHENTICATED", "Sign in to continue.");
  const [user] = await (options.tx ?? getDb())
    .select({ id: users.id })
    .from(users)
    .where(eq(users.clerkUserId, session.userId))
    .limit(1);
  if (!user) throw new IdentityError("CONFLICT", "Initialize your account.");
  return {
    userId: userId(user.id),
    clerkUserId: session.userId,
    sessionId: session.sessionId,
  } as Actor;
}
export async function provisionActor(): Promise<Actor> {
  const { auth, currentUser } = await loadClerkServer();
  const session = await auth();
  if (!session.userId || !session.sessionId)
    throw new IdentityError("UNAUTHENTICATED", "Sign in to continue.");
  const profile = await currentUser();
  if (!profile || profile.id !== session.userId)
    throw new IdentityError("UNAUTHENTICATED", "Sign in to continue.");
  const primary = profile.emailAddresses.find(
    (item) =>
      item.id === profile.primaryEmailAddressId &&
      item.verification?.status === "verified",
  );
  const name =
    [profile.firstName, profile.lastName]
      .filter(Boolean)
      .join(" ")
      .slice(0, 200) || null;
  const [user] = await getDb()
    .insert(users)
    .values({
      clerkUserId: session.userId,
      email: primary?.emailAddress.toLowerCase() ?? null,
      displayName: name,
      imageUrl: profile.imageUrl || null,
      profileSyncedAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: users.clerkUserId,
      set: {
        email: primary?.emailAddress.toLowerCase() ?? null,
        displayName: name,
        imageUrl: profile.imageUrl || null,
        profileSyncedAt: new Date(),
        updatedAt: new Date(),
      },
    })
    .returning({ id: users.id });
  return {
    userId: userId(user.id),
    clerkUserId: session.userId,
    sessionId: session.sessionId,
  } as Actor;
}
