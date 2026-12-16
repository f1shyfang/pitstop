/** Live retrieval check with pre-reserved calls, using the production AI adapter. */
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createOpenAI } from "@ai-sdk/openai";
import { type AnswerSource, answerDraftSchema } from "@repo/datasets";
import {
  createIntelligence,
  generationEligibleSql,
  LUNA_INPUT,
  LUNA_OUTPUT,
} from "@repo/datasets-infrastructure";
import { embed } from "ai";

const { values } = parseArgs({
  options: { step: { type: "string" }, reserved: { type: "string" } },
});
if (values.step !== "query" && values.step !== "answer")
  throw new Error("Choose query or answer");
const root = ".dataset-storage/lyra-supabase-ops";
const plan = JSON.parse(await readFile(`${root}/live-plan.json`, "utf8"));
const requestId =
  values.step === "query" ? plan.queryRequest : plan.answerRequest;
if (values.reserved !== requestId || !process.env.OPENAI_API_KEY)
  throw new Error("An existing key and matching call reservation are required");
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
const settle = (charged: number) =>
  `DO $settle$ DECLARE amount bigint; BEGIN SELECT reserved_microusd INTO amount FROM dataset_spending_requests WHERE id=${q(requestId)} AND workspace_id=${q(plan.workspace)} AND charged_microusd IS NULL AND reserved_microusd>=${charged} FOR UPDATE; IF FOUND THEN UPDATE dataset_spending_requests SET charged_microusd=${charged} WHERE id=${q(requestId)}; UPDATE dataset_spending SET committed_microusd=committed_microusd-(amount-${charged}) WHERE workspace_id=${q(plan.workspace)}; ELSIF NOT EXISTS(SELECT 1 FROM dataset_spending_requests WHERE id=${q(requestId)} AND charged_microusd=${charged}) THEN RAISE EXCEPTION 'Reservation missing'; END IF; END $settle$;`;
const provider = createOpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  fetch: async (input, init) => {
    const url = new URL(
      typeof input === "string" || input instanceof URL ? input : input.url,
    );
    if (
      url.origin !== "https://api.openai.com" ||
      typeof init?.body !== "string"
    )
      throw new Error("Unexpected provider dispatch");
    const body = JSON.parse(init.body);
    if (url.pathname === "/v1/responses") body.service_tier = "default";
    return fetch(input, { ...init, body: JSON.stringify(body) });
  },
});
try {
  if (values.step === "query") {
    let result: { embedding: number[]; tokens: number };
    try {
      result = JSON.parse(
        await readFile(`${root}/live-query-vector.json`, "utf8"),
      );
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error;
      const response = await embed({
        model: provider.embeddingModel("text-embedding-3-small"),
        value: plan.question,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(60000),
      });
      result = { embedding: response.embedding, tokens: response.usage.tokens };
      await writeFile(
        `${root}/live-query-vector.json`,
        JSON.stringify(result),
        { mode: 0o600 },
      );
    }
    if (
      result.embedding.length !== 1536 ||
      result.embedding.some((n) => !Number.isFinite(n)) ||
      !Number.isSafeInteger(result.tokens)
    )
      throw new Error("Query vector failed validation");
    const query = `BEGIN; ${plan.guard} ${settle(Math.ceil(result.tokens * 0.022))} WITH eligible AS(${generationEligibleSql}),ranked AS(SELECT e.*,b.vector<=>${q(JSON.stringify(result.embedding))}::extensions.vector AS distance FROM eligible e JOIN dataset_embeddings b ON b.workspace_id=e.workspace_id AND b.revision_id=e.revision_id AND b.model='text-embedding-3-small' WHERE e.workspace_id=${q(plan.workspace)} AND e.observed->>'platform'='linkedin' ORDER BY distance,e.id LIMIT 5) SELECT jsonb_agg(jsonb_build_object('postId',id,'revisionId',revision_id,'platform','linkedin','author',observed->>'author','body',left(observed->>'body',4000),'truncated',length(observed->>'body')>4000,'distance',distance) ORDER BY distance,id) AS sources FROM ranked; COMMIT;`;
    await writeFile(`${root}/live-query-sql.json`, JSON.stringify({ query }));
    console.log(JSON.stringify({ step: "query", tokens: result.tokens }));
  } else {
    const sources = JSON.parse(
      await readFile(`${root}/live-sources.json`, "utf8"),
    ) as AnswerSource[];
    if (
      !sources.length ||
      sources.length > 5 ||
      sources.some((s) => s.platform !== "linkedin" || s.body.length > 4000)
    )
      throw new Error("Invalid cited source snapshot");
    const ai = createIntelligence({
      vision: provider("gpt-6-luna"),
      classification: provider("gpt-6-luna"),
      embedding: provider.embeddingModel("text-embedding-3-small"),
      answer: provider("gpt-6-luna"),
      visionId: "gpt-6-luna",
      classificationId: "gpt-6-luna",
      embeddingId: "text-embedding-3-small",
      answerId: "gpt-6-luna",
      enabled: true,
    });
    const answer = await ai.answer?.(
      plan.question,
      sources,
      AbortSignal.timeout(60000),
      { purpose: "answer" },
    );
    if (!answer) throw new Error("Answer model unavailable");
    const parsed = answerDraftSchema.parse(answer.value);
    if (
      parsed.status !== "answered" ||
      !parsed.statements.length ||
      parsed.statements.some((s) =>
        s.sourceIds.some(
          (id) => !sources.some((source) => source.sourceId === id),
        ),
      )
    )
      throw new Error("Live answer failed citation validation");
    const usage = answer.usage;
    if (
      !usage ||
      !Number.isSafeInteger(usage.inputTokens) ||
      !Number.isSafeInteger(usage.outputTokens)
    )
      throw new Error("Answer usage missing");
    const charged = Math.ceil(
      usage.inputTokens * LUNA_INPUT + usage.outputTokens * LUNA_OUTPUT,
    );
    await writeFile(
      `${root}/live-answer.json`,
      `${JSON.stringify({ question: plan.question, ...answer, sources }, null, 2)}\n`,
      { mode: 0o600 },
    );
    await writeFile(
      `${root}/live-answer-settle.json`,
      JSON.stringify({
        query: `BEGIN; ${plan.guard} ${settle(charged)} COMMIT;`,
      }),
    );
    console.log(
      JSON.stringify({
        step: "answer",
        status: parsed.status,
        statements: parsed.statements.length,
        sources: sources.length,
        usage,
        chargedMicrousd: charged,
      }),
    );
  }
} catch (error) {
  console.error(
    JSON.stringify({
      error: "Live check stopped",
      step: values.step,
      message:
        error instanceof Error
          ? error.message.split("\n")[0].slice(0, 200)
          : "Unknown error",
    }),
  );
  process.exitCode = 1;
}
