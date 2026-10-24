import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import { identityMemberships, identityPreferences } from "@/lib/db/schema";

const body = z
  .object({
    version: z.number().int().positive(),
    selectedWorkspaceId: z.string().uuid().nullable().optional(),
    timezone: z
      .enum([
        "Australia/Sydney",
        "Australia/Perth",
        "Pacific/Auckland",
        "Europe/London",
        "America/New_York",
        "America/Los_Angeles",
        "UTC",
      ])
      .optional(),
    region: z
      .enum(["AU", "NZ", "GB", "US", "CA", "SG", "IN"])
      .nullable()
      .optional(),
  })
  .strict();
export const runtime = "nodejs";
export const PATCH = identityRoute(async (request) => {
  guardMutation(request);
  const input = await readJson(request, body);
  const actor = await requireActor();
  return getDb().transaction(async (tx) => {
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
});
