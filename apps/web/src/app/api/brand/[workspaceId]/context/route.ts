import { runBrandRoute } from "../../../../../modules/brand/presentation/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  return runBrandRoute(request, workspaceId, "read", async ({ workspaceId: authorizedId }, transaction, { service }) => service.readContext(authorizedId, undefined, transaction));
}
