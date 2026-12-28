import { describe, expect, it } from "vitest";
import { IntelligenceError } from "../domain/errors";
import { readCompetitorAds } from "../infrastructure/providers/meta-ad-library";
import type { ProviderResult } from "../infrastructure/providers/shared";
import {
  canonicalScope,
  type IntelligenceBillingPort,
  type ResearchCommand,
  type ResearchConfig,
  type ResearchType,
  validateResearchCommand,
} from "./research";
import {
  createResearchWorker,
  type IntelligenceInvalidationConsumer,
  type InvalidationEvent,
  type ResearchProviderPorts,
} from "./research-worker";

const tx = {} as never;

type Settlement = "settled" | "not_dispatched" | "unknown";
type Reservation = { settlement: Settlement; captures: string[] };
type Release = { reservationId: string; outcome: string };
type DiscoveryCall = { type: string; query: string | null; aborted: boolean };

type JobStatus =
  | "running"
  | "cancel_requested"
  | "membership_lost"
  | "inputs_edited"
  | "archived"
  | "config_changed";

type ResearchJob = {
  workspaceId: string;
  jobId: string;
  type: ResearchType;
  generation: number;
  scope: string;
  status: JobStatus;
  terminal: string[];
};

type RaceCause = {
  name: string;
  status: JobStatus;
  apply: (job: ResearchJob) => void;
};

const researchTypes: ResearchType[] = [
  "competitor_ads",
  "customer_sources",
  "trend_sources",
  "customer_analysis",
  "trends",
];

const commands: Record<ResearchType, ResearchCommand> = {
  competitor_ads: { type: "competitor_ads", competitorIds: ["competitor-1"] },
  customer_sources: { type: "customer_sources", query: "onboarding" },
  trend_sources: { type: "trend_sources", query: "market signals" },
  customer_analysis: { type: "customer_analysis" },
  trends: { type: "trends" },
};

const providerErrors: Record<ResearchType, string> = {
  competitor_ads: "meta_research_not_configured",
  customer_sources: "tavily_not_configured",
  trend_sources: "tavily_not_configured",
  customer_analysis: "analysis_provider_not_configured",
  trends: "analysis_provider_not_configured",
};

function providerFlag(type: ResearchType): keyof ResearchConfig {
  if (type === "competitor_ads") return "metaReady";
  if (type === "customer_analysis") return "analysisReady";
  if (type === "trends") return "analysisReady";
  return "tavilyReady";
}

function researchConfig(
  overrides: Partial<ResearchConfig> = {},
): ResearchConfig {
  return {
    metaReady: true,
    tavilyReady: true,
    analysisReady: true,
    workerReady: true,
    privacyReady: true,
    maxCompetitors: 10,
    ...overrides,
  };
}

function providerName(type: ResearchType) {
  if (type === "competitor_ads") return "meta_ad_library";
  if (type === "customer_analysis") return "analysis";
  if (type === "trends") return "analysis";
  return "tavily";
}

function providerResult(type: ResearchType): ProviderResult {
  return {
    provider: providerName(type),
    version: "test-version",
    outcome: "succeeded",
    observations: [
      {
        title: `${type} observation`,
        url: `https://example.com/${type}`,
        excerpt: "bounded excerpt",
        observedAt: null,
      },
    ],
  };
}

function captureIntelligenceError(run: () => unknown): IntelligenceError {
  try {
    run();
  } catch (error) {
    if (error instanceof IntelligenceError) return error;
    throw error;
  }
  throw new Error("expected_intelligence_error");
}

function diagnosticsOf(error: Error): string {
  const reason = error instanceof IntelligenceError ? error.reason : "";
  return `${error.message}|${error.name}|${reason}`;
}

function reasonOf(error: unknown): string {
  if (error instanceof IntelligenceError) return error.reason;
  return "provider_error";
}

/** Billing state with real ledger semantics: at most one charge per
 * reservation, no release after a charge, and the provider settlement as the
 * only source of reconciliation truth. */
function billingLedger() {
  const reservations = new Map<string, Reservation>();
  const releases: Release[] = [];
  const reconciliations: string[] = [];
  const events: string[] = [];
  function seed(reservationId: string, settlement: Settlement = "unknown") {
    reservations.set(reservationId, { settlement, captures: [] });
  }
  const port: IntelligenceBillingPort = {
    async reserve(_tx, input) {
      seed(input.jobId);
      events.push(`reserve:${input.jobId}`);
      return { reservationId: input.jobId, billable: true };
    },
    async capture(_tx, reservationId, usageReference) {
      const reservation = reservations.get(reservationId);
      if (!reservation) throw new Error("reservation_missing");
      if (reservation.captures.length) throw new Error("duplicate_charge");
      reservation.captures.push(usageReference);
      reservation.settlement = "settled";
      events.push(`capture:${reservationId}`);
    },
    async release(_tx, reservationId, outcome) {
      const reservation = reservations.get(reservationId);
      if (!reservation) throw new Error("reservation_missing");
      if (reservation.captures.length) throw new Error("charge_settled");
      if (releases.some((entry) => entry.reservationId === reservationId))
        return;
      releases.push({ reservationId, outcome });
      events.push(`release:${reservationId}`);
    },
    async reconcile(_tx, reservationId) {
      const reservation = reservations.get(reservationId);
      if (!reservation) throw new Error("reservation_missing");
      reconciliations.push(reservationId);
      if (reservation.settlement === "settled") return "settled";
      if (reservation.settlement === "not_dispatched") return "release_safe";
      return "unknown";
    },
  };
  return { port, reservations, releases, reconciliations, events, seed };
}

const competitorSnapshot = [{ id: "competitor-1", version: 3 }];

function researchJob(type: ResearchType): ResearchJob {
  return {
    workspaceId: "workspace-1",
    jobId: `job-${type}`,
    type,
    generation: 2,
    scope: canonicalScope(type, competitorSnapshot, commands[type].query),
    status: "running",
    terminal: [],
  };
}

/** Digest of an edited input set: another competitor and another query. */
function editedScope(job: ResearchJob) {
  return canonicalScope(
    job.type,
    [{ id: "competitor-2", version: 1 }],
    `${commands[job.type].query ?? ""} edited`,
  );
}

function deferred() {
  let release = () => {};
  const promise = new Promise<void>((done) => {
    release = () => done();
  });
  return { promise, release };
}

/** Persistence stage fenced on the job generation and input scope digest, the
 * same predicates the worker passes as `isCommitted`. */
function fencedCommit(job: ResearchJob, gate: Promise<void>) {
  return async () => {
    const attempt = { scope: job.scope, generation: job.generation };
    await gate;
    const current =
      job.status === "running" &&
      job.generation === attempt.generation &&
      job.scope === attempt.scope;
    if (!current) return { committed: false, scope: attempt.scope };
    job.terminal.push(attempt.scope);
    return { committed: true, scope: attempt.scope };
  };
}

const raceCauses: RaceCause[] = [
  {
    name: "cancellation",
    status: "cancel_requested",
    apply: (job) => {
      job.status = "cancel_requested";
      job.generation += 1;
    },
  },
  {
    name: "membership loss",
    status: "membership_lost",
    apply: (job) => {
      job.status = "membership_lost";
      job.generation += 1;
    },
  },
  {
    name: "an input edit",
    status: "inputs_edited",
    apply: (job) => {
      job.status = "inputs_edited";
      job.generation += 1;
      job.scope = editedScope(job);
    },
  },
  {
    name: "an archive",
    status: "archived",
    apply: (job) => {
      job.status = "archived";
      job.generation += 1;
    },
  },
  {
    name: "a configuration change",
    status: "config_changed",
    apply: (job) => {
      job.status = "config_changed";
      job.generation += 1;
    },
  },
];

function discoveryPort(job: ResearchJob) {
  const calls: DiscoveryCall[] = [];
  const providerUsage = `usage:${job.workspaceId}:${job.jobId}`;
  const port: ResearchProviderPorts = {
    async discover(input) {
      calls.push({
        type: input.type,
        query: input.query ?? null,
        aborted: input.signal.aborted,
      });
      return {
        results: [{ result: providerResult(job.type) }],
        providerUsage: { kind: "reported", references: [providerUsage] },
      };
    },
  };
  return { port, calls, providerUsage };
}

function reportedReferences(
  output: Awaited<ReturnType<ResearchProviderPorts["discover"]>>,
): string[] {
  if (output.providerUsage.kind === "reported")
    return [...output.providerUsage.references];
  return [];
}

const unusedConsumer: IntelligenceInvalidationConsumer = {
  async deliver() {
    throw new Error("unexpected_delivery");
  },
};

function workerFor(
  providerPorts: ResearchProviderPorts,
  ledger = billingLedger(),
  consumers: IntelligenceInvalidationConsumer = unusedConsumer,
) {
  return createResearchWorker<InvalidationEvent>({
    billing: ledger.port,
    consumers,
    providerPorts,
  });
}

function discoveryInput(type: ResearchType) {
  return {
    type,
    query: commands[type].query,
    competitors: [{ id: "competitor-1", version: 3, meta_page_id: "12345" }],
    signal: new AbortController().signal,
  };
}

describe("research admission per job type", () => {
  it.each(researchTypes)(
    "admits %s only while its provider configuration is current",
    (type) => {
      const command = commands[type];
      const config = researchConfig();
      expect(() => validateResearchCommand(command, config)).not.toThrow();

      const stale = researchConfig({ [providerFlag(type)]: false });
      expect(() => validateResearchCommand(command, stale)).toThrow(
        providerErrors[type],
      );

      const unstaffed = researchConfig({ workerReady: false });
      expect(() => validateResearchCommand(command, unstaffed)).toThrow(
        "durable_worker_not_configured",
      );
    },
  );

  it.each(researchTypes)("keeps %s failures content free", (type) => {
    const unstaffed = researchConfig({ workerReady: false });
    const error = captureIntelligenceError(() =>
      validateResearchCommand(commands[type], unstaffed),
    );
    const diagnostics = diagnosticsOf(error);
    expect(error.reason).toBe("durable_worker_not_configured");
    const content = [
      commands[type].query,
      ...(commands[type].competitorIds ?? []),
    ];
    for (const value of content) {
      if (value) expect(diagnostics).not.toContain(value);
    }
  });
});

describe.each(researchTypes)("research worker lifecycle: %s", (type) => {
  it("captures verified usage after the fenced commit", async () => {
    const ledger = billingLedger();
    const research = researchJob(type);
    ledger.seed(research.jobId);
    const discovery = discoveryPort(research);
    const worker = workerFor(discovery.port, ledger);

    const output = await worker.discover(discoveryInput(type));
    const gate = deferred();
    gate.release();
    const completion = await worker.captureAndCommit({
      tx,
      reservationId: research.jobId,
      usageReferences: reportedReferences(output),
      isCommitted: (saved) => saved.committed,
      commit: fencedCommit(research, gate.promise),
    });

    expect(completion).toEqual({ committed: true, scope: research.scope });
    expect(research.terminal).toEqual([research.scope]);
    const captures = ledger.reservations.get(research.jobId)?.captures;
    expect(captures).toEqual([discovery.providerUsage]);
    expect(ledger.events).toEqual([`capture:${research.jobId}`]);
    expect(discovery.calls).toEqual([
      { type, query: commands[type].query ?? null, aborted: false },
    ]);
  });

  it("never charges without verified usage", async () => {
    const ledger = billingLedger();
    const research = researchJob(type);
    ledger.seed(research.jobId);
    const worker = workerFor(discoveryPort(research).port, ledger);
    let committed = false;

    await expect(
      worker.captureAndCommit({
        tx,
        reservationId: research.jobId,
        usageReferences: [],
        isCommitted: (saved: { committed: boolean }) => saved.committed,
        async commit() {
          committed = true;
          return { committed: true, scope: research.scope };
        },
      }),
    ).rejects.toThrow("verified_usage_unavailable");

    expect(committed).toBe(false);
    expect(research.terminal).toEqual([]);
    expect(ledger.events).toEqual([]);
  });

  it.each(raceCauses)(
    "suppresses the write and charge when $name wins",
    async (race) => {
      const ledger = billingLedger();
      const research = researchJob(type);
      ledger.seed(research.jobId);
      const scopeBefore = research.scope;
      const discovery = discoveryPort(research);
      const worker = workerFor(discovery.port, ledger);
      const output = await worker.discover(discoveryInput(type));

      const gate = deferred();
      const completing = worker.captureAndCommit({
        tx,
        reservationId: research.jobId,
        usageReferences: reportedReferences(output),
        isCommitted: (saved) => saved.committed,
        commit: fencedCommit(research, gate.promise),
      });
      race.apply(research);
      gate.release();
      const completion = await completing;

      expect(completion).toEqual({ committed: false, scope: scopeBefore });
      expect(research.status).toBe(race.status);
      expect(research.terminal).toEqual([]);
      const captures = ledger.reservations.get(research.jobId)?.captures;
      expect(captures).toEqual([]);
      expect(ledger.releases).toEqual([]);
      expect(ledger.events).toEqual([]);
      if (race.status === "inputs_edited")
        expect(research.scope).not.toBe(scopeBefore);
    },
  );

  it("keeps unknown settlements uncharged", async () => {
    const ledger = billingLedger();
    const research = researchJob(type);
    ledger.seed(research.jobId, "unknown");
    const worker = workerFor(discoveryPort(research).port, ledger);
    const states: string[] = [];

    for (const attempt of [1, 2, 3])
      await worker.reconcileFailure({
        tx,
        reservationId: research.jobId,
        async markFailed(state) {
          states.push(`${attempt}:${state}`);
        },
      });

    expect(states).toEqual(["1:unknown", "2:unknown", "3:unknown"]);
    expect(ledger.reconciliations).toHaveLength(3);
    const captures = ledger.reservations.get(research.jobId)?.captures;
    expect(captures).toEqual([]);
    expect(ledger.releases).toEqual([]);
    expect(research.terminal).toEqual([]);
  });

  it("records settled dispatch without a second charge", async () => {
    const ledger = billingLedger();
    const research = researchJob(type);
    ledger.seed(research.jobId, "settled");
    const worker = workerFor(discoveryPort(research).port, ledger);
    const states: string[] = [];

    for (const attempt of [1, 2])
      await worker.reconcileFailure({
        tx,
        reservationId: research.jobId,
        async markFailed(state) {
          states.push(`${attempt}:${state}`);
        },
      });

    expect(states).toEqual(["1:settled", "2:settled"]);
    const captures = ledger.reservations.get(research.jobId)?.captures;
    expect(captures).toEqual([]);
    expect(ledger.releases).toEqual([]);
  });

  it("releases once when dispatch is proven absent", async () => {
    const ledger = billingLedger();
    const research = researchJob(type);
    ledger.seed(research.jobId, "not_dispatched");
    const worker = workerFor(discoveryPort(research).port, ledger);
    const states: string[] = [];

    await worker.reconcileFailure({
      tx,
      reservationId: research.jobId,
      async markFailed(state) {
        states.push(state);
      },
    });

    expect(states).toEqual(["released"]);
    const captures = ledger.reservations.get(research.jobId)?.captures;
    expect(captures).toEqual([]);
    expect(ledger.releases).toEqual([
      { reservationId: research.jobId, outcome: "verified_not_dispatched" },
    ]);
  });
});

describe("research worker without a billing adapter", () => {
  it("reports unknown instead of charging", async () => {
    const worker = createResearchWorker<InvalidationEvent>({
      billing: null,
      consumers: unusedConsumer,
      providerPorts: {
        async discover() {
          return { results: [], providerUsage: { kind: "not_reported" } };
        },
      },
    });
    const states: string[] = [];

    await worker.reconcileFailure({
      tx,
      reservationId: "reservation-1",
      async markFailed(state) {
        states.push(state);
      },
    });

    expect(states).toEqual(["unknown"]);
  });
});

/** Workspace-scoped invalidation backlog: polling and the applied generation
 * cursor stay per tenant, and delivery is refused without membership. */
function invalidationQueue() {
  const state = {
    memberships: new Set(["workspace-1"]),
    applied: new Map<string, number>(),
    pending: new Map<string, InvalidationEvent[]>(),
    delivered: [] as Array<{ workspaceId: string; generation: number }>,
    blockCursorAdvance: false,
  };
  function event(
    workspaceId: string,
    generation: number,
    eventType: "corrected" | "redacted" = "corrected",
    destination = "planning",
  ): InvalidationEvent {
    return {
      id: `event-${workspaceId}-${generation}`,
      workspaceId,
      generation,
      eventType,
      evidenceId: `evidence-${workspaceId}`,
      insightId: null,
      destination,
    };
  }
  function enqueue(...events: InvalidationEvent[]) {
    for (const queued of events)
      state.pending.set(queued.workspaceId, [
        ...(state.pending.get(queued.workspaceId) ?? []),
        queued,
      ]);
  }
  function poll(workspaceId: string) {
    return [...(state.pending.get(workspaceId) ?? [])];
  }
  const consumer: IntelligenceInvalidationConsumer = {
    async deliver(_tx, queued) {
      if (!state.memberships.has(queued.workspaceId))
        throw new IntelligenceError("conflict", "consumer_revoked");
      const cursor = state.applied.get(queued.workspaceId) ?? 0;
      if (state.blockCursorAdvance || queued.generation <= cursor)
        return {
          receiptId: `receipt-${queued.workspaceId}-${cursor}`,
          appliedGeneration: cursor,
        };
      state.applied.set(queued.workspaceId, queued.generation);
      state.delivered.push({
        workspaceId: queued.workspaceId,
        generation: queued.generation,
      });
      state.pending.set(
        queued.workspaceId,
        poll(queued.workspaceId).filter((entry) => entry.id !== queued.id),
      );
      return {
        receiptId: `receipt-${queued.workspaceId}-${queued.generation}`,
        appliedGeneration: queued.generation,
      };
    },
  };
  return { state, event, enqueue, poll, consumer };
}

function workerWith(consumers: IntelligenceInvalidationConsumer) {
  return workerFor(
    {
      async discover() {
        return { results: [], providerUsage: { kind: "not_reported" } };
      },
    },
    billingLedger(),
    consumers,
  );
}

describe("invalidation polling, tenant and cursor checks", () => {
  it("polls one tenant and advances the cursor", async () => {
    const queue = invalidationQueue();
    queue.state.memberships.add("workspace-2");
    queue.enqueue(
      queue.event("workspace-1", 2),
      queue.event("workspace-1", 3),
      queue.event("workspace-2", 4),
    );
    const worker = workerWith(queue.consumer);
    const acks: string[] = [];

    for (const queued of queue.poll("workspace-1"))
      await worker.deliverAndAcknowledge({
        tx,
        event: queued,
        async acknowledge(receipt) {
          acks.push(`${receipt.receiptId}@${receipt.appliedGeneration}`);
          return true;
        },
      });

    expect(acks).toEqual([
      "receipt-workspace-1-2@2",
      "receipt-workspace-1-3@3",
    ]);
    expect(queue.state.applied.get("workspace-1")).toBe(3);
    expect(queue.state.delivered).toEqual([
      { workspaceId: "workspace-1", generation: 2 },
      { workspaceId: "workspace-1", generation: 3 },
    ]);
    expect(queue.poll("workspace-1")).toEqual([]);
    const foreign = queue.poll("workspace-2");
    expect(foreign.map((queued) => queued.generation)).toEqual([4]);
    expect(queue.state.applied.has("workspace-2")).toBe(false);
  });

  it("refuses delivery for an unserved tenant", async () => {
    const queue = invalidationQueue();
    queue.enqueue(queue.event("workspace-2", 2));
    const worker = workerWith(queue.consumer);
    const acks: string[] = [];

    await expect(
      worker.deliverAndAcknowledge({
        tx,
        event: queue.poll("workspace-2")[0],
        async acknowledge(receipt) {
          acks.push(receipt.receiptId);
          return true;
        },
      }),
    ).rejects.toThrow("consumer_revoked");

    expect(acks).toEqual([]);
    expect(queue.state.delivered).toEqual([]);
    const pending = queue.poll("workspace-2");
    expect(pending.map((queued) => queued.generation)).toEqual([2]);
  });

  it("does not acknowledge behind the applied cursor", async () => {
    const queue = invalidationQueue();
    queue.state.applied.set("workspace-1", 1);
    queue.state.blockCursorAdvance = true;
    queue.enqueue(queue.event("workspace-1", 5));
    const worker = workerWith(queue.consumer);
    const acks: string[] = [];

    await expect(
      worker.deliverAndAcknowledge({
        tx,
        event: queue.poll("workspace-1")[0],
        async acknowledge(receipt) {
          acks.push(receipt.receiptId);
          return true;
        },
      }),
    ).rejects.toThrow("invalidation_receipt_invalid");

    expect(acks).toEqual([]);
    expect(queue.state.delivered).toEqual([]);
    const pending = queue.poll("workspace-1");
    expect(pending.map((queued) => queued.generation)).toEqual([5]);
  });

  it("does not acknowledge before the consumer succeeds", async () => {
    const queue = invalidationQueue();
    queue.enqueue(queue.event("workspace-1", 2));
    const worker = workerWith({
      async deliver() {
        throw new IntelligenceError("unavailable", "delivery_offline");
      },
    });
    const acks: string[] = [];

    await expect(
      worker.deliverAndAcknowledge({
        tx,
        event: queue.poll("workspace-1")[0],
        async acknowledge(receipt) {
          acks.push(receipt.receiptId);
          return true;
        },
      }),
    ).rejects.toThrow("delivery_offline");

    expect(acks).toEqual([]);
    const pending = queue.poll("workspace-1");
    expect(pending.map((queued) => queued.generation)).toEqual([2]);
  });
});

const metaConfig = {
  accessToken: "test-only",
  apiVersion: "v20.0",
  rightsConfirmed: true,
  countries: ["DE"],
  timeoutMs: 1_000,
};

describe("provider result safety and safe diagnostics", () => {
  it("keeps a safe snapshot link and trims the excerpt", async () => {
    const result = await readCompetitorAds("12345", {
      ...metaConfig,
      async fetch() {
        return Response.json({
          data: [
            {
              id: "ad-1",
              ad_snapshot_url: "https://example.com/ads/render_ad?id=99",
              ad_creative_bodies: ["  Bounded copy  "],
            },
          ],
        });
      },
    });

    expect(result.observations).toEqual([
      {
        title: "Meta Ad Library observation",
        url: "https://example.com/ads/render_ad?id=99",
        excerpt: "Bounded copy",
        externalId: "ad-1",
        observedAt: null,
      },
    ]);
  });

  it.each([
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html;base64,PHNjcmlwdD4=",
    "https://user:snapshot-secret@example.com/ad",
  ])("rejects an unsafe snapshot link: %s", async (link) => {
    const calls: string[] = [];
    const failure = await readCompetitorAds("12345", {
      ...metaConfig,
      async fetch(input) {
        calls.push(String(input));
        return Response.json({
          data: [{ id: "ad-1", ad_snapshot_url: link }],
        });
      },
    }).catch((error: unknown) => error);

    const reason = reasonOf(failure);
    expect(reason).toBe("provider_invalid_url");

    const diagnostics = diagnosticsOf(failure as Error);
    expect(diagnostics).not.toContain("snapshot-secret");
    expect(diagnostics).not.toContain("javascript");
    expect(diagnostics).not.toContain("/etc/passwd");
    expect(diagnostics).not.toContain("base64");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("graph.facebook.com");
  });

  it("counts failures by safe reason without content", async () => {
    const secret = "customer-secret-copy";
    const counters = new Map<string, number>();
    const diagnostics: string[] = [];
    function invalidJson() {
      return new Response(`{"data":[${secret}]}`);
    }
    function invalidSchema() {
      return Response.json({
        data: [
          {
            id: "ad-1",
            ad_snapshot_url: "https://example.com/ad",
            ad_creative_bodies: [secret],
          },
        ],
        paging: { next: 7 },
      });
    }
    function unsafeLink() {
      return Response.json({
        data: [
          { id: "ad-1", ad_snapshot_url: `https://u:${secret}@example.com` },
        ],
      });
    }
    const responses = [invalidJson, invalidSchema, unsafeLink];

    for (const respond of responses)
      await readCompetitorAds("12345", {
        ...metaConfig,
        async fetch() {
          return respond();
        },
      }).catch((error: unknown) => {
        const reason = reasonOf(error);
        counters.set(reason, (counters.get(reason) ?? 0) + 1);
        if (error instanceof Error) diagnostics.push(diagnosticsOf(error));
      });

    expect([...counters.entries()].sort()).toEqual([
      ["meta_invalid_response", 1],
      ["provider_invalid_json", 1],
      ["provider_invalid_url", 1],
    ]);
    expect(JSON.stringify([...counters])).not.toContain(secret);
    expect(diagnostics.join("|")).not.toContain(secret);
  });
});
