import { createHash } from "node:crypto";
import { z } from "zod";
import { LANGUAGES } from "@/modules/identity/domain/prefs";

export const GUIDO_INPUT_TOKEN_LIMIT = 8192;
export const GUIDO_OUTPUT_TOKEN_LIMIT = 2048;
export const GUIDO_COMPLETION_LIMIT = 1;
export const GUIDO_PROMPT_BYTE_LIMIT = 262144;
const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const boundedId = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9._:/-]+$/u);
export const pilotRelayTokenizerSchema = z.strictObject({
  implementation: z.literal("tiktoken"),
  version: z.literal("0.12.0"),
  encoding: z.enum(["o200k_base", "cl100k_base"]),
});
export const pilotRelayCapabilitySchema = z.strictObject({
  protocol: z.literal("planning_relay_prepared_v1"),
  capabilityVersion: sha256,
  model: boundedId,
  modelVersion: boundedId,
  tokenizer: pilotRelayTokenizerSchema,
  promptFormat: z.literal("slowlane-guido-full-prompt-v1"),
  maximumInputTokens: z.literal(GUIDO_INPUT_TOKEN_LIMIT),
  maximumOutputTokens: z.literal(GUIDO_OUTPUT_TOKEN_LIMIT),
  maximumCompletions: z.literal(GUIDO_COMPLETION_LIMIT),
  preparationExecutesCompletion: z.literal(false),
  singleUsePreparation: z.literal(true),
});
export const pilotRelayOriginalSchema = z.strictObject({
  workspaceId: z.uuid(),
  requestId: z.uuid(),
  attemptId: z.uuid(),
  attemptOrdinal: z.number().int().min(1).max(3),
  requestInputHash: sha256,
});
export type PilotRelayOriginal = z.infer<typeof pilotRelayOriginalSchema>;
const turn = z.strictObject({
  role: z.enum(["user", "assistant"]),
  text: z.string().max(16000),
});
const context = z.strictObject({
  kind: z.enum(["brand", "library"]),
  sourceId: z.string().min(1).max(200),
  sourceVersion: z.string().min(1).max(200),
  text: z.string().max(32000),
});
export const pilotRelayWritingLanguageSchema = z.discriminatedUnion("source", [
  z.strictObject({
    source: z.literal("default"),
    language: z.literal("English"),
    version: z.literal(1),
  }),
  z.strictObject({
    source: z.literal("workspace"),
    language: z.enum(LANGUAGES),
    version: z.number().int().positive(),
  }),
]);
const materialSchema = z.strictObject({
  system: z.string().min(1).max(16000),
  writingLanguage: pilotRelayWritingLanguageSchema,
  history: z.array(turn).max(20),
  context: z.array(context).max(20),
  user: z.string().min(1).max(16000),
});
export type PilotRelayPromptMaterial = z.infer<typeof materialSchema>;
/** This owns a strict primitive copy before any await. Identity and source
 * authorization belong to the genuine request producer, not this serializer.
 * ONE rendering includes system, complete selected history/context and user.
 * No per-part token accounting or character-based token estimate is used. */
export function renderPilotRelayPrompt(material: PilotRelayPromptMaterial) {
  const owned = materialSchema.parse(material);
  const system = `${owned.system}\nWrite your response in ${owned.writingLanguage.language}.`;
  if (system.length > 16000)
    throw new Error("planning_prompt_system_bound_exceeded");
  const text = JSON.stringify({
    protocol: "slowlane-guido-full-prompt-v1",
    system,
    writingLanguage: owned.writingLanguage,
    history: owned.history,
    context: owned.context,
    user: owned.user,
  });
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > GUIDO_PROMPT_BYTE_LIMIT)
    throw new Error("planning_prompt_transport_bound_exceeded");
  return Object.freeze({
    text,
    sha256: createHash("sha256").update(text, "utf8").digest("hex"),
    bytes,
  });
}
export const pilotRelayPreparationSchema = z.strictObject({
  protocol: z.literal("planning_relay_preparation_v1"),
  preparationId: z.uuid(),
  original: pilotRelayOriginalSchema,
  capabilityVersion: sha256,
  model: boundedId,
  modelVersion: boundedId,
  tokenizer: pilotRelayTokenizerSchema,
  promptFormat: z.literal("slowlane-guido-full-prompt-v1"),
  promptSha256: sha256,
  /** Count covers the FULL model rendering, including model-specific framing.
   * A gateway unable to count that exact rendering is unsupported/unavailable. */
  inputTokens: z.number().int().min(1).max(GUIDO_INPUT_TOKEN_LIMIT),
  maximumOutputTokens: z.literal(GUIDO_OUTPUT_TOKEN_LIMIT),
  maximumCompletions: z.literal(GUIDO_COMPLETION_LIMIT),
  createdAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
  preparationHash: sha256,
});
