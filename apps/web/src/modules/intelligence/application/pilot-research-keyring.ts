import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { IntelligenceError } from "../domain/errors";
import type { ResearchDigestKey } from "./pilot-research-plan";

// Operational configuration bounds; overflow is unavailable, never partial retention.
const MAX_CONFIG_BYTES = 16_384;
const MAX_KEYS = 32;
const secretSchema = z
  .string()
  .min(43)
  .max(342)
  .regex(/^[A-Za-z0-9_-]+$/u)
  .refine((value) => {
    const bytes = Buffer.from(value, "base64url");
    return (
      bytes.length >= 32 &&
      bytes.length <= 256 &&
      bytes.toString("base64url") === value
    );
  });
const configSchema = z.strictObject({
  active: secretSchema,
  retained: z.array(secretSchema).max(MAX_KEYS - 1),
});
export type ResearchKeyring = Readonly<{
  active: ResearchDigestKey;
  keys: readonly ResearchDigestKey[];
}>;

/** Parse INTELLIGENCE_RESEARCH_HMAC_KEYRING without reading or mutating the environment. */
export function parseResearchKeyring(
  encoded: string | undefined,
): ResearchKeyring {
  try {
    if (
      typeof encoded !== "string" ||
      Buffer.byteLength(encoded, "utf8") > MAX_CONFIG_BYTES
    )
      throw new Error();
    const parsed = configSchema.safeParse(JSON.parse(encoded));
    if (!parsed.success) throw new Error();
    const secrets = [parsed.data.active, ...parsed.data.retained];
    if (new Set(secrets).size !== secrets.length) throw new Error();
    const keys = secrets.map((secret) =>
      Object.freeze({
        id: createHash("sha256")
          .update("slowlane:pilot-research:key-id:v1", "utf8")
          .update(Buffer.from([0]))
          .update(secret, "utf8")
          .digest("hex"),
        // Existing HMACs use the canonical encoded string as UTF-8, not decoded bytes.
        secret,
      }),
    );
    if (new Set(keys.map((key) => key.id)).size !== keys.length)
      throw new Error();
    return Object.freeze({ active: keys[0], keys: Object.freeze(keys) });
  } catch {
    throw new IntelligenceError("unavailable", "research_keyring_unavailable");
  }
}
