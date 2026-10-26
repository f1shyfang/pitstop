import { readReferralSummary } from "@/modules/billing/presentation/http";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return readReferralSummary(request);
}
