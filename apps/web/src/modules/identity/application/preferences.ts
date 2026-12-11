import "server-only";
import { and, eq } from "drizzle-orm";
import type { WorkspacePreferencesDto } from "@/lib/api/contracts";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import {
  identityMemberships,
  identityPreferences,
  identityWorkspacePreferences,
} from "@/lib/db/schema";
import type { WorkspaceId } from "@/modules/identity/domain/ids";
export async function getWorkspacePreferences(
  tx: AppTx,
  id: WorkspaceId,
): Promise<WorkspacePreferencesDto> {
  const [row] = await tx
    .select()
    .from(identityWorkspacePreferences)
    .where(eq(identityWorkspacePreferences.workspaceId, id))
    .limit(1);
  return {
    language: row?.language ?? "English",
    notificationEmailEnabled: row?.notificationEmailEnabled ?? true,
    failedPosts: row?.failedPosts ?? true,
    disclosureReview: row?.disclosureReview ?? true,
    version: row?.version ?? 1,
  };
}

export async function readActorTimeZonePreference(
  tx: AppTx,
  userId: Actor["userId"],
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

export type ActorPreferenceInput = {
  version: number;
  selectedWorkspaceId?: string | null;
  timezone?: string;
  region?: string | null;
};

export async function updateActorPreferences(
  db: AppDb,
  actor: Actor,
  input: ActorPreferenceInput,
) {
  return db.transaction(async (tx) => {
    const [prefs] = await tx
      .select()
      .from(identityPreferences)
      .where(eq(identityPreferences.userId, actor.userId))
      .limit(1);
    if (!prefs || prefs.version !== input.version)
      throw new IdentityError(
        "CONFLICT",
        "Preferences changed. Refresh and try again.",
      );
    if (input.selectedWorkspaceId === null) {
      const [membership] = await tx
        .select({ userId: identityMemberships.userId })
        .from(identityMemberships)
        .where(eq(identityMemberships.userId, actor.userId))
        .limit(1);
      if (membership)
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Cannot clear the selected workspace while memberships exist.",
        );
    }
    if (
      input.selectedWorkspaceId !== undefined &&
      input.selectedWorkspaceId !== null
    ) {
      const [membership] = await tx
        .select({ userId: identityMemberships.userId })
        .from(identityMemberships)
        .where(
          and(
            eq(identityMemberships.userId, actor.userId),
            eq(identityMemberships.workspaceId, input.selectedWorkspaceId),
          ),
        )
        .limit(1);
      if (!membership)
        throw new IdentityError("NOT_FOUND", "Workspace not found.");
    }
    const [updated] = await tx
      .update(identityPreferences)
      .set({
        ...(input.selectedWorkspaceId !== undefined
          ? { selectedWorkspaceId: input.selectedWorkspaceId }
          : {}),
        ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
        ...(input.region !== undefined ? { region: input.region } : {}),
        version: prefs.version + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(identityPreferences.userId, actor.userId),
          eq(identityPreferences.version, input.version),
        ),
      )
      .returning();
    if (!updated)
      throw new IdentityError(
        "CONFLICT",
        "Preferences changed. Refresh and try again.",
      );
    return {
      preferences: {
        selectedWorkspaceId: updated.selectedWorkspaceId,
        timezone: updated.timezone,
        region: updated.region,
        version: updated.version,
      },
    };
  });
}
