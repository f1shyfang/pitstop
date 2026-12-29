import { randomUUID } from "node:crypto";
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
import { createOpenAIIntelligence } from "./ai";
import type { Database, Row } from "./db";
import {
  ROUTING_RESERVE,
  reserveSpending,
  settleSpending,
  spendingFetch,
  spendingUsage,
} from "./spending";

describe("strict USD gate at the actual OpenAI dispatch boundary", () => {
  let pg: PGlite, db: Database, workspace: string;
  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec("CREATE TABLE dataset_workspaces(id uuid PRIMARY KEY)");
    await pg.exec(
      await readFile(
        new URL(
          "../../../apps/web/drizzle/0017_relay_spending.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await pg.exec(
      await readFile(
        new URL(
          "../../../apps/web/drizzle/0018_relay_pricing_validation.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await pg.exec(
      await readFile(
        new URL(
          "../../../apps/web/drizzle/0017_relay_spending.sql",
          import.meta.url,
        ),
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
  }, 30_000);
  beforeEach(async () => {
    vi.restoreAllMocks();
    await db.query(
      "INSERT INTO dataset_pricing_validation(policy,status,checked_at,valid_until,next_attempt_at,fingerprint) VALUES('relay-low-cost-2026-11-04','verified',now(),now()+interval '72 hours',now()+interval '24 hours',$1) ON CONFLICT(policy) DO UPDATE SET status='verified',checked_at=now(),valid_until=now()+interval '72 hours',next_attempt_at=now()+interval '24 hours',fingerprint=$1",
      ["a".repeat(64)],
    );
    workspace = randomUUID();
    await db.query("INSERT INTO dataset_workspaces(id) VALUES($1)", [
      workspace,
    ]);
  });
  afterAll(async () => {
    await pg?.close();
  });
  const request = (extra: Record<string, unknown> = {}) => ({
    method: "POST",
    body: JSON.stringify({
      model: "gpt-6-luna",
      input: "hello",
      max_output_tokens: 1800,
      ...extra,
    }),
  });
  const url = "https://api.openai.com/v1/responses";
  it("denies before provider dispatch if worst-case cost will not fit", async () => {
    const dispatch = vi.fn<typeof fetch>();
    await expect(
      spendingFetch(
        db,
        workspace,
        ROUTING_RESERVE - 1,
        dispatch,
      )(url, request()),
    ).rejects.toMatchObject({ code: "AI_SPEND_EXHAUSTED" });
    expect(dispatch).not.toHaveBeenCalled();
    expect((await spendingUsage(db, workspace)).committedMicrousd).toBe(0);
  });
  it("permits exactly one concurrent final reservation and never exceeds the dollar cap", async () => {
    const results = await Promise.allSettled([
      reserveSpending(db, workspace, 100, 100),
      reserveSpending(db, workspace, 100, 100),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await spendingUsage(db, workspace)).toMatchObject({
      limitMicrousd: 100,
      committedMicrousd: 100,
      remainingMicrousd: 0,
    });
  });
  it("settles conservative token charges once and preserves the response body", async () => {
    const dispatch = vi.fn<typeof fetch>(async (_url, init) => {
      expect(JSON.parse(String(init?.body)).service_tier).toBe("default");
      return Response.json({
        usage: { input_tokens: 2000, output_tokens: 100 },
        output: [],
      });
    });
    const response = await spendingFetch(
      db,
      workspace,
      5_000_000,
      dispatch,
    )(url, request());
    expect((await response.json()).usage.input_tokens).toBe(2000);
    const [reservation] = await db.query(
      "SELECT * FROM dataset_spending_requests WHERE workspace_id=$1",
      [workspace],
    );
    const before = await spendingUsage(db, workspace);
    expect(before.committedMicrousd).toBe(1183);
    await settleSpending(db, workspace, String(reservation.id), 0);
    expect(await spendingUsage(db, workspace)).toEqual(before);
  });
  it.each(["timeout", "no usage", "invalid usage", "HTTP error"])(
    "retains the full reservation for %s",
    async (mode) => {
      const dispatch = vi.fn<typeof fetch>(async () => {
        if (mode === "timeout") throw new Error("Unknown dispatch result");
        if (mode === "HTTP error") return new Response(null, { status: 500 });
        return Response.json(
          mode === "invalid usage"
            ? { usage: { input_tokens: -1, output_tokens: 3 } }
            : {},
        );
      });
      await spendingFetch(
        db,
        workspace,
        ROUTING_RESERVE,
        dispatch,
      )(url, request()).catch(() => {});
      expect((await spendingUsage(db, workspace)).committedMicrousd).toBe(
        ROUTING_RESERVE,
      );
      await expect(
        spendingFetch(db, workspace, ROUTING_RESERVE, dispatch)(url, request()),
      ).rejects.toMatchObject({ code: "AI_SPEND_EXHAUSTED" });
      expect(dispatch).toHaveBeenCalledTimes(1);
    },
  );
  it("meters embeddings at the same boundary", async () => {
    const dispatch = vi.fn<typeof fetch>(async () =>
      Response.json({ usage: { total_tokens: 1000 } }),
    );
    await spendingFetch(
      db,
      workspace,
      5_000_000,
      dispatch,
    )("https://api.openai.com/v1/embeddings", {
      method: "POST",
      body: JSON.stringify({
        model: "text-embedding-3-small",
        input: ["sample"],
      }),
    });
    expect((await spendingUsage(db, workspace)).committedMicrousd).toBe(22);
  });
  it("fails closed for unpriced models, paid tools, streaming and expired pricing", async () => {
    const dispatch = vi.fn<typeof fetch>();
    const metered = spendingFetch(db, workspace, 5_000_000, dispatch);
    for (const extra of [
      { model: "expensive" },
      { tools: [{ type: "web_search" }] },
      { stream: true },
      { max_output_tokens: 14001 },
    ])
      await expect(metered(url, request(extra))).rejects.toMatchObject({
        code: "AI_SPEND_REQUIRED",
      });
    await db.query(
      "UPDATE dataset_pricing_validation SET status='review_required',valid_until=NULL",
    );
    await expect(metered(url, request())).rejects.toMatchObject({
      code: "AI_PRICING_UNVERIFIED",
    });
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("blocks an unscoped production adapter before using its credential", async () => {
    const ai = createOpenAIIntelligence({
      apiKey: "fixture-key",
      visionId: "gpt-6-luna",
      classificationId: "gpt-6-luna",
      answerId: "gpt-6-luna",
      embeddingId: "text-embedding-3-small",
      enabled: true,
      spending: { db, ceilingMicrousd: 5_000_000 },
    });
    expect(ai.forWorkspace).toBeTypeOf("function");
    await expect(
      ai.planChat?.("hello", new AbortController().signal),
    ).rejects.toThrow();
    expect((await spendingUsage(db, workspace)).committedMicrousd).toBe(0);
  });
});
