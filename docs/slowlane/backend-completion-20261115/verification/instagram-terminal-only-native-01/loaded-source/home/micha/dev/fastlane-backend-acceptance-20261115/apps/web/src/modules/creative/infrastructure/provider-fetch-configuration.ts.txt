import "server-only";
import { PROVIDER_FETCH_PATH } from "../application/provider-fetch-contract";
/** Operator must verify this exact owned HTTPS domain/prefix with TikTok. The
 * SHA256 identifies that actual verification evidence; it does not verify the
 * domain, approve the app, or enable an unaudited fallback by itself. */
export function providerFetchConfiguration() {
  const origin = process.env.APP_ORIGIN,
    urlPropertyRevision = process.env.PUBLISHING_TIKTOK_URL_PROPERTY_SHA256;
  if (
    !origin ||
    !urlPropertyRevision ||
    !/^[a-f0-9]{64}$/u.test(urlPropertyRevision)
  )
    return null;
  try {
    const parsed = new URL(origin);
    if (
      parsed.protocol !== "https:" ||
      parsed.origin !== origin ||
      parsed.username ||
      parsed.password ||
      ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
    )
      return null;
    return Object.freeze({
      origin: parsed.origin,
      prefix: parsed.origin + PROVIDER_FETCH_PATH,
      urlPropertyRevision,
    });
  } catch {
    return null;
  }
}
