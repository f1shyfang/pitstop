export type SocialPostConfig = {
  enabled: boolean;
  workspaceAllowlist: string[];
  generatorModel: string;
  checkerModel: string;
  embeddingModel: string;
  dimensions: number;
  maxCalls: number;
  maxSourceChars: number;
  contextWindow: number;
  framingTokenReserve: number;
  modelVersion: string;
};
export function socialPostConfig(
  env: NodeJS.ProcessEnv = process.env,
): SocialPostConfig {
  const maxCalls = Number(env.SOCIAL_POST_DRAFT_MAX_CALLS ?? "0");
  const sourceLimit = Number(env.SOCIAL_POST_DRAFT_MAX_SOURCE_CHARS ?? "10000");
  return {
    enabled:
      env.SOCIAL_POST_DRAFT_ENABLED === "true" &&
      Number.isSafeInteger(maxCalls) &&
      maxCalls > 0,
    workspaceAllowlist: (env.SOCIAL_POST_DRAFT_WORKSPACES ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
    generatorModel: env.SOCIAL_POST_DRAFT_GENERATOR_MODEL ?? "",
    checkerModel: env.SOCIAL_POST_DRAFT_CHECKER_MODEL ?? "",
    embeddingModel: env.SOCIAL_POST_DRAFT_EMBEDDING_MODEL ?? "",
    dimensions: Number(env.SOCIAL_POST_DRAFT_EMBEDDING_DIMENSIONS ?? "0"),
    maxCalls: Number.isSafeInteger(maxCalls) && maxCalls > 0 ? maxCalls : 0,
    maxSourceChars:
      Number.isSafeInteger(sourceLimit) && sourceLimit > 0
        ? Math.min(sourceLimit, 10000)
        : 10000,
    contextWindow: Number(env.SOCIAL_POST_DRAFT_CONTEXT_WINDOW ?? "0"),
    framingTokenReserve: Number(env.SOCIAL_POST_DRAFT_FRAMING_RESERVE ?? "0"),
    modelVersion: env.SOCIAL_POST_DRAFT_MODEL_VERSION ?? "",
  };
}
