import { z } from "zod";

const id = z
  .string()
  .max(200)
  .regex(/^[\w.-]+(?:\/[\w.-]+)?$/);
const model = z.strictObject({
  id: z
    .string()
    .max(200)
    .regex(/^[\w.-]+\/[\w.-]+$/),
  servedId: id,
  provider: z
    .string()
    .max(80)
    .regex(/^[\w-]+$/),
});
const textPolicy = z.strictObject({
  version: id,
  approvedBy: id,
  promptVersion: z.enum(["social-prompts-v1", "social-prompts-v2"]),
  schemaVersion: z.literal("social-schemas-v1"),
  tokenizerVersion: z.literal("utf8-bytes-v1"),
  budgetVersion: z.literal("social-limits-v1"),
  generator: model,
  checker: model,
  platforms: z
    .array(z.enum(["x", "linkedin"]))
    .min(1)
    .max(2)
    .refine((values) => new Set(values).size === values.length)
    .optional(),
  contextWindow: z.int().positive(),
  framingTokenReserve: z.int().positive(),
});
const embeddingPolicy = model.extend({
  dimensions: z.int().min(1).max(10_000),
  version: id,
});

function json(value?: string): unknown {
  try {
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

// The SDK reads its own credentials at dispatch. Do not copy them into a
// manifest, a validation error, or the runtime returned to consumers.
function hasGatewayCredentials(env: NodeJS.ProcessEnv) {
  if (env.AI_GATEWAY_API_KEY)
    return /^[\x21-\x7e]+$/.test(env.AI_GATEWAY_API_KEY);
  const token = env.VERCEL_OIDC_TOKEN;
  if (!token || !z.jwt().safeParse(token).success) return false;
  // A local expiry check is only a prerequisite. Gateway verifies the token.
  const payload = json(
    Buffer.from(token.split(".")[1], "base64url").toString(),
  );
  const claims = z
    .object({ exp: z.int(), nbf: z.int().optional() })
    .safeParse(payload);
  const now = Date.now() / 1000;
  return (
    claims.success && claims.data.exp > now && (claims.data.nbf ?? 0) <= now
  );
}

export function socialGenerationConfiguration(
  env: NodeJS.ProcessEnv = process.env,
) {
  const production =
    env.NODE_ENV === "production" || env.VERCEL_ENV === "production";
  if (production && env.SOCIAL_GENERATION_PRODUCTION_ENABLED !== "true")
    return null;
  if ("window" in globalThis || !hasGatewayCredentials(env)) return null;
  const text = textPolicy.safeParse(json(env.SOCIAL_GENERATION_MODEL_MANIFEST));
  if (!text.success) return null;
  const embedding = embeddingPolicy.safeParse(
    json(env.SOCIAL_GENERATION_EMBEDDING),
  );
  return {
    text: text.data,
    evidence: json(env.SOCIAL_GENERATION_MODEL_EVIDENCE),
    // The Dataset owner indexes with the native provider ID, not the
    // Gateway slug. A missing or incompatible index only disables retrieval.
    embedding:
      embedding.success &&
      embedding.data.version === text.data.version &&
      embedding.data.servedId === env.DATASET_EMBEDDING_MODEL &&
      embedding.data.id === `openai/${embedding.data.servedId}` &&
      embedding.data.provider === "openai"
        ? embedding.data
        : null,
  };
}
