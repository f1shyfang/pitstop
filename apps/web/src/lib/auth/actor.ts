import "server-only";
import { auth, currentUser } from "@clerk/nextjs/server";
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
export async function requireActor(
  options: { tx?: AppTx } = {},
): Promise<Actor> {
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

function profileImageUrl(value: string | null) {
  if (!value || value.length > 2048) return null;
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password) return null;
  return url.href.length <= 2048 ? url.href : null;
}

export async function provisionActor(): Promise<Actor> {
  const session = await auth();
  if (!session.userId || !session.sessionId)
    throw new IdentityError("UNAUTHENTICATED", "Sign in to continue.");
  let profile: Awaited<ReturnType<typeof currentUser>>;
  try {
    profile = await currentUser();
  } catch {
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Your profile could not be loaded. Please try again.",
    );
  }
  if (!profile || profile.id !== session.userId)
    throw new IdentityError("UNAUTHENTICATED", "Sign in to continue.");
  const primary = profile.emailAddresses.find(
    (item) =>
      item.id === profile.primaryEmailAddressId &&
      item.verification?.status === "verified",
  );
  const fullName =
    profile.fullName ??
    [profile.firstName, profile.lastName].filter(Boolean).join(" ");
  const name = fullName.trim() || profile.username?.trim();
  const syncedAt = new Date();
  const mirror = {
    email: primary?.emailAddress.toLowerCase() ?? null,
    displayName: name
      ? Array.from(name).slice(0, 200).join("").trimEnd()
      : null,
    imageUrl: profileImageUrl(profile.imageUrl),
    profileSyncedAt: syncedAt,
    updatedAt: syncedAt,
  };
  const [user] = await getDb()
    .insert(users)
    .values({ clerkUserId: session.userId, ...mirror })
    .onConflictDoUpdate({ target: users.clerkUserId, set: mirror })
    .returning({ id: users.id });
  return {
    userId: userId(user.id),
    clerkUserId: session.userId,
    sessionId: session.sessionId,
  } as Actor;
}
