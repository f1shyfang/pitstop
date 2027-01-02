import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { IntelligenceError } from "../domain/errors";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "../infrastructure/drizzle-repository";
import { readCompetitorAds } from "../infrastructure/providers/meta-ad-library";
import type { ProviderResult } from "../infrastructure/providers/shared";
import { commitResearchTerminal } from "../infrastructure/research-terminal";
import { createIntelligenceHandlers } from "../presentation/handlers";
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

function researchJob(type: ResearchType) {
  return { workspaceId: "workspace-1", jobId: `job-${type}`, type };
}
function discoveryPort(job: {
  workspaceId: string;
  jobId: string;
  type: ResearchType;
}) {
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
        results: [
          {
            result: providerResult(job.type),
            ...(job.type === "competitor_ads"
              ? {
                  target: {
                    id: input.competitors[0].id,
                    version: input.competitors[0].version,
                  },
                }
              : {}),
          },
        ],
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

function discoveryInput(type: ResearchType, competitor = "competitor-1") {
  return {
    type,
    query: commands[type].query,
    competitors:
      type === "competitor_ads"
        ? [{ id: competitor, version: 1, meta_page_id: "12345" }]
        : [],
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

    const completion = await worker.captureAndCommit({
      tx,
      reservationId: research.jobId,
      usageReferences: reportedReferences(output),
      isCommitted: (saved: { committed: boolean }) => saved.committed,
      async commit() {
        ledger.events.push("commit");
        return { committed: true };
      },
    });

    expect(completion).toEqual({ committed: true });
    const captures = ledger.reservations.get(research.jobId)?.captures;
    expect(captures).toEqual([discovery.providerUsage]);
    expect(ledger.events).toEqual(["commit", `capture:${research.jobId}`]);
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
          return { committed: true };
        },
      }),
    ).rejects.toThrow("verified_usage_unavailable");

    expect(committed).toBe(false);
    expect(ledger.events).toEqual([]);
  });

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

// Exercise the production terminal transaction and poll handlers against the
// legacy job schema. The empty Pilot joins support reads, not Pilot settlement.
describe("research completion and polling", () => {
  const client = new PGlite();
  const db = drizzle(client);
  const repository = new IntelligenceRepository((_workspace, run) =>
    db.transaction((tx) => run(tx as unknown as AppTxExecutor)),
  );

  beforeAll(async () => {
    vi.stubEnv("INTERNAL_JOB_TOKEN", "isolated-intelligence-worker-test-token");
    vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
    vi.stubEnv(
      "INTELLIGENCE_ERASURE_HMAC_KEYRING",
      JSON.stringify({
        active: Buffer.alloc(32, 21).toString("base64url"),
        retained: [],
      }),
    );
    for (const migration of [
      "0000_create_users",
      "0001_sudden_salo",
      "0002_identity_foundation",
      "0004_intelligence",
      "0047_intelligence_erasure_suppression",
    ]) {
      await client.exec(await readFile(`drizzle/${migration}.sql`, "utf8"));
    }
    await client.exec(`
      ALTER TABLE intelligence_research_jobs ADD COLUMN accounting_protocol text NOT NULL DEFAULT 'legacy';
      ALTER TABLE intelligence_evidence_revisions ADD COLUMN source_class text;
      CREATE TABLE intelligence_pilot_research_operations (
        workspace_id uuid, job_id uuid, protocol text, cancel_requested_at timestamptz
      );
      CREATE TABLE intelligence_research_deliveries (
        workspace_id uuid, job_id uuid, batch_id uuid, target_type text, target_id uuid,
        target_version integer, evidence_id uuid, revision integer, delivered_at timestamptz,
        delivery_id uuid, usability_protocol text
      );
    `);
  }, 30000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });
  afterEach(() => vi.restoreAllMocks());

  async function seed(type: ResearchType) {
    const workspaceId = randomUUID(),
      jobId = randomUUID(),
      requestedBy = randomUUID(),
      competitor = randomUUID();
    const execution = {
      workspaceId,
      jobId,
      requestedBy,
      type,
      provider: providerName(type),
      reservationId: jobId,
      attempt: 1,
      fencingToken: randomUUID(),
    };
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`INSERT INTO users (id,email) VALUES (${requestedBy},${`${requestedBy}@example.test`})`,
      );
      await tx.execute(
        sql`INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES (${workspaceId},'Research',${requestedBy})`,
      );
      await tx.execute(
        sql`INSERT INTO identity_memberships (workspace_id,user_id) VALUES (${workspaceId},${requestedBy})`,
      );
      await tx.execute(
        sql`INSERT INTO intelligence_competitors (workspace_id,id,name) VALUES (${workspaceId},${competitor},'Original')`,
      );
      const snapshots =
        type === "competitor_ads" ? [{ id: competitor, version: 1 }] : [];
      await repository.queueResearchJob(tx as unknown as AppTxExecutor, {
        ...execution,
        id: jobId,
        configRevision: "original",
        generation: 1,
        snapshots,
        scopeHash: canonicalScope(type, snapshots, commands[type].query),
        query: commands[type].query,
      });
      await tx.execute(sql`UPDATE intelligence_research_jobs SET state='running',started_at=now(),attempt=1,
        fencing_token=${execution.fencingToken},lease_until=now()+interval '1 minute'
        WHERE workspace_id=${workspaceId} AND id=${jobId}`);
    });
    return { execution, competitor };
  }

  function handlers(userId: string) {
    const actor = {
      userId,
      clerkUserId: "test",
      sessionId: "session",
    } as Actor;
    return createIntelligenceHandlers({
      repository,
      requireActor: async () => actor,
      withWorkspace: (_actor, workspaceId, required, run) =>
        db.transaction(async (tx) => {
          const context = await requireWorkspaceInTransaction(
            tx as unknown as AppTx,
            actor,
            workspaceId,
            required,
          );
          return run(
            { ...context, userId },
            tx as unknown as AppTxExecutor,
            context,
          );
        }),
      config: { ...researchConfig(), billingReady: true },
      queueJob: repository.queueResearchJob.bind(repository),
      appendAudit: vi.fn(),
      guardMutation: vi.fn(),
      idempotencySecret: "test-history-key",
    });
  }

  it("rejects polling without membership and scopes both job lists and individual reads", async () => {
    const { execution: a } = await seed("customer_sources");
    const { execution: b } = await seed("customer_sources");
    const api = handlers(a.requestedBy);
    const request = new Request("https://example.test/research");
    const list = vi.spyOn(repository, "listResearchJobs");
    const read = vi.spyOn(repository, "readResearchJob");
    expect((await api.research(request, b.workspaceId)).status).toBe(404);
    expect((await api.research(request, b.workspaceId, b.jobId)).status).toBe(
      404,
    );
    expect(list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    const own = await api.research(request, a.workspaceId);
    expect((await own.json()).data).toMatchObject([{ id: a.jobId }]);
    expect((await api.research(request, a.workspaceId, b.jobId)).status).toBe(
      404,
    );
    const detail = await api.research(request, a.workspaceId, a.jobId);
    expect((await detail.json()).data).toMatchObject({
      id: a.jobId,
      state: "running",
    });
  });

  it("checks the cursor's tenant and actor before reading the next insight page", async () => {
    const { execution: a } = await seed("trends");
    const { execution: b } = await seed("trends");
    // Both actors are authorized for both workspaces, so the cursor itself
    // must prevent crossing the boundary.
    await db.execute(sql`INSERT INTO identity_memberships (workspace_id,user_id)
      VALUES (${a.workspaceId},${b.requestedBy}),(${b.workspaceId},${a.requestedBy})`);
    const row = { id: randomUUID(), cursorTime: "2026-12-16T01:02:03.123456Z" };
    const pages = vi
      .spyOn(repository, "listInsightHistory")
      .mockResolvedValueOnce([row, { ...row, id: randomUUID() }])
      .mockResolvedValue([]);
    const url = new URL("https://example.test/insights?view=trend&limit=1");
    const api = handlers(a.requestedBy);
    const first = await api.insights(new Request(url), a.workspaceId);
    const cursor = (await first.json()).data.nextCursor;
    expect(cursor).toEqual(expect.any(String));
    url.searchParams.set("cursor", cursor);
    expect((await api.insights(new Request(url), b.workspaceId)).status).toBe(
      422,
    );
    expect(
      (await handlers(b.requestedBy).insights(new Request(url), a.workspaceId))
        .status,
    ).toBe(422);
    expect(pages).toHaveBeenCalledTimes(1);
    expect((await api.insights(new Request(url), a.workspaceId)).status).toBe(
      200,
    );
    expect(pages.mock.calls[1][2].cursor).toEqual({
      id: row.id,
      t: row.cursorTime,
    });
  });

  it.each(["competitor_ads", "customer_sources", "trend_sources"] as const)(
    "persists %s observations once for a current claim and refuses replay",
    async (type) => {
      const { execution, competitor } = await seed(type);
      const { results } = await discoveryPort(execution).port.discover(
        discoveryInput(type, competitor),
      );
      const audit = vi.fn();
      const complete = () =>
        db.transaction((transaction) =>
          commitResearchTerminal({
            capability: serviceCapabilityForCli("intelligence.jobs.run"),
            tx: transaction as unknown as AppTxExecutor,
            repository,
            execution,
            currentConfigRevision: () => "original",
            results,
            digestSecret: "test-digest",
            audit,
          }),
        );
      expect(await complete()).toEqual({
        committed: true,
        outcome: "succeeded",
      });
      expect(await complete()).toEqual({ committed: false });
      expect(audit).toHaveBeenCalledTimes(1);
      const batches = await db.execute(
        sql`SELECT outcome,returned_count,inserted_count FROM intelligence_research_batches WHERE workspace_id=${execution.workspaceId} AND job_id=${execution.jobId}`,
      );
      expect(batches.rows).toEqual([
        { outcome: "succeeded", returned_count: 1, inserted_count: 1 },
      ]);
    },
  );

  describe.each(researchTypes)("%s completion", (type) => {
    it.each([
      ["cancel", "user_cancelled"],
      ["membership loss", "initiator_revoked"],
      ["edit", "inputs_changed"],
      ["archive", "inputs_changed"],
      ["configuration", "config_changed"],
      ["generation", "inputs_changed"],
    ] as const)("discards provider output after %s", async (change, reason) => {
      const { execution, competitor } = await seed(type);
      const { workspaceId, requestedBy, jobId } = execution;
      const ledger = billingLedger();
      ledger.seed(jobId);
      const discovery = discoveryPort(execution);
      const worker = workerFor(discovery.port, ledger);
      const audit = vi.fn();
      const persist = vi.spyOn(repository, "persistResearchObservations");
      // Suspend the provider result outside the database transaction. The
      // intervening change commits before the worker takes its terminal lock.
      const reply =
        Promise.withResolvers<
          Awaited<ReturnType<ResearchProviderPorts["discover"]>>
        >();
      let config = "original";
      const completing = reply.promise.then((output) =>
        db.transaction((transaction) => {
          const tx = transaction as unknown as AppTxExecutor;
          return worker.captureAndCommit({
            tx,
            reservationId: jobId,
            usageReferences: reportedReferences(output),
            isCommitted: (saved) =>
              saved.outcome === "succeeded" || saved.outcome === "partial",
            commit: () =>
              commitResearchTerminal({
                capability: serviceCapabilityForCli("intelligence.jobs.run"),
                tx,
                repository,
                execution,
                currentConfigRevision: () => config,
                results: output.results,
                digestSecret: "test-digest",
                audit,
              }),
          });
        }),
      );
      const output = await worker.discover(discoveryInput(type, competitor));
      if (change === "configuration") config = "new";
      else if (change === "cancel")
        await db.transaction((transaction) => {
          const tx = transaction as unknown as AppTxExecutor;
          return repository.cancelResearchJob(tx, workspaceId, jobId);
        });
      else if (change === "membership loss") {
        const replacement = randomUUID();
        await db.transaction(async (tx) => {
          await tx.execute(
            sql`INSERT INTO users (id,email) VALUES (${replacement},${`${replacement}@example.test`})`,
          );
          await tx.execute(
            sql`INSERT INTO identity_memberships (workspace_id,user_id) VALUES (${workspaceId},${replacement})`,
          );
          await tx.execute(
            sql`UPDATE identity_workspaces SET owner_user_id=${replacement} WHERE id=${workspaceId}`,
          );
          await tx.execute(
            sql`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${requestedBy}`,
          );
        });
      } else if (change === "generation") {
        await db.execute(
          sql`UPDATE intelligence_workspace_state SET generation=generation+1 WHERE workspace_id=${workspaceId}`,
        );
      } else {
        await db.transaction(async (tx) => {
          if (change === "edit")
            await tx.execute(
              sql`UPDATE intelligence_competitors SET name='Edited',version=version+1 WHERE id=${competitor}`,
            );
          else
            await tx.execute(
              sql`UPDATE intelligence_competitors SET archived_at=now() WHERE id=${competitor}`,
            );
          // Non-ad jobs track the workspace generation instead of a target
          // version. Keep it unchanged for ads to isolate the target guard.
          if (type !== "competitor_ads")
            await tx.execute(
              sql`UPDATE intelligence_workspace_state SET generation=generation+1 WHERE workspace_id=${workspaceId}`,
            );
        });
      }
      reply.resolve(output);
      expect(await completing).toEqual(
        change === "cancel"
          ? { committed: false }
          : { committed: true, outcome: "cancelled" },
      );
      expect(
        await repository.researchStatus(
          db as unknown as AppTxExecutor,
          workspaceId,
          jobId,
        ),
      ).toMatchObject({
        state: "cancelled",
        safe_reason: reason,
        billing_state: "unknown",
      });
      expect(persist).not.toHaveBeenCalled();
      const batches = await db.execute(
        sql`SELECT id FROM intelligence_research_batches WHERE workspace_id=${workspaceId} AND job_id=${jobId}`,
      );
      expect(batches.rows).toHaveLength(0);
      expect(audit).toHaveBeenCalledTimes(change === "cancel" ? 0 : 1);
      expect(ledger.events).toEqual([]);
      expect(ledger.releases).toEqual([]);
    });
  });
});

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

describe("Planning invalidation receipts", () => {
  const event: InvalidationEvent = {
    id: "event",
    workspaceId: "workspace",
    generation: 8,
    eventType: "redacted",
    evidenceId: "evidence",
    insightId: null,
    destination: "planning",
  };
  it.each([8, 9])(
    "acknowledges generation %i after delivery",
    async (appliedGeneration) => {
      const receipt = { receiptId: "planning", appliedGeneration };
      const deliver = vi.fn(async () => receipt);
      const acknowledge = vi.fn(async () => true);
      expect(
        await workerWith({ deliver }).deliverAndAcknowledge({
          tx,
          event,
          acknowledge,
        }),
      ).toBe(true);
      expect(deliver).toHaveBeenCalledWith(tx, event);
      expect(acknowledge).toHaveBeenCalledWith(receipt);
      expect(deliver).toHaveBeenCalledBefore(acknowledge);
    },
  );
  it("refuses a receipt behind the event cursor", async () => {
    const acknowledge = vi.fn();
    const worker = workerWith({
      async deliver() {
        return { receiptId: "planning", appliedGeneration: 7 };
      },
    });
    await expect(
      worker.deliverAndAcknowledge({ tx, event, acknowledge }),
    ).rejects.toThrow("invalidation_receipt_invalid");
    expect(acknowledge).not.toHaveBeenCalled();
  });
  it("keeps delivery failures unacknowledged", async () => {
    const acknowledge = vi.fn();
    const worker = workerWith({
      async deliver() {
        throw new IntelligenceError("unavailable", "delivery_offline");
      },
    });
    await expect(
      worker.deliverAndAcknowledge({ tx, event, acknowledge }),
    ).rejects.toThrow("delivery_offline");
    expect(acknowledge).not.toHaveBeenCalled();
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
