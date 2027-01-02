import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Database, Row } from "./db";
import docs from "./fixtures/pricing-reviewed.json";
import {
  ensurePricing,
  MISTRAL_SOURCES,
  PRICING_POLICY,
  PRICING_SOURCES,
  pricingStatus,
  refreshPricing,
  verifyPricingDocuments,
} from "./pricing";
import { spendingFetch } from "./spending";

describe("automatic pricing verification without dollar or model escalation", () => {
  let pg: PGlite, db: Database;
  const workspace = "11111111-1111-4111-8111-111111111111";
  const publicDocs = (values = docs) =>
    vi.fn<typeof fetch>(async (input) => {
      const key = Object.entries(PRICING_SOURCES).find(
        ([, url]) => url === String(input),
      )?.[0] as keyof typeof docs;
      return new Response(values[key], {
        headers: { "content-type": "text/markdown" },
      });
    });
  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec("CREATE TABLE dataset_workspaces(id uuid PRIMARY KEY)");
    for (const name of ["0017_relay_spending", "0018_relay_pricing_validation"])
      await pg.exec(
        await readFile(
          new URL(`../../../apps/web/drizzle/${name}.sql`, import.meta.url),
          "utf8",
        ),
      );
    type Conn = {
      query: (q: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
    };
    const adapt = (c: Conn): Database => ({
      query: async <T extends Row>(q: string, p: unknown[] = []) =>
        (await c.query(q, p)).rows as T[],
      transaction: (fn) => pg.transaction((tx) => fn(adapt(tx))),
    });
    db = adapt(pg);
    await db.query("INSERT INTO dataset_workspaces VALUES($1)", [workspace]);
    await db.query(
      "INSERT INTO dataset_spending(workspace_id,limit_microusd,committed_microusd) VALUES($1,5000000,576)",
      [workspace],
    );
  }, 30_000);
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await db.query("DELETE FROM dataset_pricing_validation");
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await pg?.close();
  });
  const due = () =>
    db.query(
      "UPDATE dataset_pricing_validation SET next_attempt_at=now()-interval '1 second'",
    );
  it("verifies current official terms and renews for 72 hours without touching money", async () => {
    const fetcher = publicDocs();
    const before = await db.query("SELECT * FROM dataset_spending");
    const status = await refreshPricing(db, fetcher);
    expect(status.status).toBe("verified");
    expect(
      new Date(status.validUntil as string).getTime() -
        new Date(status.checkedAt as string).getTime(),
    ).toBe(72 * 3600000);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(await db.query("SELECT * FROM dataset_spending")).toEqual(before);
    await refreshPricing(db, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it("checks Mistral cards separately and rejects higher prices", async () => {
    const fetcher =
      (rate: string) => async (url: Parameters<typeof fetch>[0]) => {
        const chat = String(url) === MISTRAL_SOURCES.small;
        const card = [
          "- **Status:** GA",
          chat
            ? "- **API model IDs:** `mistral-small-2603`"
            : "- **API model IDs:** `mistral-embed`",
          chat
            ? "- **Context window:** 256K tokens"
            : "- **Context window:** 8K tokens",
          "## Pricing",
          "",
          "| Type | USD | EUR | Unit |",
          "| --- | --- | --- | --- |",
          chat
            ? `| Input | $${rate} | 0.1275€ | /M Tokens |`
            : "| Input | $0.1 | 0.085€ | /M Tokens |",
          ...(chat ? ["| Output | $0.6 | 0.51€ | /M Tokens |"] : []),
          "",
          "## Features",
          "",
        ].join("\n");
        return new Response(card, {
          headers: { "content-type": "text/markdown" },
        });
      };
    expect((await refreshPricing(db, fetcher("0.15"), "mistral")).status).toBe(
      "verified",
    );
    expect((await pricingStatus(db)).status).toBe("unverified");
    await due();
    expect((await refreshPricing(db, fetcher("0.16"), "mistral")).status).toBe(
      "review_required",
    );
    await expect(ensurePricing(db, "mistral")).rejects.toMatchObject({
      code: "AI_PRICING_UNVERIFIED",
    });
  });
  it("only fetches once for concurrent refreshes", async () => {
    const fetcher = publicDocs();
    await Promise.all([
      refreshPricing(db, fetcher),
      refreshPricing(db, fetcher),
    ]);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect((await pricingStatus(db)).status).toBe("verified");
  });
  it("never treats an explicitly unverified receipt as approved", async () => {
    await refreshPricing(db, publicDocs());
    await db.query("UPDATE dataset_pricing_validation SET status='unverified'");
    await expect(ensurePricing(db)).rejects.toMatchObject({
      code: "AI_PRICING_UNVERIFIED",
    });
  });
  it("automatically refreshes a stale receipt before a paid request", async () => {
    await refreshPricing(db, publicDocs());
    await db.query(
      "UPDATE dataset_pricing_validation SET checked_at=now()-interval '4 days',valid_until=now()-interval '1 day',next_attempt_at=now()-interval '1 second'",
    );
    const fetcher = publicDocs();
    vi.stubGlobal("fetch", fetcher);
    expect((await ensurePricing(db)).status).toBe("verified");
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it("permits unchanged or cheaper prices but refuses increases and changed terms", async () => {
    expect(
      verifyPricingDocuments({
        ...docs,
        luna: docs.luna.replace("| Input | $0.1 |", "| Input | $0.09 |"),
      }),
    ).toHaveProperty("luna");
    await refreshPricing(db, publicDocs());
    await due();
    const changed = {
      ...docs,
      luna: docs.luna.replace("| Input | $0.1 |", "| Input | $0.11 |"),
    };
    expect((await refreshPricing(db, publicDocs(changed))).status).toBe(
      "review_required",
    );
    await expect(ensurePricing(db)).rejects.toMatchObject({
      code: "AI_PRICING_UNVERIFIED",
    });
    expect(() =>
      verifyPricingDocuments({
        ...docs,
        luna: docs.luna.replace("10% premium", "20% premium"),
      }),
    ).toThrow();
    expect(() =>
      verifyPricingDocuments({
        ...docs,
        pricing: docs.pricing.replace(
          "| Long context input |",
          "| Unexpected billing unit |",
        ),
      }),
    ).toThrow();
  });
  it("does not extend approval when the source fails, and refuses once it expires", async () => {
    const initial = await refreshPricing(db, publicDocs());
    await due();
    const unavailable = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 503 }),
    );
    const grace = await refreshPricing(db, unavailable);
    expect(grace.status).toBe("verified");
    expect(grace.validUntil).toBe(initial.validUntil);
    await db.query(
      "UPDATE dataset_pricing_validation SET checked_at=now()-interval '4 days',valid_until=now()-interval '1 day'",
    );
    await expect(ensurePricing(db)).rejects.toMatchObject({
      code: "AI_PRICING_UNVERIFIED",
    });
  });
  it("accepts a renewed validation after December 1 and retains the strict USD cap", async () => {
    await refreshPricing(db, publicDocs());
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-02T01:00:00Z"));
    await db.query(
      "UPDATE dataset_pricing_validation SET checked_at='2026-12-02T00:00:00Z',valid_until='2026-12-05T00:00:00Z',next_attempt_at='2026-12-03T00:00:00Z' WHERE policy=$1",
      [PRICING_POLICY],
    );
    const dispatch = vi.fn<typeof fetch>(async () =>
      Response.json({ usage: { input_tokens: 100, output_tokens: 10 } }),
    );
    const metered = spendingFetch(db, workspace, 5000000, dispatch);
    await metered("https://api.openai.com/v1/responses", {
      method: "POST",
      body: JSON.stringify({
        model: "gpt-6-luna",
        max_output_tokens: 1800,
        input: "hello",
      }),
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    await db.query(
      "UPDATE dataset_spending SET limit_microusd=committed_microusd+10000 WHERE workspace_id=$1",
      [workspace],
    );
    await expect(
      metered("https://api.openai.com/v1/responses", {
        method: "POST",
        body: JSON.stringify({
          model: "gpt-6-luna",
          max_output_tokens: 1800,
          input: "hello",
        }),
      }),
    ).rejects.toMatchObject({ code: "AI_SPEND_EXHAUSTED" });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});
