import "server-only";
import type { StripeConfig } from "./stripe-adapter";

/** Reads only the named optional server settings. Missing configuration keeps all Stripe effects closed. */
export function stripeConfigFromEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): StripeConfig | null {
  const secretKey = source.STRIPE_SECRET_KEY;
  const webhookSecret = source.STRIPE_WEBHOOK_SECRET;
  const returnBaseUrl = source.STRIPE_RETURN_BASE_URL ?? source.APP_ORIGIN;
  const rawPrices = source.STRIPE_PRICE_IDS;
  if (
    !secretKey ||
    !/^sk_(test|live)_[A-Za-z0-9]+$/.test(secretKey) ||
    !webhookSecret ||
    !/^whsec_[A-Za-z0-9]+$/.test(webhookSecret) ||
    !returnBaseUrl
  )
    return null;
  let priceIds: Record<string, string> = {};
  try {
    if (!rawPrices)
      return { secretKey, webhookSecret, returnBaseUrl, priceIds };
    const parsed: unknown = JSON.parse(rawPrices);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return null;
    priceIds = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (
        !/^[A-Za-z0-9:_-]{1,80}$/.test(key) ||
        typeof value !== "string" ||
        !/^price_[A-Za-z0-9]+$/.test(value)
      )
        return null;
      priceIds[key] = value;
    }
  } catch {
    return null;
  }
  return { secretKey, webhookSecret, returnBaseUrl, priceIds };
}
