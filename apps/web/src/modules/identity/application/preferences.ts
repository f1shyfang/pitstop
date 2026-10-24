import "server-only";
import { eq } from "drizzle-orm";
import type { WorkspacePreferencesDto } from "@/lib/api/contracts";
import type { AppTx } from "@/lib/db";
import { identityWorkspacePreferences } from "@/lib/db/schema";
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
