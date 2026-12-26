import "server-only";
import { socialGenerationConfiguration } from "@repo/env/social-generation";
import { createGateway, wrapEmbeddingModel, wrapLanguageModel } from "ai";
import { z } from "zod";
import {
  generationSchema,
  type Platform,
  preparationSchema,
  SocialPostError,
  validationSchema,
} from "../domain/contracts";
import type { SocialModelPins } from "../domain/model-identity";
import { createSocialTextModel, type ModelManifest } from "./ai";

type Policy = NonNullable<ReturnType<typeof socialGenerationConfiguration>>;
type Pin = Policy["text"]["generator"];
const responseId = z
  .string()
  .max(200)
  .regex(/^[\w.:/-]+$/);

// Local, operator-reviewed Gateway evidence from synthetic staging requests.
// Check actual output against each current schema before enabling the adapter.
// No capability request may perform a live test or consult the model catalog.
function stage(pin: Pin, schema: z.ZodType) {
  return z.strictObject({
    modelId: z.literal(pin.id),
    servedModelId: z.literal(pin.servedId),
    provider: z.literal(pin.provider).optional(),
    responseId,
    output: schema,
  });
}
function verified({ text, evidence }: Policy) {
  const result = z
    .strictObject({
      version: z.literal(text.version),
      ...(text.promptVersion === "social-prompts-v2"
        ? { promptVersion: z.literal(text.promptVersion) }
        : {}),
      generate: stage(
        text.generator,
        generationSchema.refine(
          ({ variants }) =>
            new Set(variants.map(({ slot }) => slot)).size === 3,
        ),
      ),
      prepare: stage(text.checker, preparationSchema),
      validate: stage(text.checker, validationSchema),
      embedding: z.unknown().optional(),
    })
    .safeParse(evidence);
  return result.success ? result.data : null;
}

// AI SDK fills absent response IDs and model names with local defaults. Check
// Gateway's original payload before those defaults can become receipt data.
function receipt(body: unknown, pin: Pin) {
  // The request pins a single route. Reject contrary routing evidence at
  // any level of the raw Gateway response, before SDK defaults are applied.
  const provider = z.literal(pin.provider).optional();
  const result = z
    .object({
      provider,
      warnings: z.array(z.never()).optional(),
      response: z.object({
        modelId: z.literal(pin.servedId),
        id: responseId,
        provider,
      }),
      providerMetadata: z
        .object({
          gateway: z
            .object({
              provider,
              routing: z.object({ finalProvider: provider }).optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .safeParse(body);
  if (!result.success) throw new SocialPostError("UNVERIFIED_MODEL_RESPONSE");
  const { id, modelId } = result.data.response;
  return { id, modelId };
}

function textModel(gateway: ReturnType<typeof createGateway>, pin: Pin) {
  return wrapLanguageModel({
    model: gateway.languageModel(pin.id),
    middleware: {
      transformParams: async ({ params }) => ({
        ...params,
        providerOptions: {
          gateway: { only: [pin.provider], has: ["structured-output"] },
        },
      }),
      async wrapGenerate({ params, doGenerate }) {
        if (
          params.responseFormat?.type !== "json" ||
          !params.responseFormat.schema
        )
          throw new SocialPostError("MODEL_POLICY_UNAVAILABLE", 503);
        const result = await doGenerate();
        if (result.warnings.length)
          throw new SocialPostError("UNVERIFIED_MODEL_RESPONSE");
        const identity = receipt(result.response?.body, pin);
        return { ...result, response: { ...result.response, ...identity } };
      },
    },
  });
}

function embeddingModel(gateway: ReturnType<typeof createGateway>, pin: Pin) {
  return wrapEmbeddingModel({
    model: gateway.embeddingModel(pin.id),
    middleware: {
      transformParams: async ({ params }) => ({
        ...params,
        providerOptions: { gateway: { only: [pin.provider] } },
      }),
      async wrapEmbed({ doEmbed }) {
        const result = await doEmbed();
        if (result.warnings?.length)
          throw new SocialPostError("UNVERIFIED_MODEL_RESPONSE");
        const identity = receipt(result.response?.body, pin);
        return { ...result, providerMetadata: { social: identity } };
      },
    },
  });
}

// Construct the same server configuration for the worker and capability route.
// Approval here conveys no workspace, billing, or dispatch permissions.
export function loadSocialModelConfig(
  platform?: Platform,
):
  | (Parameters<typeof createSocialTextModel>[0] & { pins?: SocialModelPins })
  | null {
  const policy = socialGenerationConfiguration();
  if (!policy) return null;
  const proof = verified(policy);
  if (!proof) return null;
  const { text, embedding: pin } = policy;
  // An approved text deployment remains usable when embedding evidence is
  // absent or does not match the Dataset index.
  const embedding =
    pin &&
    stage(
      pin,
      z.strictObject({
        dimensions: z.literal(pin.dimensions),
      }),
    ).safeParse(proof.embedding).success
      ? pin
      : null;
  // Health, queued work and historical receipts persist only the manifest
  // version. A changed prompt must never inherit the old identity even if
  // an operator accidentally reuses the version label. ':' is excluded
  // from configured labels, so a legacy version cannot collide.
  const version =
    text.promptVersion === "social-prompts-v2"
      ? `${text.promptVersion}:${text.version}`
      : text.version;
  if (version.length > 200) return null;
  const gateway = createGateway();
  const manifest: ModelManifest = Object.freeze({
    version,
    promptVersion: text.promptVersion,
    schemaVersion: text.schemaVersion,
    inputBudgetVersion: text.tokenizerVersion,
    budgetVersion: text.budgetVersion,
    generationId: text.generator.id,
    generationServedId: text.generator.servedId,
    checkerId: text.checker.id,
    checkerServedId: text.checker.servedId,
    contextWindow: text.contextWindow,
    framingTokenReserve: text.framingTokenReserve,
    embeddingId: embedding?.id ?? "",
    embeddingServedId: embedding?.servedId ?? "",
    dimensions: embedding?.dimensions ?? 0,
  });
  const textPins = Object.freeze({
    generationProvider: text.generator.provider,
    checkerProvider: text.checker.provider,
  });
  const pins = embedding
    ? Object.freeze({
        ...textPins,
        embeddingProvider: embedding.provider,
        embeddingVersion: embedding.version,
      })
    : textPins;
  const config = {
    enabled: true,
    platform,
    platforms: text.platforms && Object.freeze(text.platforms),
    manifest,
    pins,
    generator: textModel(gateway, text.generator),
    checker: textModel(gateway, text.checker),
    embedding: embedding ? embeddingModel(gateway, embedding) : undefined,
  };
  const model = createSocialTextModel(config);
  if (!model.available(platform, "brand_only")) return null;
  if (embedding && !model.available(platform, "rag")) {
    return Object.freeze({
      ...config,
      embedding: undefined,
      pins: textPins,
      manifest: Object.freeze({
        ...manifest,
        embeddingId: "",
        embeddingServedId: "",
        dimensions: 0,
      }),
    });
  }
  return Object.freeze(config);
}
