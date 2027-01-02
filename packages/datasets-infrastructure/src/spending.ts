import { randomUUID } from "node:crypto";
import { DatasetError } from "@repo/datasets";
import type { Database } from "./db";
import { ensurePricing, type PricingProvider, pricingStatus } from "./pricing";

const pricedEmbeddingModels = {
  openai: "text-embedding-3-small",
  mistral: "mistral-embed",
} as const;

export function assertPricedEmbedding(
  provider: PricingProvider,
  model: string,
  openAiEmbeddingKey?: string,
) {
  const retainedIndex =
    provider === "mistral" &&
    openAiEmbeddingKey &&
    model === pricedEmbeddingModels.openai;
  if (!retainedIndex && model !== pricedEmbeddingModels[provider])
    throw new DatasetError(
      "UNSUPPORTED_EMBEDDING_MODEL",
      400,
      "Configure an embedding model with verified pricing before importing posts.",
    );
}

export const DEFAULT_USD_LIMIT = 5_000_000;
// USD millionths; reviewed 2026-11-04 against the official model/pricing pages.
// Luna: long-context x2 input, x1.5 output, longest cache-write x2.5,
// regional x1.1. Charge these upper rates even when the invoice is cheaper.
export const LUNA_INPUT = 0.55;
export const LUNA_OUTPUT = 0.825;
const EMBEDDING_INPUT = 0.022;
const LUNA_CONTEXT = 1_050_000;
export const ROUTING_RESERVE = Math.ceil(
  LUNA_CONTEXT * LUNA_INPUT + 1800 * LUNA_OUTPUT,
);
// Standard Mistral rates with a 10% reserve margin, in microdollars per token.
// Match the pinned model cards verified independently from OpenAI in pricing.ts.
const MISTRAL_INPUT = 0.165;
const MISTRAL_OUTPUT = 0.66;
const MISTRAL_EMBEDDING = 0.11;
const mistralReserve = (output: number) =>
  Math.ceil(262144 * MISTRAL_INPUT + output * MISTRAL_OUTPUT);
export const routingReserve = (provider: PricingProvider = "openai") =>
  provider === "mistral" ? mistralReserve(1800) : ROUTING_RESERVE;
const unavailable = () =>
  new DatasetError(
    "AI_SPEND_REQUIRED",
    503,
    "Guido's dollar budget or model pricing needs administrator review.",
  );
const exhausted = () =>
  new DatasetError(
    "AI_SPEND_EXHAUSTED",
    429,
    "Guido stopped before sending a paid request: not enough dollar budget remains to safely cover it.",
  );

export async function spendingUsage(
  db: Database,
  workspace: string,
  ceiling = DEFAULT_USD_LIMIT,
  provider: PricingProvider = "openai",
) {
  const [row] = await db.query(
    "SELECT limit_microusd,committed_microusd FROM dataset_spending WHERE workspace_id=$1",
    [workspace],
  );
  const limitMicrousd = Math.min(
    Number(row?.limit_microusd ?? ceiling),
    ceiling,
  );
  const committedMicrousd = Number(row?.committed_microusd ?? 0);
  return {
    limitMicrousd,
    committedMicrousd,
    remainingMicrousd: Math.max(0, limitMicrousd - committedMicrousd),
    minimumRequestMicrousd: routingReserve(provider),
    pricing: await pricingStatus(db, provider),
  };
}

export async function reserveSpending(
  db: Database,
  workspace: string,
  amount: number,
  ceiling = DEFAULT_USD_LIMIT,
) {
  if (
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(ceiling) ||
    ceiling < 0
  )
    throw unavailable();
  return db.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO dataset_spending(workspace_id,limit_microusd) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [workspace, ceiling],
    );
    const [budget] = await tx.query(
      "UPDATE dataset_spending SET committed_microusd=committed_microusd+$2 WHERE workspace_id=$1 AND committed_microusd+$2<=LEAST(limit_microusd,$3) RETURNING workspace_id",
      [workspace, amount, ceiling],
    );
    if (!budget) throw exhausted();
    const id = randomUUID();
    await tx.query(
      "INSERT INTO dataset_spending_requests(id,workspace_id,reserved_microusd) VALUES($1,$2,$3)",
      [id, workspace, amount],
    );
    return id;
  });
}

export async function settleSpending(
  db: Database,
  workspace: string,
  id: string,
  charged: number,
) {
  if (!Number.isSafeInteger(charged) || charged < 0) throw unavailable();
  await db.transaction(async (tx) => {
    const [reservation] = await tx.query(
      "UPDATE dataset_spending_requests SET charged_microusd=$3 WHERE id=$1 AND workspace_id=$2 AND charged_microusd IS NULL AND reserved_microusd >= $3 RETURNING reserved_microusd",
      [id, workspace, charged],
    );
    if (!reservation) return;
    await tx.query(
      "UPDATE dataset_spending SET committed_microusd=committed_microusd-($2::bigint-$3::bigint) WHERE workspace_id=$1",
      [workspace, Number(reservation.reserved_microusd), charged],
    );
  });
}

export function spendingFetch(
  db: Database,
  workspace: string,
  ceiling = DEFAULT_USD_LIMIT,
  dispatch: typeof fetch = fetch,
): typeof fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string") throw unavailable();
    const url = new URL(
      typeof input === "string" || input instanceof URL ? input : input.url,
    );
    const mistral = url.origin === "https://api.mistral.ai";
    if (!mistral && url.origin !== "https://api.openai.com")
      throw unavailable();
    const body = JSON.parse(init.body);
    let inputRate: number, outputRate: number, reserve: number;
    if (mistral) {
      if (
        init.method !== "POST" ||
        url.search ||
        body.stream ||
        body.tools?.length ||
        body.service_tier ||
        body.n != null ||
        body.prompt_cache_key
      )
        throw unavailable();
      if (
        url.pathname === "/v1/chat/completions" &&
        body.model === "mistral-small-2603"
      ) {
        if (
          !Number.isSafeInteger(body.max_tokens) ||
          body.max_tokens < 1 ||
          body.max_tokens > 14000
        )
          throw unavailable();
        inputRate = MISTRAL_INPUT;
        outputRate = MISTRAL_OUTPUT;
        reserve = mistralReserve(body.max_tokens);
      } else if (
        url.pathname === "/v1/embeddings" &&
        body.model === pricedEmbeddingModels.mistral
      ) {
        if (
          !Array.isArray(body.input) ||
          !body.input.length ||
          body.input.length > 32 ||
          !body.input.every((text: unknown) => typeof text === "string")
        )
          throw unavailable();
        inputRate = MISTRAL_EMBEDDING;
        outputRate = 0;
        reserve = Math.ceil(body.input.length * 8192 * inputRate);
      } else throw unavailable();
    } else if (
      url.pathname === "/v1/responses" &&
      body.model === "gpt-6-luna"
    ) {
      if (
        body.stream ||
        body.background ||
        body.tools?.length ||
        !Number.isSafeInteger(body.max_output_tokens) ||
        body.max_output_tokens < 1 ||
        body.max_output_tokens > 14000
      )
        throw unavailable();
      body.service_tier = "default";
      inputRate = LUNA_INPUT;
      outputRate = LUNA_OUTPUT;
      reserve = Math.ceil(
        LUNA_CONTEXT * inputRate + body.max_output_tokens * outputRate,
      );
    } else if (
      url.pathname === "/v1/embeddings" &&
      body.model === pricedEmbeddingModels.openai
    ) {
      // Reserve the endpoint's maximum aggregate input, not a token estimate.
      inputRate = EMBEDDING_INPUT;
      outputRate = 0;
      reserve = Math.ceil(300_000 * inputRate);
    } else throw unavailable();
    init.signal?.throwIfAborted();
    await ensurePricing(db, mistral ? "mistral" : "openai");
    init.signal?.throwIfAborted();
    const id = await reserveSpending(db, workspace, reserve, ceiling);
    init.signal?.throwIfAborted();
    // A failed, timed-out or ambiguous dispatch retains its complete reservation.
    const response = await dispatch(input, {
      ...init,
      redirect: "error",
      body: JSON.stringify(body),
    });
    if (!response.ok) return response;
    try {
      const json = await response.clone().json();
      const usage = json.usage;
      const incoming = mistral
        ? usage?.prompt_tokens
        : (usage?.input_tokens ?? usage?.total_tokens);
      const outgoing = outputRate
        ? mistral
          ? usage?.completion_tokens
          : usage?.output_tokens
        : 0;
      if (
        Number.isSafeInteger(incoming) &&
        incoming >= 0 &&
        Number.isSafeInteger(outgoing) &&
        outgoing >= 0
      ) {
        const charged = Math.ceil(incoming * inputRate + outgoing * outputRate);
        if (charged <= reserve)
          await settleSpending(db, workspace, id, charged);
      }
    } catch {
      // Keep the full hold if usage or settlement cannot be confirmed.
    }
    return response;
  };
}
