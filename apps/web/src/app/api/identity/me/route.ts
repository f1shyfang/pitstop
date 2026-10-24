import { eq } from "drizzle-orm";
import { identityRoute } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import { identityPreferences, users } from "@/lib/db/schema";
export const runtime = "nodejs";
export const GET = identityRoute(async () => {
  const actor = await requireActor();
  const db = getDb();
  const [row] = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      imageUrl: users.imageUrl,
      email: users.email,
      timezone: identityPreferences.timezone,
      region: identityPreferences.region,
      selectedWorkspaceId: identityPreferences.selectedWorkspaceId,
      version: identityPreferences.version,
    })
    .from(users)
    .leftJoin(identityPreferences, eq(identityPreferences.userId, users.id))
    .where(eq(users.id, actor.userId))
    .limit(1);
  return {
    actor: {
      id: row.id,
      displayName: row.displayName,
      imageUrl: row.imageUrl,
      email: row.email,
      timezone: row.timezone ?? "UTC",
      region: row.region ?? null,
    },
    selectedWorkspaceId: row.selectedWorkspaceId ?? null,
    preferenceVersion: row.version ?? 1,
  };
});
