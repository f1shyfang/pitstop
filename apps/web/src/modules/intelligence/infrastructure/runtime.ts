import { guardMutation } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { IntelligenceRuntime } from "../presentation/handlers";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

/**
 * Root integration seam. The current checkout has no @/lib/db, @/lib/auth/* or
 * @/lib/api/* Identity exports. Do not replace these with local auth/workspace
 * logic; root wires this exact seam to Identity's runtime when it is published.
 */
export function getIntelligenceRuntime(): IntelligenceRuntime | null {
  const repository = new IntelligenceRepository(async (workspaceId, run) => {
    const actor = await requireActor();
    return withWorkspaceMutation(actor, workspaceId, "owner", (tx) =>
      run(tx as unknown as AppTxExecutor),
    );
  });
  return {
    async requireActor() {
      return requireActor();
    },
    async withWorkspace(actor, workspaceId, required, run) {
      return withWorkspaceMutation(
        actor as Awaited<ReturnType<typeof requireActor>>,
        workspaceId,
        required,
        (tx, context) =>
          run(
            {
              workspaceId: context.workspaceId,
              userId: actor.userId,
              role: context.role,
            },
            tx as unknown as AppTxExecutor,
          ),
      );
    },
    guardMutation,
    repository,
    idempotencySecret: process.env.INTELLIGENCE_IDEMPOTENCY_HMAC_KEY,
  };
}
