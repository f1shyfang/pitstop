import { createHash, randomUUID } from "node:crypto";
import { DatasetError } from "@repo/datasets";
import type { Database, Row } from "./db";

export const PRICING_POLICY = "relay-low-cost-2026-11-04";
export const PRICING_SOURCES = {
  luna: "https://developers.openai.com/api/docs/models/gpt-6-luna.md",
  embedding:
    "https://developers.openai.com/api/docs/models/text-embedding-3-small.md",
  limits:
    "https://developers.openai.com/api/reference/resources/embeddings/methods/create.md",
  pricing: "https://developers.openai.com/api/docs/pricing.md",
} as const;
type Documents = Record<keyof typeof PRICING_SOURCES, string>;
const fingerprints = {
  lunaDetails:
    "e76af14358bbb0b1d84c7ac83d55e1851d8b70612621b44a4b2cc86b4b04f85f",
  lunaPricing:
    "7eff92fc9b767be8b1a86c8b07335703945dc929f7d97ca82361b402e93b82d1",
  embeddingPricing:
    "25f51598b7bed6df5f08873fa8a1ec5b9871f73703a1689faea1c245adc72cdd",
  embeddingLimits:
    "f4fbadf7b45adfc4577e720f55b1c2cb432a89bfe20ffcc141b0a6c8fa57a3a5",
  modifiers: "1e870519184c1bd5fb1d684a22fb802534d293aa23d9936735f0b3c13bae361f",
};
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const invalid = () => new Error("pricing_terms_changed");
const section = (text: string, start: string, end: string) => {
  const parts = text.split(start);
  if (parts.length !== 2 || parts[1].split(end).length !== 2) throw invalid();
  return parts[1].split(end)[0];
};

export function verifyPricingDocuments(docs: Documents) {
  if (
    !docs.luna.includes("Model ID: `gpt-6-luna`\n") ||
    !docs.embedding.includes("Model ID: `text-embedding-3-small`\n")
  )
    throw invalid();
  const sections = {
    lunaDetails: section(docs.luna, "## Model details\n", "## Pricing\n"),
    lunaPricing: section(docs.luna, "## Pricing\n", "## Endpoints\n"),
    embeddingPricing: section(docs.embedding, "## Pricing\n", "## Endpoints\n"),
    embeddingLimits: section(
      docs.limits,
      "  Input text to embed,",
      "  - `String",
    ),
    modifiers: section(docs.pricing, "Short context:", "Cyber models"),
  };
  for (const key of Object.keys(sections) as Array<keyof typeof sections>) {
    const normalized = sections[key]
      .replace(/\$[0-9]+(?:\.[0-9]+)?/g, "$PRICE")
      .replace(/\s+/g, " ")
      .trim();
    if (digest(normalized) !== fingerprints[key]) throw invalid();
  }
  const price = (text: string, metric: string, maximum: number) => {
    const lines = text
      .split("\n")
      .filter((line) => line.startsWith(`| ${metric} |`));
    if (lines.length !== 1) throw invalid();
    const match = lines[0].match(/\| \$([0-9]+(?:\.[0-9]+)?) \| 1M tokens \|$/);
    if (!match || Number(match[1]) <= 0 || Number(match[1]) > maximum)
      throw invalid();
  };
  price(sections.lunaPricing, "Input", 0.1);
  price(sections.lunaPricing, "Cached input", 0.01);
  price(sections.lunaPricing, "Cache writes", 0.125);
  price(sections.lunaPricing, "Output", 0.5);
  price(sections.embeddingPricing, "Cost", 0.02);
  const standard = section(
    section(docs.pricing, "Flagship models", "Cyber models"),
    "### Standard pricing data\n",
    "### Batch pricing data\n",
  );
  const header =
    "| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |";
  if (!standard.includes(header)) throw invalid();
  const rows = standard
    .split("\n")
    .filter((line) => line.startsWith("| gpt-6-luna |"));
  if (rows.length !== 1) throw invalid();
  const cells = rows[0]
    .split("|")
    .slice(2, -1)
    .map((cell) => cell.trim());
  const maximums = [0.1, 0.5, 0.01, 0.125, 0.25, 0.2, 0.75, 0.02, 0.25, 0.5];
  if (
    cells.length !== maximums.length ||
    cells.some(
      (cell, i) =>
        !/^\$\d+(?:\.\d+)?$/.test(cell) ||
        Number(cell.slice(1)) <= 0 ||
        Number(cell.slice(1)) > maximums[i],
    )
  )
    throw invalid();
  return Object.fromEntries(
    Object.entries(docs).map(([key, text]) => [
      key,
      { url: PRICING_SOURCES[key as keyof Documents], sha256: digest(text) },
    ]),
  );
}

async function readDocument(
  url: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
) {
  const response = await fetcher(url, {
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { Accept: "text/markdown", "Cache-Control": "no-cache" },
  });
  if (
    !response.ok ||
    !/text\/(markdown|plain)/i.test(response.headers.get("content-type") ?? "")
  )
    throw new Error("pricing_fetch_failed");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("pricing_fetch_failed");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 262144) {
      await reader.cancel();
      throw new Error("pricing_fetch_failed");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const ms = (value: unknown) => (value ? new Date(String(value)).getTime() : 0);
function verified(row: Row | undefined) {
  const checked = ms(row?.checked_at),
    until = ms(row?.valid_until);
  return (
    !!row &&
    (row.status === "verified" || row.status === "unavailable") &&
    /^[a-f0-9]{64}$/.test(String(row.fingerprint)) &&
    checked <= Date.now() + 300000 &&
    until <= checked + 72 * 3600000 + 1000 &&
    until > Date.now()
  );
}
const read = async (db: Database) =>
  (
    await db.query("SELECT * FROM dataset_pricing_validation WHERE policy=$1", [
      PRICING_POLICY,
    ])
  )[0];

export async function pricingStatus(db: Database) {
  const row = await read(db);
  return {
    status: verified(row)
      ? ("verified" as const)
      : row?.status === "review_required"
        ? ("review_required" as const)
        : ("unverified" as const),
    checkedAt: row?.checked_at
      ? new Date(String(row.checked_at)).toISOString()
      : null,
    validUntil: row?.valid_until
      ? new Date(String(row.valid_until)).toISOString()
      : null,
    nextCheckAt: row?.next_attempt_at
      ? new Date(String(row.next_attempt_at)).toISOString()
      : null,
    automatic: true as const,
    lastError: row?.last_error ? String(row.last_error) : null,
  };
}

export async function refreshPricing(
  db: Database,
  fetcher: typeof fetch = fetch,
) {
  await db.query(
    "INSERT INTO dataset_pricing_validation(policy) VALUES($1) ON CONFLICT DO NOTHING",
    [PRICING_POLICY],
  );
  const token = randomUUID();
  const [lease] = await db.query(
    "UPDATE dataset_pricing_validation SET lease_token=$2,lease_until=now()+interval '90 seconds' WHERE policy=$1 AND (next_attempt_at IS NULL OR next_attempt_at<=now()) AND (lease_until IS NULL OR lease_until<=now()) RETURNING policy",
    [PRICING_POLICY, token],
  );
  if (!lease) return pricingStatus(db);
  try {
    const signal = AbortSignal.timeout(12000);
    const keys = Object.keys(PRICING_SOURCES) as Array<keyof Documents>;
    const results = await Promise.allSettled(
      keys.map((key) => readDocument(PRICING_SOURCES[key], fetcher, signal)),
    );
    if (results.some((result) => result.status === "rejected"))
      throw new Error("pricing_fetch_failed");
    const docs = Object.fromEntries(
      results.map((result, index) => [
        keys[index],
        result.status === "fulfilled" ? result.value : "",
      ]),
    ) as Documents;
    const evidence = verifyPricingDocuments(docs);
    const fingerprint = digest(JSON.stringify(evidence));
    await db.query(
      "UPDATE dataset_pricing_validation SET status='verified',checked_at=now(),valid_until=now()+interval '72 hours',next_attempt_at=now()+interval '24 hours',last_error=NULL,fingerprint=$3,evidence=$4::jsonb,lease_token=NULL,lease_until=NULL WHERE policy=$1 AND lease_token=$2",
      [PRICING_POLICY, token, fingerprint, JSON.stringify(evidence)],
    );
  } catch (error) {
    const changed =
      error instanceof Error && error.message === "pricing_terms_changed";
    await db.query(
      "UPDATE dataset_pricing_validation SET status=$3,valid_until=CASE WHEN $3='review_required' THEN NULL ELSE valid_until END,last_error=$4,next_attempt_at=now()+interval '1 hour',lease_token=NULL,lease_until=NULL WHERE policy=$1 AND lease_token=$2",
      [
        PRICING_POLICY,
        token,
        changed ? "review_required" : "unavailable",
        changed ? "pricing_terms_changed" : "pricing_fetch_failed",
      ],
    );
  }
  return pricingStatus(db);
}

export async function ensurePricing(db: Database) {
  const row = await read(db);
  const status =
    !row || ms(row.next_attempt_at) <= Date.now()
      ? await refreshPricing(db)
      : await pricingStatus(db);
  if (status.status !== "verified")
    throw new DatasetError(
      "AI_PRICING_UNVERIFIED",
      503,
      "Relay cannot verify current model pricing. Paid requests are paused until pricing is verified.",
    );
  return status;
}
