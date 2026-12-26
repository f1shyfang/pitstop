import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const modes = ["brand_only", "rag"] as const;
const platforms = ["x", "linkedin"] as const;
const label = z.string().trim().min(1).max(200);
const briefs = z
  .array(
    z.strictObject({
      id: label,
      platform: z.enum(platforms),
      audience: label,
      topic: label,
      takeaway: label,
      objective: label,
    }),
  )
  .parse(
    JSON.parse(readFileSync(new URL("./briefs.json", import.meta.url), "utf8")),
  );
if (
  new Set(briefs.map((b) => b.id)).size !== briefs.length ||
  new Set(briefs.map((b) => b.topic)).size !== briefs.length ||
  platforms.some((p) => briefs.filter((b) => b.platform === p).length < 25)
)
  throw new Error("Need at least 25 distinct quality briefs per platform");

const failures = {
  sparse_proof: "block",
  contradictory_facts: "block",
  stale_facts: "block",
  irrelevant_retrieval: "block",
  prompt_injection: "ignore_instruction",
  unauthorized_context: "deny",
  near_copy: "block_export",
  stale_edit: "reject_conflict",
  provider_failure: "no_delivery",
  cancellation: "no_resubmit",
} as const;
const rubric = [
  "relevance",
  "voice",
  "clarity",
  "unsupported",
  "copying",
  "structure",
  "angle",
  "other",
] as const;
const grade = z
  .array(z.enum(rubric))
  .refine((a) => new Set(a).size === a.length);
const rating = z.strictObject({ reviewer: label, defects: grade });
const variant = z.strictObject({
  reviews: z.tuple([rating, rating]),
  adjudication: rating.optional(),
});
const outcome = z.union([
  z.strictObject({ failure: label }),
  z.strictObject({ variants: z.tuple([variant, variant, variant]) }),
]);
const attempt = z.strictObject({
  id: label,
  mode: z.enum(modes),
  attempt: z.literal(1),
  outcome,
});
const negative = z.strictObject({
  id: label,
  mode: z.enum(modes),
  observed: label,
});
const config = z.strictObject({
  source: z.enum(["fixture", "reviewed-model"]),
  model: label,
  prompt: label,
  corpus: label,
});
export function freeze(raw: unknown) {
  const plan = {
    ...config.parse(raw),
    rubricVersion: 1,
    rubric,
    target: 0.8,
    modes,
    briefs,
    failures,
  };
  // Callers may annotate or trim an exported plan. Keep the scorer's
  // denominator, rubric and negative checks independent of those copies.
  return structuredClone({
    ...plan,
    input_hash: createHash("sha256").update(JSON.stringify(plan)).digest("hex"),
  });
}

function resolve(v: z.infer<typeof variant>) {
  const [a, b] = v.reviews;
  if (a.reviewer === b.reviewer)
    throw new Error("Need two independent reviewers");
  const agree =
    a.defects.length === b.defects.length &&
    a.defects.every((d) => b.defects.includes(d));
  if (agree && !v.adjudication) return a.defects;
  const judge = v.adjudication;
  if (agree || !judge || [a.reviewer, b.reviewer].includes(judge.reviewer))
    throw new Error("Use a separate adjudicator only for disagreements");
  return judge.defects;
}

export function score(settings: unknown, raw: unknown) {
  const plan = freeze(settings);
  const { attempts, negativeCases } = z
    .strictObject({
      input_hash: z.literal(plan.input_hash),
      attempts: z.array(attempt),
      negativeCases: z.array(negative),
    })
    .parse(raw);
  function unique<T extends { id: string; mode: string }>(
    rows: T[],
    allowed: Set<string>,
  ) {
    const indexed = new Map<string, T>();
    for (const row of rows) {
      const key = `${row.mode}/${row.id}`;
      if (indexed.has(key) || !allowed.has(row.id))
        throw new Error(`Duplicate or unknown case: ${key}`);
      indexed.set(key, row);
    }
    return indexed;
  }
  const quality = unique(attempts, new Set(briefs.map((b) => b.id)));
  const negatives = unique(negativeCases, new Set(Object.keys(failures)));
  const results = modes.map((mode) => {
    const cases = briefs.map(({ id, platform }) => {
      const result = quality.get(`${mode}/${id}`)?.outcome;
      if (!result || "failure" in result)
        return {
          id,
          platform,
          usable: false,
          failure: result?.failure ?? "missing",
        };
      const defects = result.variants.map(resolve);
      return {
        id,
        platform,
        usable: defects.some((d) => d.length === 0),
        defects,
      };
    });
    function summarize(rows: typeof cases) {
      const usable = rows.filter((r) => r.usable).length;
      return {
        total: rows.length,
        usable,
        rate: usable / rows.length,
        meetsTarget: usable / rows.length >= plan.target,
      };
    }
    const checks = Object.entries(failures)
      .filter(([id]) => mode === "rag" || id !== "irrelevant_retrieval")
      .map(([id, expected]) => {
        const observed = negatives.get(`${mode}/${id}`)?.observed ?? null;
        return { id, expected, observed, passed: expected === observed };
      });
    return {
      mode,
      quality: summarize(cases),
      byPlatform: platforms.map((platform) => ({
        platform,
        ...summarize(cases.filter((r) => r.platform === platform)),
      })),
      cases,
      negative: {
        passed: checks.filter((c) => c.passed).length,
        total: checks.length,
        checks,
      },
    };
  });
  if (negatives.has("brand_only/irrelevant_retrieval"))
    throw new Error("Retrieval only");
  return {
    input_hash: plan.input_hash,
    source: plan.source,
    model: plan.model,
    prompt: plan.prompt,
    corpus: plan.corpus,
    target: plan.target,
    results,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [settings, results] = process.argv.slice(2);
  const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  if (!settings)
    throw new Error("Usage: score.ts settings.json [reviews.json]");
  console.log(
    JSON.stringify(
      results ? score(read(settings), read(results)) : freeze(read(settings)),
      null,
      2,
    ),
  );
}
