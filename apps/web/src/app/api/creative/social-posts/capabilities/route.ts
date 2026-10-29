import { auth } from "@clerk/nextjs/server";
import { requireActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db";
import { createSocialCapabilities } from "@/modules/creative/social-posts/presentation/capabilities";
import { resolveDatasetBindingInTransaction } from "@/modules/identity/application/dataset-bindings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = createSocialCapabilities(
  async () => (await auth()).userId,
  async (workspaceId) => {
    const actor = await requireActor();
    await getDb().transaction((tx) =>
      resolveDatasetBindingInTransaction(tx, actor, workspaceId),
    );
  },
);
