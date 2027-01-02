import { z } from "zod";
import { socialLimits } from "../application/ports";
import type { ModelManifest } from "../infrastructure/ai";
import { hash } from "./context";
import {
  type SocialModelIdentity,
  SocialPostError,
  socialModelIdentitySchema,
} from "./contracts";

// Keep provider routing outside the original v1 manifest. Adding a property
// there would invalidate existing operation hashes, even for text-only work.
export type SocialModelPins = Readonly<{
  generationProvider: string;
  checkerProvider: string;
  embeddingProvider?: string;
  embeddingVersion?: string;
}>;

const id = z
  .string()
  .max(200)
  .regex(/^[\w.-]+(?:\/[\w.-]+)?$/);
const provider = z
  .string()
  .max(80)
  .regex(/^[\w-]+$/);
const model = z.object({
  requested: z
    .string()
    .max(200)
    .regex(/^[\w.-]+\/[\w.-]+$/),
  served: id,
  provider,
});
const text = z.object({
  // The opt-in checker namespaces its version to avoid matching a v1 receipt.
  version: z
    .string()
    .max(200)
    .regex(/^(?:mistral:)?(?:social-prompts-v2:)?[\w.-]+(?:\/[\w.-]+)?$/),
  generator: model,
  checker: model,
  promptVersion: id,
  schemaVersion: id,
  tokenizerVersion: id,
  budgetVersion: id,
  contextWindow: z.int().positive(),
  framingTokenReserve: z.int().positive(),
});
const retrieval = model.extend({
  version: id,
  dimensions: z.int().min(1).max(10_000),
});
function unavailable(): never {
  throw new SocialPostError("MODEL_POLICY_UNAVAILABLE", 503);
}

// Only use this projection when the stored request format is explicitly v2.
// It is not a second verification attempt after a failed v1 comparison.
export function socialModelIdentity(
  manifest: ModelManifest,
  mode: SocialModelIdentity["mode"],
  pins: SocialModelPins | undefined,
): SocialModelIdentity {
  const approved = text.safeParse({
    version: manifest.version,
    generator: {
      requested: manifest.generationId,
      served: manifest.generationServedId,
      provider: pins?.generationProvider,
    },
    checker: {
      requested: manifest.checkerId,
      served: manifest.checkerServedId,
      provider: pins?.checkerProvider,
    },
    promptVersion: manifest.promptVersion,
    schemaVersion: manifest.schemaVersion,
    tokenizerVersion: manifest.inputBudgetVersion,
    budgetVersion: manifest.budgetVersion,
    contextWindow: manifest.contextWindow,
    framingTokenReserve: manifest.framingTokenReserve,
  });
  if (!approved.success) unavailable();
  const textHash = hash({
    ...approved.data,
    inputTokens: socialLimits.inputTokens,
    outputTokens: socialLimits.outputTokens,
  });
  if (mode === "brand_only")
    return socialModelIdentitySchema.parse({ version: 2, mode, textHash });
  if (mode !== "rag") unavailable();
  const embedding = retrieval.safeParse({
    version: pins?.embeddingVersion,
    requested: manifest.embeddingId,
    served: manifest.embeddingServedId,
    provider: pins?.embeddingProvider,
    dimensions: manifest.dimensions,
  });
  if (!embedding.success) unavailable();
  return socialModelIdentitySchema.parse({
    version: 2,
    mode,
    textHash,
    retrievalHash: hash(embedding.data),
  });
}
