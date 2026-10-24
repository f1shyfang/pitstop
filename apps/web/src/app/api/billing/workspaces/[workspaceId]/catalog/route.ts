import { readBilling } from "@/modules/billing/presentation/http";
export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  return readBilling(request, (await context.params).workspaceId, "catalog");
}
