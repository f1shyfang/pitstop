import { randomUUID } from "node:crypto";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import { runPilotSourceResearchBatch } from "./pilot-research-worker";

const mocks = vi.hoisted(() => ({
  source: vi.fn(),
  competitor: vi.fn(),
  sourceConfig: vi.fn(),
  competitorConfig: vi.fn(),
  ports: vi.fn(),
  repository: vi.fn(),
  erasure: vi.fn(),
  db: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ getDb: mocks.db }));
vi.mock("./pilot-research-execution", () => ({
  createPilotResearchExecutionService: mocks.source,
}));
vi.mock("./pilot-competitor-execution", () => ({
  createPilotCompetitorExecutionService: mocks.competitor,
}));
vi.mock("./public-source-configuration", () => ({
  readPublicSourceConfiguration: mocks.sourceConfig,
}));
vi.mock("./competitor-configuration", () => ({
  readCompetitorConfiguration: mocks.competitorConfig,
}));
vi.mock("./pilot-research-composition", () => ({
  createDefaultPilotResearchPorts: mocks.ports,
}));
vi.mock("./drizzle-repository", () => ({
  IntelligenceRepository: class {
    constructor(...args: unknown[]) {
      mocks.repository(...args);
    }
  },
}));
vi.mock("./erasure-repository", () => ({
  createIntelligenceErasurePort: mocks.erasure,
}));
const ring = parseResearchKeyring(
  JSON.stringify({
    active: Buffer.alloc(32, 43).toString("base64url"),
    retained: [],
  }),
);
const revision = "c".repeat(64);
type Type = "customer_sources" | "trend_sources" | "competitor_ads";
type Outcome = {
  state: "settled" | "progress" | "unknown" | "not-dispatched";
  jobId: string;
  decision?: "capture" | "release";
  childOrdinal?: number;
  retry?: object;
  changed?: boolean;
};
type Row = {
  workspace_id: string;
  job_id: string;
  type: Type;
  cancel_requested: boolean;
  authorization_count: number;
  finality_count: number;
};
function row(type: Type = "customer_sources", changes: Partial<Row> = {}): Row {
  return {
    workspace_id: randomUUID(),
    job_id: randomUUID(),
    type,
    cancel_requested: false,
    authorization_count: 0,
    finality_count: 0,
    ...changes,
  };
}
beforeEach(() => {
  vi.stubEnv("INTERNAL_JOB_TOKEN", "controlled-worker".padEnd(64, "x"));
  vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
  vi.stubEnv(
    "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
    "controlled-worker-digest".padEnd(32, "x"),
  );
  vi.stubEnv("TAVILY_API_KEY", "controlled-source-key");
  vi.stubEnv(
    "INTELLIGENCE_ERASURE_HMAC_KEYRING",
    JSON.stringify({
      active: Buffer.alloc(32, 43).toString("base64url"),
      retained: [],
    }),
  );
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllEnvs());
function fixture(rows: Row[]) {
  const queries: { sql: string; params: unknown[] }[] = [],
    calls: { kind: string; method: string; jobId: string }[] = [],
    events: string[] = [];
  const after = new Map(
    rows.map((entry) => [
      entry.job_id,
      {
        attempt: entry.authorization_count ? 1 : 0,
        authorization_count: entry.authorization_count,
        finality_count: entry.finality_count,
        final_revision_id: null as string | null,
        actionable: false,
      },
    ]),
  );
  const behaviors = new Map<string, () => Promise<Outcome>>(),
    retries = new Map<string, () => Promise<Outcome>>(),
    reconciles = new Map<string, () => Promise<Outcome>>();
  let advanceAfterDiscovery: (() => void) | undefined;
  const configs = new Map<Type, ReturnType<typeof ready>>();
  function ready(type: Type) {
    return {
      ready: true,
      unavailableReasons: [],
      revision,
      keyring: ring,
      config: {
        metaReady: type === "competitor_ads",
        tavilyReady: type !== "competitor_ads",
        analysisReady: false,
        workerReady: true,
        privacyReady: true,
        maxCompetitors: 10,
      },
      meta: {
        accessToken: "controlled",
        apiVersion: "v23.0",
        countries: ["AU"],
        rightsConfirmed: true,
      },
    };
  }
  for (const type of [
    "customer_sources",
    "trend_sources",
    "competitor_ads",
  ] as const)
    configs.set(type, ready(type));
  mocks.sourceConfig.mockImplementation((type: Type) => {
    events.push(`config:${type}`);
    return configs.get(type);
  });
  mocks.competitorConfig.mockImplementation(() => {
    events.push("config:competitor_ads");
    return configs.get("competitor_ads");
  });
  const execute = vi.fn(async (statement: SQL) => {
    const query = new PgDialect().sqlToQuery(statement);
    queries.push(query);
    const text = query.sql.replace(/\s+/g, " ").trim();
    if (text.startsWith("SELECT DISTINCT j.type")) {
      events.push("types");
      return [
        ...new Set(
          rows
            .filter((entry) => !entry.cancel_requested)
            .map((entry) => entry.type),
        ),
      ].map((type) => ({ type }));
    }
    if (text.startsWith("SELECT j.workspace_id")) {
      events.push("discovery");
      advanceAfterDiscovery?.();
      const limit = query.params.at(-1);
      return rows.slice(0, typeof limit === "number" ? limit : rows.length);
    }
    if (text.startsWith("SELECT j.attempt")) {
      events.push("probe");
      const value = after.get(String(query.params[1]));
      return value ? [value] : [];
    }
    throw Error(`unmodelled worker query ${text}`);
  });
  const db = {
    transaction: async (
      run: (tx: { execute: typeof execute }) => Promise<unknown>,
    ) => run({ execute }),
  } as unknown as AppDb;
  mocks.db.mockReturnValue(db);
  const make = (
    kind: string,
    input: {
      readConfiguration: (type: Type) => unknown;
      onInitialClaim?: () => void;
    },
  ) => ({
    execute: async (locator: { jobId: string }) => {
      calls.push({ kind, method: "execute", jobId: locator.jobId });
      const selected = rows.find((entry) => entry.job_id === locator.jobId);
      if (!selected) throw Error("missing job");
      input.readConfiguration(selected.type);
      const behavior = behaviors.get(locator.jobId);
      if (behavior) {
        const outcome = await behavior();
        if (
          outcome.changed !== false &&
          selected.authorization_count === 0 &&
          (outcome.changed ||
            outcome.retry ||
            outcome.state === "settled" ||
            outcome.state === "progress")
        )
          input.onInitialClaim?.();
        return outcome;
      }
      const persisted = after.get(locator.jobId);
      if (!persisted) throw Error("missing persisted job");
      if (selected.authorization_count === 0) input.onInitialClaim?.();
      persisted.authorization_count++;
      persisted.finality_count++;
      persisted.attempt = 1;
      persisted.final_revision_id = randomUUID();
      return { state: "settled", jobId: locator.jobId, decision: "capture" };
    },
    cancel: async (locator: { jobId: string }) => {
      calls.push({ kind, method: "cancel", jobId: locator.jobId });
      const behavior = behaviors.get(locator.jobId);
      if (behavior) return behavior();
      const persisted = after.get(locator.jobId);
      if (!persisted) throw Error("missing persisted job");
      persisted.finality_count++;
      persisted.final_revision_id = randomUUID();
      return { state: "settled", jobId: locator.jobId, decision: "release" };
    },
    retryPersistence: async (handle: { jobId: string }) => {
      calls.push({ kind, method: "retry", jobId: handle.jobId });
      return (
        retries.get(handle.jobId)?.() ?? {
          state: "unknown",
          jobId: handle.jobId,
          retry: handle,
        }
      );
    },
    reconcile: async (handle: { jobId: string }) => {
      calls.push({ kind, method: "reconcile", jobId: handle.jobId });
      return (
        reconciles.get(handle.jobId)?.() ?? {
          state: "unknown",
          jobId: handle.jobId,
        }
      );
    },
  });
  mocks.source.mockImplementation((input) => make("source", input));
  mocks.competitor.mockImplementation((input) => make("competitor", input));
  const options = {
    maxJobs: 3,
    deadline: Date.now() + 10000,
    signal: new AbortController().signal,
  };
  const run = () =>
    runPilotSourceResearchBatch(
      serviceCapabilityForCli("intelligence.jobs.run"),
      options,
      db,
    );
  return {
    run,
    options,
    db,
    queries,
    calls,
    events,
    configs,
    after,
    behaviors,
    retries,
    reconciles,
    execute,
    advance: (fn: () => void) => {
      advanceAfterDiscovery = fn;
    },
  };
}

describe("bounded persisted Pilot research worker", () => {
  it("routes genuine source and competitor jobs through their independent services", async () => {
    const source = row(),
      competitor = row("competitor_ads"),
      f = fixture([source, competitor]);
    const result = await f.run();
    expect(f.calls).toEqual([
      { kind: "source", method: "execute", jobId: source.job_id },
      { kind: "competitor", method: "execute", jobId: competitor.job_id },
    ]);
    expect(result).toEqual({
      jobsConsidered: 2,
      jobsClaimed: 2,
      jobsFinished: 2,
      continuation: false,
    });
    expect(mocks.competitor.mock.calls[0]?.[0].dispatchBudget).toEqual({
      deadline: f.options.deadline,
      signal: f.options.signal,
    });
  });
  it("does not read provider configuration for cancellation-only work", async () => {
    const a = row("competitor_ads", { cancel_requested: true }),
      b = row("customer_sources", { cancel_requested: true }),
      f = fixture([a, b]);
    mocks.competitorConfig.mockImplementation(() => {
      throw Error("no Meta configuration");
    });
    mocks.sourceConfig.mockImplementation(() => {
      throw Error("no source configuration");
    });
    expect(await f.run()).toEqual({
      jobsConsidered: 2,
      jobsClaimed: 0,
      jobsFinished: 2,
      continuation: false,
    });
    expect(mocks.competitorConfig).not.toHaveBeenCalled();
    expect(mocks.sourceConfig).not.toHaveBeenCalled();
    expect(f.calls.every((entry) => entry.method === "cancel")).toBe(true);
  });
  it("counts an initial confirmed claim once and reports remaining family work", async () => {
    const a = row("competitor_ads", {
        authorization_count: 1,
        finality_count: 1,
      }),
      f = fixture([a]);
    f.behaviors.set(a.job_id, async () => {
      const persisted = f.after.get(a.job_id);
      if (!persisted) throw Error("missing row");
      persisted.authorization_count = 2;
      persisted.finality_count = 2;
      persisted.actionable = true;
      return { state: "progress", jobId: a.job_id, childOrdinal: 1 };
    });
    expect(await f.run()).toEqual({
      jobsConsidered: 1,
      jobsClaimed: 0,
      jobsFinished: 0,
      continuation: true,
    });
    expect(f.calls).toHaveLength(1);
  });
  it.each(["not-dispatched", "unknown"] as const)(
    "does not count a raced or inconclusive %s as a new claim",
    async (state) => {
      const a = row("competitor_ads"),
        f = fixture([a]);
      f.behaviors.set(a.job_id, async () => {
        const persisted = f.after.get(a.job_id);
        if (!persisted) throw Error("missing row");
        persisted.attempt = 1;
        persisted.authorization_count = 1;
        return { state, jobId: a.job_id };
      });
      const result = await f.run();
      expect(result.jobsClaimed).toBe(0);
      expect(result.jobsFinished).toBe(0);
      expect(result.continuation).toBe(false);
    },
  );
  it.each(["customer_sources", "competitor_ads"] as const)(
    "counts an acknowledged %s claim despite an uncertain transport without retry",
    async (type) => {
      const a = row(type),
        f = fixture([a]);
      f.behaviors.set(a.job_id, async () => {
        const persisted = f.after.get(a.job_id);
        if (!persisted) throw Error("missing row");
        persisted.authorization_count = 1;
        persisted.attempt = 1;
        return { state: "unknown", changed: true, jobId: a.job_id };
      });
      expect(await f.run()).toEqual({
        jobsConsidered: 1,
        jobsClaimed: 1,
        jobsFinished: 0,
        continuation: false,
      });
      expect(f.calls.map((e) => e.method)).toEqual(["execute"]);
    },
  );
  it("performs only bounded private persistence recovery and never repeats dispatch", async () => {
    const a = row("competitor_ads"),
      f = fixture([a]),
      handle = { jobId: a.job_id };
    f.behaviors.set(a.job_id, async () => ({
      state: "unknown",
      jobId: a.job_id,
      retry: handle,
    }));
    f.retries.set(a.job_id, async () => {
      throw Error("persistence unavailable");
    });
    f.reconciles.set(a.job_id, async () => {
      const persisted = f.after.get(a.job_id);
      if (!persisted) throw Error("missing row");
      persisted.attempt = 1;
      persisted.authorization_count = 1;
      persisted.finality_count = 1;
      persisted.final_revision_id = randomUUID();
      return { state: "settled", jobId: a.job_id, decision: "release" };
    });
    expect(await f.run()).toEqual({
      jobsConsidered: 1,
      jobsClaimed: 1,
      jobsFinished: 1,
      continuation: false,
    });
    expect(f.calls.map((entry) => entry.method)).toEqual([
      "execute",
      "retry",
      "reconcile",
    ]);
  });
  it("observes maxJobs with a lookahead without dispatching the extra family", async () => {
    const f = fixture([row(), row("competitor_ads")]);
    f.options.maxJobs = 1;
    expect(await f.run()).toEqual({
      jobsConsidered: 1,
      jobsClaimed: 1,
      jobsFinished: 1,
      continuation: true,
    });
    expect(f.calls).toHaveLength(1);
  });
  it("stops before database work for an exhausted invocation", async () => {
    const f = fixture([row()]);
    f.options.deadline = Date.now() - 1;
    expect(await f.run()).toEqual({
      jobsConsidered: 0,
      jobsClaimed: 0,
      jobsFinished: 0,
      continuation: true,
    });
    expect(f.execute).not.toHaveBeenCalled();
  });
  it("stops recovery when the deadline expires after a provider result", async () => {
    const a = row("competitor_ads"),
      f = fixture([a]);
    f.behaviors.set(a.job_id, async () => {
      f.options.deadline = Date.now() - 1;
      return { state: "unknown", jobId: a.job_id, retry: { jobId: a.job_id } };
    });
    expect(await f.run()).toMatchObject({
      continuation: true,
      jobsClaimed: 1,
      jobsFinished: 0,
    });
    expect(f.calls.map((entry) => entry.method)).toEqual(["execute"]);
    expect(f.events).not.toContain("probe");
  });
  it("reads discovery types before configuration and gives blocked types no dispatch predicate", async () => {
    const f = fixture([]);
    expect(await f.run()).toEqual({
      jobsConsidered: 0,
      jobsClaimed: 0,
      jobsFinished: 0,
      continuation: false,
    });
    expect(mocks.sourceConfig).not.toHaveBeenCalled();
    expect(mocks.competitorConfig).not.toHaveBeenCalled();
    const query = f.queries.find((entry) =>
      entry.sql.includes("SELECT DISTINCT j.type"),
    );
    expect(query).toBeDefined();
  });
  it("keeps cancellation eligible when dispatch configuration throws", async () => {
    const f = fixture([
      row("competitor_ads", { cancel_requested: true }),
      row("competitor_ads"),
    ]);
    mocks.competitorConfig.mockImplementation(() => {
      throw Error("configuration unavailable");
    });
    // Controlled database supplies the cancellation row; canonical native tests
    // separately prove the failed dispatch type is filtered before LIMIT.
    f.options.maxJobs = 1;
    expect((await f.run()).jobsFinished).toBe(1);
    expect(f.calls[0]?.method).toBe("cancel");
  });
  it.each([0, 11, 1.5, Number.NaN])(
    "rejects invalid maxJobs %s before discovery",
    async (maxJobs) => {
      const f = fixture([row()]);
      f.options.maxJobs = maxJobs;
      await expect(f.run()).rejects.toThrow("invalid_worker_options");
      expect(f.execute).not.toHaveBeenCalled();
    },
  );
  it("rejects a nonfinite deadline and yields an already aborted invocation", async () => {
    const f = fixture([row()]);
    f.options.deadline = Number.POSITIVE_INFINITY;
    await expect(f.run()).rejects.toThrow("invalid_worker_options");
    expect(f.execute).not.toHaveBeenCalled();
    const g = fixture([row()]);
    const controller = new AbortController();
    controller.abort();
    g.options.signal = controller.signal;
    expect(await g.run()).toEqual({
      jobsConsidered: 0,
      jobsClaimed: 0,
      jobsFinished: 0,
      continuation: true,
    });
    expect(g.execute).not.toHaveBeenCalled();
  });
  it("stops after discovery if the deadline expires before service construction", async () => {
    const f = fixture([row()]);
    f.advance(() => {
      f.options.deadline = Date.now() - 1;
    });
    expect((await f.run()).continuation).toBe(true);
    expect(f.calls).toHaveLength(0);
    expect(mocks.source).not.toHaveBeenCalled();
  });
  it("propagates disabled runner authority during recovery instead of swallowing it", async () => {
    const a = row("competitor_ads"),
      f = fixture([a]);
    f.behaviors.set(a.job_id, async () => {
      vi.stubEnv("INTERNAL_JOB_SCOPES", "");
      return { state: "unknown", jobId: a.job_id, retry: { jobId: a.job_id } };
    });
    await expect(f.run()).rejects.toThrow("Service purpose is disabled");
    expect(f.calls.map((entry) => entry.method)).toEqual(["execute"]);
  });
  it("continues independent jobs after a recoverable per-family service failure", async () => {
    const a = row("competitor_ads"),
      b = row(),
      f = fixture([a, b]);
    f.behaviors.set(a.job_id, async () => {
      throw Error("controlled family failure");
    });
    expect(await f.run()).toEqual({
      jobsConsidered: 2,
      jobsClaimed: 1,
      jobsFinished: 1,
      continuation: true,
    });
    expect(f.calls.map((entry) => entry.jobId)).toEqual([a.job_id, b.job_id]);
  });
  it("does not busy-loop an unknown cancellation after its remaining unsent child is finalized", async () => {
    const a = row("competitor_ads", {
        cancel_requested: true,
        authorization_count: 1,
      }),
      f = fixture([a]);
    f.behaviors.set(a.job_id, async () => {
      const persisted = f.after.get(a.job_id);
      if (!persisted) throw Error("missing row");
      persisted.finality_count = 1;
      persisted.actionable = false;
      return { state: "unknown", jobId: a.job_id };
    });
    expect(await f.run()).toEqual({
      jobsConsidered: 1,
      jobsClaimed: 0,
      jobsFinished: 0,
      continuation: false,
    });
    expect(f.calls.map((entry) => entry.method)).toEqual(["cancel"]);
    expect(mocks.competitorConfig).not.toHaveBeenCalled();
  });
  it("does not credit another runner's settled transition after advisory discovery", async () => {
    const a = row("competitor_ads"),
      f = fixture([a]);
    f.behaviors.set(a.job_id, async () => {
      const persisted = f.after.get(a.job_id);
      if (!persisted) throw Error("missing row");
      persisted.authorization_count = 1;
      persisted.finality_count = 1;
      persisted.final_revision_id = randomUUID();
      persisted.attempt = 1;
      return {
        state: "settled",
        jobId: a.job_id,
        decision: "capture",
        changed: false,
      };
    });
    expect(await f.run()).toEqual({
      jobsConsidered: 1,
      jobsClaimed: 0,
      jobsFinished: 0,
      continuation: false,
    });
  });
});
