import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { appendAudit } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import {
  identityMemberPreferences,
  identityMemberships,
  identityWorkspacePreferences,
} from "@/lib/db/schema";
import { getWorkspacePreferences } from "@/modules/identity/application/preferences";
import { userId } from "@/modules/identity/domain/ids";
import { LANGUAGES } from "@/modules/identity/domain/prefs";

const body = z
  .object({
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
export const GET = identityRoute(async (request) => {
  const actor = await requireActor(),
    id = wid(request);
  return getDb().transaction(async (tx) => {
    const [member] = await tx
      .select()
      .from(identityMemberPreferences)
      .where(
        and(
          eq(identityMemberPreferences.workspaceId, id),
          eq(identityMemberPreferences.userId, actor.userId),
        ),
      )
      .limit(1);
    const result = await tx.execute(
      sql`select p.language, p.notification_email_enabled as "notificationEmailEnabled", p.failed_posts as "failedPosts", p.disclosure_review as "disclosureReview", p.version from identity_workspace_preferences p join identity_memberships m on m.workspace_id = p.workspace_id where p.workspace_id = ${id} and m.user_id = ${actor.userId} limit 1`,
    );
    const workspace = [...result][0] as
      | {
          language: string;
          notificationEmailEnabled: boolean;
          failedPosts: boolean;
          disclosureReview: boolean;
          version: number;
        }
      | undefined;
    if (!workspace && !member) {
      const [membership] = await tx
        .select({ userId: identityMemberships.userId })
        .from(identityMemberships)
        .where(
          and(
            eq(identityMemberships.workspaceId, id),
            eq(identityMemberships.userId, actor.userId),
          ),
        )
        .limit(1);
      if (!membership)
        throw new IdentityError("NOT_FOUND", "Workspace not found.");
    }
    return {
      workspace: workspace ?? {
        language: "English",
        notificationEmailEnabled: true,
        failedPosts: true,
        disclosureReview: true,
        version: 1,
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
  });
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
      let workspace = await getWorkspacePreferences(tx, ctx.workspaceId);
      let member = (
        await tx
          .select()
          .from(identityMemberPreferences)
          .where(
            and(
              eq(identityMemberPreferences.workspaceId, id),
              eq(identityMemberPreferences.userId, actor.userId),
            ),
          )
          .limit(1)
      )[0];
      if (hasWorkspace) {
        if (workspace.version !== input.workspaceVersion)
          throw new IdentityError("CONFLICT", "Workspace preferences changed.");
        const [row] = await tx
          .insert(identityWorkspacePreferences)
          .values({
            workspaceId: id,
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
          })
          .onConflictDoUpdate({
            target: identityWorkspacePreferences.workspaceId,
            set: {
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
              updatedAt: new Date(),
            },
          })
          .returning();
        workspace = {
          language: row.language,
          notificationEmailEnabled: row.notificationEmailEnabled,
          failedPosts: row.failedPosts,
          disclosureReview: row.disclosureReview,
          version: row.version,
        };
      }
      if (hasPersonal) {
        if ((member?.version ?? 1) !== input.memberVersion)
          throw new IdentityError("CONFLICT", "Personal preferences changed.");
        const [row] = await tx
          .insert(identityMemberPreferences)
          .values({ workspaceId: id, userId: actor.userId, ...input.personal })
          .onConflictDoUpdate({
            target: [
              identityMemberPreferences.workspaceId,
              identityMemberPreferences.userId,
            ],
            set: {
              ...input.personal,
              version: (member?.version ?? 1) + 1,
              updatedAt: new Date(),
            },
          })
          .returning();
        member = row;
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
      return {
        workspace,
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
    },
  );
});
