import { createOutboundRuntime } from "@/modules/creative/outbound/infrastructure/runtime";
import { createOutboundHandler } from "@/modules/creative/outbound/presentation/handler";
export const runtime = "nodejs";
type Context = { params: Promise<{ workspaceId: string; path: string[] }> };
async function handle(request: Request, context: Context) {
  const { workspaceId, path } = await context.params;
  return createOutboundHandler(createOutboundRuntime().workflow)(
    request,
    workspaceId,
    path,
  );
}
export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
