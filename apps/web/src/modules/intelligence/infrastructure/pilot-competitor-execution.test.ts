import { randomUUID } from "node:crypto";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import type { PilotResearchPorts } from "@/modules/billing/application/pilot-ports";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import { competitorResearchPlan } from "../application/pilot-research-plan";
import type { IntelligenceRepository } from "./drizzle-repository";
import {
  createPilotCompetitorExecutionService,
  type PilotCompetitorExecutionOutcome,
} from "./pilot-competitor-execution";

const audit = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/audit", () => ({
  appendAudit: audit,
  registerAuditActions: vi.fn(),
}));
const dialect = new PgDialect();
const keyring = parseResearchKeyring(
  JSON.stringify({
    active: Buffer.alloc(32, 31).toString("base64url"),
    retained: [],
  }),
);
beforeEach(() => {
  vi.stubEnv("INTERNAL_JOB_TOKEN", "controlled-execution".padEnd(64, "x"));
  vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
  audit.mockReset();
});
afterEach(() => vi.unstubAllEnvs());
const ad = {
  id: "controlled-ad",
  ad_snapshot_url: "https://example.test/ad",
  ad_creative_bodies: ["Usable competitor observation"],
};
function retryOf(outcome: PilotCompetitorExecutionOutcome) {
  if (outcome.state !== "unknown" || !outcome.retry)
    throw new Error("expected persistence handle");
  return outcome.retry;
}
function fixture(count = 2) {
  const locator = { workspaceId: randomUUID(), jobId: randomUUID() },
    reservation = randomUUID();
  const targets = Array.from({ length: count }, (_, index) => ({
    id: `aaaaaaaa-bbbb-4ccc-8ddd-${(index + 1).toString(16).padStart(12, "0")}`,
    version: 1,
    meta_page_id: String(1000 + index),
    archived_at: null as string | null,
  }));
  const plan = competitorResearchPlan(
    targets.map((target) => ({
      competitorId: target.id,
      targetVersion: target.version,
      metaPageId: target.meta_page_id,
      apiVersion: "v23.0",
      countries: ["AU", "US"],
    })),
    keyring.active,
  );
  let common = {
    workspace_id: locator.workspaceId,
    job_id: locator.jobId,
    reservation_id: reservation,
    requested_by: randomUUID(),
    type: "competitor_ads",
    provider: "meta_ad_library",
    accounting_protocol: "pilot_research_v1",
    generation: 1,
    current_generation: 1,
    config_revision: "c".repeat(64),
    input_refs: targets.map(({ id, version }) => ({ id, version })),
    state: "queued",
    attempt: 0,
    fencing_token: null as string | null,
    lease_live: false,
    final_revision_id: null as string | null,
    producer_version: "1",
    reconciliation_epoch: "0",
    cancel_requested: false,
    grant_active: true,
    owner_current: true,
    planned_count: count,
    plan_hash: plan.planHash,
  };
  let children = plan.children.map((child) => ({
    child_ordinal: child.ordinal,
    adapter_protocol: child.adapterProtocol,
    target_kind: child.targetKind,
    competitor_id: child.competitorId,
    target_version: child.targetVersion,
    request_digest: child.requestDigest,
    digest_key_id: child.digestKeyId,
    dispatch_id: null as string | null,
    execution_fence: null as string | null,
    authorization_live: false,
    terminal_kind: null as string | null,
    terminal_reason: null as string | null,
  }));
  let depth = 0,
    member = true,
    deliveries = 0,
    finalities = 0,
    aggregates = 0,
    settlements = 0,
    failPersistence = false,
    ackLost = false,
    terminalAckLost = false,
    afterAuthorization: (() => void) | undefined;
  const committed = new Set<string>(),
    settled = new Set<string>(),
    batches = new Map<string, number>();
  const calls: number[] = [],
    trace: string[] = [],
    responses = new Map<number, unknown>();
  const config = {
    metaReady: true,
    tavilyReady: false,
    analysisReady: false,
    workerReady: true,
    privacyReady: true,
    maxCompetitors: 10,
  };
  const tx = {
    execute: vi.fn(async (statement: SQL) => {
      const q = dialect.sqlToQuery(statement),
        text = q.sql.replace(/\s+/g, " ").trim(),
        p = q.params;
      trace.push(text);
      if (text.startsWith("SELECT reservation_id"))
        return [{ reservation_id: reservation }];
      if (text.startsWith("SELECT j.workspace_id"))
        return children.map((child) => ({ ...common, ...child }));
      if (text.startsWith("SELECT user_id"))
        return member ? [{ user_id: common.requested_by }] : [];
      if (text.startsWith("SELECT id,version,meta_page_id,archived_at"))
        return targets.filter((target) => target.id === p[1]);
      if (text.includes("SET state='running'")) {
        common.state = "running";
        common.attempt = 1;
        common.fencing_token = String(p[0]);
        common.lease_live = true;
        return [];
      }
      if (text.startsWith("INSERT INTO intelligence_research_authorizations")) {
        const child = children[Number(p[0])];
        if (!child) throw Error("bad child");
        child.dispatch_id = String(p[1]);
        child.execution_fence = common.fencing_token;
        child.authorization_live = true;
        return [];
      }
      if (text.startsWith("INSERT INTO intelligence_research_deliveries")) {
        deliveries += batches.get(String(p[4])) ?? 0;
        return [];
      }
      if (text.startsWith("SELECT execution_lease_until"))
        return [
          {
            live: children.some(
              (child) =>
                child.dispatch_id === p[2] &&
                child.execution_fence === p[3] &&
                child.authorization_live,
            ),
          },
        ];
      if (text.startsWith("SELECT reconciliation_lease_until"))
        return [{ live: true }];
      if (text.includes("SET reconciliation_epoch=")) {
        common.reconciliation_epoch = String(
          Number(common.reconciliation_epoch) + 1,
        );
        return [{ reconciliation_epoch: common.reconciliation_epoch }];
      }
      if (text.includes("SET reconciliation_token=NULL")) return [];
      if (
        text.startsWith("SELECT intelligence_research_finality_hash") ||
        text.startsWith("SELECT intelligence_research_aggregate_hash")
      )
        return [{ hash: "a".repeat(64) }];
      if (text.startsWith("INSERT INTO intelligence_research_finalities")) {
        const child = children[Number(p[2])];
        if (!child || child.terminal_kind) throw Error("duplicate finality");
        child.terminal_kind = String(p[4]);
        child.terminal_reason = p[6] === null ? null : String(p[6]);
        finalities++;
        return [];
      }
      if (text.startsWith("SELECT count(*)")) return [{ count: deliveries }];
      if (text.startsWith("INSERT INTO intelligence_research_aggregates")) {
        aggregates++;
        if (aggregates > 1) throw Error("duplicate aggregate");
        return [];
      }
      if (text.includes("SET final_revision_id=")) {
        common.final_revision_id = String(p[0]);
        return [];
      }
      if (text.startsWith("UPDATE intelligence_research_jobs SET state=")) {
        common.state = String(p[0]);
        common.fencing_token = null;
        common.lease_live = false;
        return [];
      }
      throw Error(`unmodelled query ${text}`);
    }),
  } as unknown as AppTx;
  const db = {
    transaction: async (run: (tx: AppTx) => Promise<unknown>) => {
      const before = structuredClone({
        common,
        children,
        deliveries,
        finalities,
        aggregates,
        settlements,
      });
      depth++;
      let result: unknown;
      try {
        result = await run(tx);
      } catch (error) {
        ({ common, children, deliveries, finalities, aggregates, settlements } =
          before);
        throw error;
      } finally {
        depth--;
      }
      const added = children.filter(
        (child) => child.dispatch_id && !committed.has(child.dispatch_id),
      );
      for (const child of added)
        if (child.dispatch_id) committed.add(child.dispatch_id);
      if (added.length) {
        afterAuthorization?.();
        if (ackLost) {
          ackLost = false;
          throw Error("authorization acknowledgement lost");
        }
      }
      if (common.final_revision_id && terminalAckLost) {
        terminalAckLost = false;
        throw Error("terminal acknowledgement lost");
      }
      return result;
    },
  } as AppDb;
  const ports = {
    withTerminalInTransaction: async (
      actual: AppTx,
      _cap: ServiceCapability,
      binding: { reservationId: string; producerOperationId: string },
      run: (scope: unknown) => Promise<unknown>,
    ) => {
      expect(actual).toBe(tx);
      expect(binding).toEqual({
        reservationId: reservation,
        producerOperationId: locator.jobId,
      });
      trace.push("billing-prefix");
      return run({
        settleInTransaction: async () => {
          expect(finalities).toBe(count);
          expect(aggregates).toBe(1);
          if (!common.final_revision_id) throw Error("missing aggregate");
          if (!settled.has(common.final_revision_id)) {
            settlements++;
            settled.add(common.final_revision_id);
          }
          return { state: deliveries ? "captured" : "released" };
        },
      });
    },
  } as unknown as PilotResearchPorts;
  const repository = {
    lockWorkspace: vi.fn(async () => {
      expect(trace).toContain("billing-prefix");
    }),
    requireContentAvailable: vi.fn(async () => {}),
    persistResearchObservations: vi.fn(async (_tx, request) => {
      if (failPersistence) throw Error("controlled persistence failure");
      expect(request.results).toHaveLength(1);
      expect(request.pilotChildOrdinal).toBe(calls.at(-1));
      const entry = request.results[0];
      expect(entry?.target).toEqual({
        id: children[calls.at(-1) ?? 0]?.competitor_id,
        version: 1,
      });
      const id = randomUUID();
      batches.set(id, entry?.result.observations.length ?? 0);
      return {
        batchId: id,
        inserted: 1,
        observations: entry?.result.observations.length ?? 0,
        partial: entry?.result.outcome === "partial",
        truncated: false,
        requestId: null,
      };
    }),
  } satisfies Pick<
    IntelligenceRepository,
    "lockWorkspace" | "persistResearchObservations" | "requireContentAvailable"
  >;
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(depth).toBe(0);
    const page = new URL(String(url)).searchParams.get("search_page_ids");
    const ordinal = targets.findIndex((target) => target.meta_page_id === page);
    const child = children[ordinal];
    expect(child?.dispatch_id && committed.has(child.dispatch_id)).toBe(true);
    expect(init?.method).toBe("GET");
    calls.push(ordinal);
    const response = responses.get(ordinal);
    if (response instanceof Error) throw response;
    if (typeof response === "function") return response();
    return new Response(
      JSON.stringify(response ?? { data: [{ ...ad, id: `ad-${ordinal}` }] }),
    );
  });
  const readConfiguration = vi.fn(() => ({
    config,
    revision: "c".repeat(64),
    keyring,
    meta: {
      accessToken: "synthetic-token",
      apiVersion: "v23.0",
      countries: ["AU", "US"],
      rightsConfirmed: true,
      fetch: fetcher,
      timeoutMs: 1000,
    },
  }));
  const input = {
    db,
    ports,
    repository,
    readConfiguration,
    digestSecret: "controlled-content-dedup-secret",
  };
  const service = createPilotCompetitorExecutionService(input),
    cap = serviceCapabilityForCli("intelligence.jobs.run");
  return {
    locator,
    cap,
    service,
    input,
    config,
    children: () => children,
    common: () => common,
    targets,
    responses,
    calls,
    trace,
    repository,
    fetcher,
    facts: () => ({ finalities, deliveries, aggregates, settlements }),
    expire: () => {
      common.lease_live = false;
      for (const child of children) child.authorization_live = false;
    },
    member: (value: boolean) => {
      member = value;
    },
    failPersistence: (value: boolean) => {
      failPersistence = value;
    },
    ackLost: () => {
      ackLost = true;
    },
    terminalAckLost: () => {
      terminalAckLost = true;
    },
    afterAuthorization: (run: () => void) => {
      afterAuthorization = run;
    },
  };
}

describe("bounded per-child competitor execution", () => {
  it("commits one child per call and captures one unit only after the full family is known", async () => {
    const f = fixture();
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "progress",
      childOrdinal: 0,
    });
    expect(f.calls).toEqual([0]);
    expect(f.facts()).toEqual({
      finalities: 1,
      deliveries: 1,
      aggregates: 0,
      settlements: 0,
    });
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "settled",
      decision: "capture",
    });
    expect(f.calls).toEqual([0, 1]);
    expect(f.facts()).toEqual({
      finalities: 2,
      deliveries: 2,
      aggregates: 1,
      settlements: 1,
    });
    await f.service.execute(f.locator, f.cap);
    expect(f.calls).toHaveLength(2);
    expect(f.facts().settlements).toBe(1);
  });
  it("does not redispatch a lost authorization acknowledgement and continues other children after lease expiry", async () => {
    const f = fixture();
    f.ackLost();
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "unknown",
    });
    expect(f.calls).toHaveLength(0);
    await f.service.execute(f.locator, f.cap);
    expect(f.calls).toHaveLength(0);
    f.expire();
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "progress",
      childOrdinal: 1,
    });
    expect(f.calls).toEqual([1]);
    expect(f.facts()).toEqual({
      finalities: 1,
      deliveries: 1,
      aggregates: 0,
      settlements: 0,
    });
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "unknown",
    });
  });
  it("holds usable plus unknown, and never retries a transport failure", async () => {
    const f = fixture();
    f.responses.set(0, new Error("lost response"));
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "unknown",
    });
    f.expire();
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "progress",
      childOrdinal: 1,
    });
    expect(f.facts().aggregates).toBe(0);
    expect(f.calls).toEqual([0, 1]);
  });
  it("releases one unit for a complete empty family", async () => {
    const f = fixture();
    f.responses.set(0, { data: [] });
    f.responses.set(1, { data: [] });
    await f.service.execute(f.locator, f.cap);
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "settled",
      decision: "release",
    });
    expect(f.common().state).toBe("succeeded");
  });
  it("truthfully marks a paged provider response partial without following another page", async () => {
    const f = fixture(1);
    f.responses.set(0, {
      data: [ad],
      paging: { next: "https://example.test/next" },
    });
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "settled",
      decision: "capture",
    });
    expect(f.calls).toEqual([0]);
    expect(f.common().state).toBe("partial");
  });
  it.each([
    "owner",
    "member",
    "grant",
    "generation",
    "mapping",
    "version",
    "config",
    "privacy",
    "erasure",
  ])("closes %s authority before dispatch", async (kind) => {
    const f = fixture();
    if (kind === "owner") f.common().owner_current = false;
    if (kind === "member") f.member(false);
    if (kind === "grant") f.common().grant_active = false;
    if (kind === "generation") f.common().current_generation = 2;
    if (kind === "mapping") f.targets[0].meta_page_id = "9999";
    if (kind === "version") f.targets[0].version = 2;
    if (kind === "config") f.config.metaReady = false;
    if (kind === "privacy") f.config.privacyReady = false;
    if (kind === "erasure")
      f.repository.requireContentAvailable.mockRejectedValue(
        Error("erasure unavailable"),
      );
    await f.service.execute(f.locator, f.cap);
    expect(f.calls).toHaveLength(0);
    expect(f.children().every((child) => !child.dispatch_id)).toBe(true);
    expect(f.facts().settlements).toBe(0);
  });
  it("requires durable cancellation intent, never dispatches during cancel, and finalizes unsent children", async () => {
    const f = fixture();
    await f.service.cancel(f.locator, f.cap);
    expect(f.facts().finalities).toBe(0);
    f.common().cancel_requested = true;
    expect(await f.service.cancel(f.locator, f.cap)).toMatchObject({
      state: "settled",
      decision: "release",
    });
    expect(f.calls).toHaveLength(0);
    expect(f.facts().finalities).toBe(2);
  });
  it("cancels remaining children while keeping an authorized unknown held", async () => {
    const f = fixture();
    f.responses.set(0, new Error("unknown send"));
    await f.service.execute(f.locator, f.cap);
    f.common().cancel_requested = true;
    expect(await f.service.cancel(f.locator, f.cap)).toMatchObject({
      state: "unknown",
    });
    expect(f.calls).toEqual([0]);
    expect(f.facts()).toEqual({
      finalities: 1,
      deliveries: 0,
      aggregates: 0,
      settlements: 0,
    });
  });
  it("retries only private known persistence and fences stale authority before content writes", async () => {
    const f = fixture();
    f.failPersistence(true);
    const first = await f.service.execute(f.locator, f.cap);
    const handle = retryOf(first);
    f.failPersistence(false);
    expect(await f.service.retryPersistence(handle, f.cap)).toMatchObject({
      state: "progress",
      childOrdinal: 0,
    });
    expect(f.calls).toEqual([0]);
    await expect(
      f.service.retryPersistence({ ...handle }, f.cap),
    ).rejects.toThrow();
  });
  it("reconciles a private known response without restoring content after cancellation", async () => {
    const f = fixture();
    f.failPersistence(true);
    const first = await f.service.execute(f.locator, f.cap);
    const handle = retryOf(first);
    f.failPersistence(false);
    f.common().cancel_requested = true;
    await f.service.cancel(f.locator, f.cap);
    expect(await f.service.retryPersistence(handle, f.cap)).toMatchObject({
      state: "unknown",
    });
    expect(await f.service.reconcile(handle, f.cap)).toMatchObject({
      state: "settled",
      decision: "release",
    });
    expect(f.facts().deliveries).toBe(0);
    expect(f.calls).toEqual([0]);
  });
  it("does not send when runner authority disappears after acknowledged authorization", async () => {
    const f = fixture();
    f.afterAuthorization(() => vi.stubEnv("INTERNAL_JOB_SCOPES", ""));
    await f.service.execute(f.locator, f.cap);
    expect(f.calls).toHaveLength(0);
  });
  it("prevents concurrent sends while one acknowledged child is in flight", async () => {
    const f = fixture();
    let release: (response: Response) => void = () => {};
    let announce = () => {};
    const started = new Promise<void>((resolve) => {
      announce = resolve;
    });
    f.responses.set(0, () => {
      announce();
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });
    const first = f.service.execute(f.locator, f.cap);
    await started;
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "unknown",
    });
    expect(f.calls).toEqual([0]);
    release(new Response(JSON.stringify({ data: [ad] })));
    expect(await first).toMatchObject({ state: "progress", childOrdinal: 0 });
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "settled",
      decision: "capture",
    });
    expect(f.calls).toEqual([0, 1]);
  });
  it("fences an in-flight response after real cancellation and reconciles without content", async () => {
    const f = fixture();
    let release: (response: Response) => void = () => {};
    let announce = () => {};
    const started = new Promise<void>((resolve) => {
      announce = resolve;
    });
    f.responses.set(0, () => {
      announce();
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });
    const first = f.service.execute(f.locator, f.cap);
    await started;
    f.common().cancel_requested = true;
    await f.service.cancel(f.locator, f.cap);
    release(new Response(JSON.stringify({ data: [ad] })));
    const result = await first;
    expect(f.facts().deliveries).toBe(0);
    expect(f.calls).toEqual([0]);
    expect(await f.service.reconcile(retryOf(result), f.cap)).toMatchObject({
      state: "settled",
      decision: "release",
    });
    expect(f.facts().deliveries).toBe(0);
  });
  it.each(["version", "mapping", "archive", "member", "generation", "privacy"])(
    "rechecks %s before a subsequent planned child",
    async (kind) => {
      const f = fixture();
      await f.service.execute(f.locator, f.cap);
      if (kind === "version") f.targets[1].version = 2;
      if (kind === "mapping") f.targets[1].meta_page_id = "9999";
      if (kind === "archive") f.targets[1].archived_at = "2026-12-16";
      if (kind === "member") f.member(false);
      if (kind === "generation") f.common().current_generation = 2;
      if (kind === "privacy") f.config.privacyReady = false;
      await f.service.execute(f.locator, f.cap);
      expect(f.calls).toEqual([0]);
      expect(f.children()[1]?.dispatch_id).toBeNull();
      expect(f.facts().aggregates).toBe(0);
    },
  );
  it("does not spend acknowledged authority after configuration or budget changes", async () => {
    const f = fixture();
    f.afterAuthorization(() => {
      f.config.metaReady = false;
    });
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "not-dispatched",
    });
    expect(f.calls).toHaveLength(0);
    expect(f.children()[0]?.dispatch_id).not.toBeNull();
    const g = fixture();
    const controller = new AbortController();
    const service = createPilotCompetitorExecutionService({
      ...g.input,
      dispatchBudget: {
        signal: controller.signal,
        deadline: Date.now() + 10000,
      },
    });
    g.afterAuthorization(() => controller.abort());
    expect(await service.execute(g.locator, g.cap)).toMatchObject({
      state: "not-dispatched",
    });
    expect(g.calls).toHaveLength(0);
  });
  it("does not authorize when the invocation budget is already exhausted", async () => {
    const f = fixture();
    const service = createPilotCompetitorExecutionService({
      ...f.input,
      dispatchBudget: {
        signal: new AbortController().signal,
        deadline: Date.now() - 1,
      },
    });
    expect(await service.execute(f.locator, f.cap)).toMatchObject({
      state: "not-dispatched",
    });
    expect(f.calls).toHaveLength(0);
    expect(f.children().every((child) => !child.dispatch_id)).toBe(true);
  });
  it("leaves an invalid oversized provider family unknown without another request", async () => {
    const f = fixture(1);
    f.responses.set(0, {
      data: Array.from({ length: 101 }, (_, index) => ({
        ...ad,
        id: String(index),
      })),
    });
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "unknown",
    });
    await f.service.execute(f.locator, f.cap);
    expect(f.calls).toEqual([0]);
    expect(f.facts().finalities).toBe(0);
  });
  it("rolls back result writes if configuration changes during persistence, then retries exact bytes", async () => {
    const f = fixture(1);
    const persist =
      f.repository.persistResearchObservations.getMockImplementation();
    f.repository.persistResearchObservations.mockImplementationOnce(
      async (...args) => {
        if (!persist) throw Error("missing writer");
        const result = await persist(...args);
        f.config.privacyReady = false;
        return result;
      },
    );
    const first = await f.service.execute(f.locator, f.cap);
    expect(f.facts()).toEqual({
      finalities: 0,
      deliveries: 0,
      aggregates: 0,
      settlements: 0,
    });
    f.config.privacyReady = true;
    expect(
      await f.service.retryPersistence(retryOf(first), f.cap),
    ).toMatchObject({ state: "settled", decision: "capture" });
    expect(f.calls).toEqual([0]);
  });
  it("uses a committed aggregate after lost terminal acknowledgement without duplicate writes", async () => {
    const f = fixture(1);
    f.terminalAckLost();
    const first = await f.service.execute(f.locator, f.cap);
    expect(
      await f.service.retryPersistence(retryOf(first), f.cap),
    ).toMatchObject({ state: "settled", decision: "capture" });
    expect(f.facts()).toEqual({
      finalities: 1,
      deliveries: 1,
      aggregates: 1,
      settlements: 1,
    });
    expect(f.calls).toEqual([0]);
  });
  it("captures prior delivered findings when cancellation finalizes the remaining unsubmitted child", async () => {
    const f = fixture();
    await f.service.execute(f.locator, f.cap);
    f.common().cancel_requested = true;
    expect(await f.service.cancel(f.locator, f.cap)).toMatchObject({
      state: "settled",
      decision: "capture",
    });
    expect(f.calls).toEqual([0]);
    expect(f.common().state).toBe("cancelled");
  });
  it("rejects a forged private result handle and accepts no arbitrary provider outcome assertions", async () => {
    const f = fixture();
    await expect(
      f.service.reconcile(
        {} as Parameters<typeof f.service.reconcile>[0],
        f.cap,
      ),
    ).rejects.toThrow("competitor_execution_binding_invalid");
    expect(f.calls).toHaveLength(0);
  });
});
