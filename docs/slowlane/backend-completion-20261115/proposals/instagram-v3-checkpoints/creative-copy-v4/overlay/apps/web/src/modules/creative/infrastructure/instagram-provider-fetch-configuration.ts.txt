import "server-only";
import { createHash } from "node:crypto";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
export const INSTAGRAM_FETCH_PATH = "/api/creative/provider-media";
export const INSTAGRAM_FETCH_MAX_TTL_MS = 86_400_000;
export function instagramFetchConfiguration(
  env: NodeJS.ProcessEnv = process.env,
) {
  if (
    env.PUBLISHING_INSTAGRAM_FETCH_POLICY !==
      "instagram-original-init-24h-v1" ||
    !env.APP_ORIGIN
  )
    return null;
  try {
    const url = new URL(env.APP_ORIGIN);
    if (
      url.protocol !== "https:" ||
      url.origin !== env.APP_ORIGIN ||
      url.username ||
      url.password ||
      url.hostname === "localhost" ||
      url.hostname.endsWith(".localhost") ||
      /^\[|^[0-9.]+$/.test(url.hostname)
    )
      return null;
    const policyRevision = createHash("sha256")
      .update(
        canonicalJson({
          protocol: "creative-instagram-fetch-config-v1",
          origin: url.origin,
          path: INSTAGRAM_FETCH_PATH,
          maxTtlMs: INSTAGRAM_FETCH_MAX_TTL_MS,
          policy: env.PUBLISHING_INSTAGRAM_FETCH_POLICY,
        }),
      )
      .digest("hex");
    return Object.freeze({
      origin: url.origin,
      prefix: url.origin + INSTAGRAM_FETCH_PATH,
      policyRevision,
      maxTtlMs: INSTAGRAM_FETCH_MAX_TTL_MS,
    });
  } catch {
    return null;
  }
}
