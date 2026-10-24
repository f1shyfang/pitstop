import { mutateBilling } from "@/modules/billing/presentation/http";
export const dynamic = "force-dynamic";
export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
) {
  return mutateBilling(
    request,
    (await context.params).workspaceId,
    "reservation",
  );
}
