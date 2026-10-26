import { handleStripeWebhook } from "@/modules/billing/presentation/stripe-webhook";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return handleStripeWebhook(request);
}
