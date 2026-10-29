import { runBillingOutbox } from "@/modules/billing/presentation/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  return runBillingOutbox(request);
}
