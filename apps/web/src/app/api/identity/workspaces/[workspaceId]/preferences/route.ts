import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { appendAudit } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { type AppTx, getDb } from "@/lib/db";
import {
  identityMemberPreferences,
  identityMemberships,
  identityWorkspacePreferences,
} from "@/lib/db/schema";
import { userId } from "@/modules/identity/domain/ids";
import { LANGUAGES } from "@/modules/identity/domain/prefs";

const body = z
  .object({
    membershipId: z.string().uuid().optional(),
    workspaceVersion: z.number().int().positive().optional(),
    memberVersion: z.number().int().positive().optional(),
    language: z.enum(LANGUAGES).optional(),
    notificationEmailEnabled: z.boolean().optional(),
    failedPosts: z.boolean().optional(),
    disclosureReview: z.boolean().optional(),
    personal: z
      .object({
        readyToReview: z.boolean().optional(),
        dailyDigest: z.boolean().optional(),
        urgentDecisions: z.boolean().optional(),
        unfinishedWork: z.boolean().optional(),
        usageCap: z.boolean().optional(),
        socialAccounts: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const runtime = "nodejs";
function wid(request: Request) {
  const id = new URL(request.url).pathname.split("/").at(-2);
  if (!id || !z.string().uuid().safeParse(id).success)
    throw new IdentityError("NOT_FOUND", "Workspace not found.");
  return id;
}
// A personal preferences row is deleted with its membership. Read both
// scopes at one statement snapshot, including when either row is absent.
async function preferences(tx: AppTx, id: string, actorId: string) {
  const [row] = await tx
    .select({
      membershipId: identityMemberships.id,
      workspace: identityWorkspacePreferences,
      member: identityMemberPreferences,
    })
    .from(identityMemberships)
    .leftJoin(
      identityWorkspacePreferences,
      eq(
        identityWorkspacePreferences.workspaceId,
        identityMemberships.workspaceId,
      ),
    )
    .leftJoin(
      identityMemberPreferences,
      and(
        eq(
          identityMemberPreferences.workspaceId,
          identityMemberships.workspaceId,
        ),
        eq(identityMemberPreferences.userId, identityMemberships.userId),
      ),
    )
    .where(
      and(
        eq(identityMemberships.workspaceId, id),
        eq(identityMemberships.userId, actorId),
      ),
    )
    .limit(1);
  if (!row) throw new IdentityError("NOT_FOUND", "Workspace not found.");
  const { membershipId, workspace, member } = row;
  return {
    membershipId,
    workspace: {
      language: workspace?.language ?? "English",
      notificationEmailEnabled: workspace?.notificationEmailEnabled ?? true,
      failedPosts: workspace?.failedPosts ?? true,
      disclosureReview: workspace?.disclosureReview ?? true,
      version: workspace?.version ?? 1,
    },
    member: {
      readyToReview: member?.readyToReview ?? true,
      dailyDigest: member?.dailyDigest ?? true,
      urgentDecisions: member?.urgentDecisions ?? true,
      unfinishedWork: member?.unfinishedWork ?? false,
      usageCap: member?.usageCap ?? false,
      socialAccounts: member?.socialAccounts ?? true,
      version: member?.version ?? 1,
    },
  };
}
export const GET = identityRoute(async (request) => {
  const actor = await requireActor(),
    id = wid(request);
  return getDb().transaction((tx) => preferences(tx, id, actor.userId));
});
export const PATCH = identityRoute(async (request) => {
  guardMutation(request);
  const input = await readJson(request, body);
  const actor = await requireActor();
  const id = wid(request);
  const hasWorkspace =
    input.language !== undefined ||
    input.notificationEmailEnabled !== undefined ||
    input.failedPosts !== undefined ||
    input.disclosureReview !== undefined;
  const hasPersonal =
    !!input.personal && Object.keys(input.personal).length > 0;
  const hasOwnerFields =
    input.notificationEmailEnabled !== undefined ||
    input.failedPosts !== undefined ||
    input.disclosureReview !== undefined;
  if (!hasWorkspace && !hasPersonal)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Choose at least one preference.",
    );
  if (hasWorkspace && input.workspaceVersion === undefined)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Workspace preference version is required.",
    );
  if (hasPersonal && input.memberVersion === undefined)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Personal preference version is required.",
    );
  return withWorkspaceMutation(
    actor,
    id,
    hasOwnerFields ? "owner" : "member",
    async (tx, ctx) => {
      const { membershipId, workspace, member } = await preferences(
        tx,
        id,
        actor.userId,
      );
      if (
        input.membershipId !== undefined &&
        membershipId !== input.membershipId
      )
        throw new IdentityError(
          "CONFLICT",
          "Your workspace membership changed. Reload current preferences.",
        );
      if (hasWorkspace) {
        if (workspace.version !== input.workspaceVersion)
          throw new IdentityError("CONFLICT", "Workspace preferences changed.");
        const changes = {
          ...(input.language ? { language: input.language } : {}),
          ...(input.notificationEmailEnabled !== undefined
            ? { notificationEmailEnabled: input.notificationEmailEnabled }
            : {}),
          ...(input.failedPosts !== undefined
            ? { failedPosts: input.failedPosts }
            : {}),
          ...(input.disclosureReview !== undefined
            ? { disclosureReview: input.disclosureReview }
            : {}),
          version: workspace.version + 1,
        };
        await tx
          .insert(identityWorkspacePreferences)
          .values({ workspaceId: id, ...changes })
          .onConflictDoUpdate({
            target: identityWorkspacePreferences.workspaceId,
            set: { ...changes, updatedAt: new Date() },
          });
      }
      if (hasPersonal) {
        if (member.version !== input.memberVersion)
          throw new IdentityError("CONFLICT", "Personal preferences changed.");
        const changes = { ...input.personal, version: member.version + 1 };
        await tx
          .insert(identityMemberPreferences)
          .values({ workspaceId: id, userId: actor.userId, ...changes })
          .onConflictDoUpdate({
            target: [
              identityMemberPreferences.workspaceId,
              identityMemberPreferences.userId,
            ],
            set: { ...changes, updatedAt: new Date() },
          });
      }
      await appendAudit(tx, {
        workspaceId: ctx.workspaceId,
        actorUserId: userId(actor.userId),
        actorKind: "user",
        action: "identity.preferences.updated",
        targetType: "preferences",
        targetId: id,
        metadata: { workspace: hasWorkspace, personal: hasPersonal },
      });
      return preferences(tx, id, actor.userId);
    },
  );
});
