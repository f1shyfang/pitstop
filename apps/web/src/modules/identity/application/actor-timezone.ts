import "server-only";
import { eq } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { identityPreferences } from "@/lib/db/schema";
import type { UserId } from "@/modules/identity/domain/ids";

export async function readActorTimeZonePreference(
  tx: AppTx,
  userId: UserId,
): Promise<{ timezone: string; preferenceVersion: number }> {
  const [row] = await tx
    .select({
      timezone: identityPreferences.timezone,
      preferenceVersion: identityPreferences.version,
    })
    .from(identityPreferences)
    .where(eq(identityPreferences.userId, userId))
    .limit(1);
  return row ?? { timezone: "UTC", preferenceVersion: 1 };
}
