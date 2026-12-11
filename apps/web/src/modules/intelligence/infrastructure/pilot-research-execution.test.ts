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
import { sourceResearchDigests } from "../application/pilot-research-plan";
import type { IntelligenceRepository } from "./drizzle-repository";
import {
  createPilotResearchExecutionService,
  type PilotResearchResultHandle,
} from "./pilot-research-execution";

const audit = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/audit", () => ({
  appendAudit: audit,
  registerAuditActions: vi.fn(),
}));
const dialect = new PgDialect();
const keyring = parseResearchKeyring(
  JSON.stringify({
    active: Buffer.alloc(32, 7).toString("base64url"),
    retained: [],
  }),
);
const query = "A controlled source query";
const digests = sourceResearchDigests(
  "customer_sources",
  query,
  keyring.active,
);
beforeEach(() => {
  vi.stubEnv("INTERNAL_JOB_TOKEN", "test-only".padEnd(64, "x"));
  vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
  audit.mockReset();
});
afterEach(() => vi.unstubAllEnvs());
function fixture(
  options: {
    ackLost?: boolean;
    terminalAckLost?: boolean;
    disableAfterAuthorization?: boolean;
    response?: unknown;
    fetchError?: boolean;
    persistFailure?: boolean;
  } = {},
) {
  const locator = { workspaceId: randomUUID(), jobId: randomUUID() },
    reservation = randomUUID();
  const initial = {
    workspace_id: locator.workspaceId,
    job_id: locator.jobId,
    reservation_id: reservation,
    requested_by: randomUUID(),
    type: "customer_sources",
    provider: "tavily",
    accounting_protocol: "pilot_research_v1",
    generation: 1,
    current_generation: 1,
    config_revision: "c".repeat(64),
    input_refs: [{ query }],
    state: "queued",
    attempt: 0,
    fencing_token: null as string | null,
    lease_live: true,
    final_revision_id: null as string | null,
    producer_version: "1",
    reconciliation_epoch: "0",
    cancel_requested: false,
    grant_active: true,
    owner_current: true,
    child_ordinal: 0,
    adapter_protocol: "tavily-source/v1",
    target_kind: "source",
    query_digest: digests.queryDigest,
    request_digest: digests.requestDigest,
    digest_key_id: keyring.active.id,
    dispatch_id: null as string | null,
    execution_fence: null as string | null,
  };
  let row = { ...initial },
    depth = 0,
    authorizedCommitted = false,
    finalities = 0,
    deliveries = 0,
    associations = 0,
    settlements = 0;
  let terminalAcknowledgementLost = false;
  let failPersistence = options.persistFailure ?? false,
    member = true;
  const trace: string[] = [];
  const tx = {
    execute: vi.fn(async (q: SQL) => {
      const { sql, params } = dialect.sqlToQuery(q);
      const text = sql.replace(/\s+/g, " ").trim();
      trace.push(text);
      if (text.startsWith("SELECT reservation_id"))
        return [{ reservation_id: reservation }];
      if (text.startsWith("SELECT j.workspace_id")) return [{ ...row }];
      if (text.startsWith("SELECT user_id"))
        return member ? [{ user_id: row.requested_by }] : [];
      if (text.includes("SET state='running'")) {
        row.state = "running";
        row.attempt = 1;
        row.fencing_token = String(params[0]);
        return [];
      }
      if (text.startsWith("INSERT INTO intelligence_research_authorizations")) {
        row.dispatch_id = String(params[0]);
        row.execution_fence = row.fencing_token;
        return [];
      }
      if (text.startsWith("INSERT INTO intelligence_research_deliveries")) {
        deliveries = associations;
        return [];
      }
      if (text.includes("SET reconciliation_epoch=")) {
        row.reconciliation_epoch = String(Number(row.reconciliation_epoch) + 1);
        return [{ reconciliation_epoch: row.reconciliation_epoch }];
      }
      if (
        text.startsWith("SELECT reconciliation_lease_until") ||
        text.startsWith("SELECT execution_lease_until")
      )
        return [{ live: true }];
      if (
        text.startsWith("SELECT intelligence_research_finality_hash") ||
        text.startsWith("SELECT intelligence_research_aggregate_hash")
      )
        return [{ hash: "a".repeat(64) }];
      if (text.startsWith("INSERT INTO intelligence_research_finalities")) {
        finalities++;
        return [];
      }
      if (text.startsWith("SELECT count(*)")) return [{ count: deliveries }];
      if (text.startsWith("INSERT INTO intelligence_research_aggregates"))
        return [];
      if (text.includes("SET final_revision_id=")) {
        row.final_revision_id = String(params[0]);
        return [];
      }
      if (text.includes("SET cancel_requested_at=")) {
        row.cancel_requested = true;
        return [];
      }
      if (text.startsWith("UPDATE intelligence_research_jobs SET state=")) {
        row.state = String(params[0]);
        return [];
      }
      throw new Error(`Unmodeled controlled query: ${text}`);
    }),
  } as unknown as AppTx;
  const db = {
    transaction: async (run: (tx: AppTx) => Promise<unknown>) => {
      const before = {
        row: { ...row },
        finalities,
        deliveries,
        associations,
        settlements,
      };
      depth++;
      let result: unknown;
      try {
        result = await run(tx);
      } catch (error) {
        row = before.row;
        ({ finalities, deliveries, associations, settlements } = before);
        throw error;
      } finally {
        depth--;
      }
      if (row.dispatch_id && !authorizedCommitted) {
        authorizedCommitted = true;
        if (options.disableAfterAuthorization)
          vi.stubEnv("INTERNAL_JOB_SCOPES", "");
        if (options.ackLost) throw new Error("lost commit acknowledgement");
      }
      if (
        row.final_revision_id &&
        options.terminalAckLost &&
        !terminalAcknowledgementLost
      ) {
        terminalAcknowledgementLost = true;
        throw new Error("lost terminal COMMIT acknowledgement");
      }
      return result;
    },
  } as AppDb;
  const ports = {
    withTerminalInTransaction: async (
      actualTx: AppTx,
      _cap: ServiceCapability,
      binding: { reservationId: string; producerOperationId: string },
      run: (scope: unknown) => Promise<unknown>,
    ) => {
      expect(actualTx).toBe(tx);
      expect(binding).toEqual({
        reservationId: reservation,
        producerOperationId: locator.jobId,
      });
      trace.push("original-billing-prefix");
      return run({
        settleInTransaction: async () => {
          expect(row.final_revision_id).not.toBeNull();
          expect(finalities).toBe(1);
          settlements++;
          return { state: deliveries ? "captured" : "released" };
        },
      });
    },
  } as unknown as PilotResearchPorts;
  const repository = {
    // This unit fixture isolates the existing admission/terminal protocol. The
    // dedicated erasure adapter and canonical native suite own suppression proof.
    requireContentAvailable: vi.fn(async () => {}),
    lockWorkspace: vi.fn(async () => {
      expect(trace).toContain("original-billing-prefix");
    }),
    persistResearchObservations: vi.fn(async (_tx, request) => {
      if (failPersistence) throw new Error("controlled persistence failure");
      associations = request.results[0].result.observations.length;
      return {
        batchId: randomUUID(),
        inserted: associations,
        observations: associations,
        partial: false,
        truncated: false,
        requestId: null,
      };
    }),
  } satisfies Pick<
    IntelligenceRepository,
    "lockWorkspace" | "persistResearchObservations" | "requireContentAvailable"
  >;
  const readConfiguration = vi.fn(() => ({
    config: {
      metaReady: false,
      tavilyReady: true,
      analysisReady: false,
      workerReady: true,
      privacyReady: true,
      maxCompetitors: 10,
    },
    revision: "c".repeat(64),
    keyring,
  }));
  const fetch = vi.fn(
    async (_url: RequestInfo | URL, request?: RequestInit) => {
      expect(depth).toBe(0);
      expect(authorizedCommitted).toBe(true);
      expect(row.dispatch_id).not.toBeNull();
      expect(request?.method).toBe("POST");
      expect(request?.redirect).toBe("error");
      if (options.fetchError)
        throw new Error("timeout after possible provider effect");
      return new Response(
        JSON.stringify(
          options.response ?? {
            results: [
              {
                title: "Source",
                url: "https://example.com/source",
                content: "usable controlled text",
              },
            ],
          },
        ),
      );
    },
  );
  const service = createPilotResearchExecutionService({
    db,
    ports,
    repository,
    readConfiguration,
    tavily: { apiKey: "synthetic-not-a-real-key", fetch },
    digestSecret: "controlled-dedup-secret",
  });
  return {
    service,
    locator,
    fetch,
    repository,
    readConfiguration,
    tx,
    trace,
    cap: serviceCapabilityForCli("intelligence.jobs.run"),
    get row() {
      return row;
    },
    get finalities() {
      return finalities;
    },
    get deliveries() {
      return deliveries;
    },
    get settlements() {
      return settlements;
    },
    get depth() {
      return depth;
    },
    allowPersistence: () => {
      failPersistence = false;
    },
    removeMember: () => {
      member = false;
    },
  };
}
describe("source-only pilot execution (controlled database, real capability and Tavily parser)", () => {
  it("acknowledges durable authorization before its sole HTTP outside any transaction", async () => {
    const f = fixture();
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "settled",
      decision: "capture",
    });
    expect(f.fetch).toHaveBeenCalledTimes(1);
    expect(f.deliveries).toBe(1);
    expect(f.settlements).toBe(1);
    expect(audit).toHaveBeenCalledTimes(1);
    await f.service.execute(f.locator, f.cap);
    expect(f.fetch).toHaveBeenCalledTimes(1);
  });
  it("lost authorization COMMIT acknowledgement permits zero HTTP and durable marker prevents resend", async () => {
    const f = fixture({ ackLost: true });
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "unknown",
    });
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.row.dispatch_id).not.toBeNull();
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "unknown",
    });
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.finalities).toBe(0);
  });
  it.each([
    { fetchError: true },
    { response: {} },
    { response: { results: [{ title: "bad", url: "invalid", content: "x" }] } },
    { response: { results: "not-array" } },
  ])(
    "ambiguous/malformed transport remains unknown without aggregate or resend %j",
    async (options) => {
      const f = fixture(options);
      expect(await f.service.execute(f.locator, f.cap)).toEqual({
        state: "unknown",
        jobId: f.locator.jobId,
      });
      expect(f.finalities).toBe(0);
      expect(f.settlements).toBe(0);
      await f.service.execute(f.locator, f.cap);
      expect(f.fetch).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    { results: [] },
    {
      results: [
        {
          title: "empty",
          url: "https://example.com",
          content: " \u00a0\ufeff ",
        },
      ],
    },
  ])(
    "complete validated zero usable response releases %j",
    async (response) => {
      const f = fixture({ response });
      expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
        state: "settled",
        decision: "release",
      });
      expect(f.finalities).toBe(1);
      expect(f.deliveries).toBe(0);
    },
  );
  it("DB persistence failure retains only private known result for database-only retry", async () => {
    const f = fixture({ persistFailure: true });
    const first = await f.service.execute(f.locator, f.cap);
    expect(first.state).toBe("unknown");
    if (first.state !== "unknown" || !first.retry)
      throw new Error("missing handle");
    expect(f.finalities).toBe(0);
    expect(f.row.dispatch_id).not.toBeNull();
    f.allowPersistence();
    expect(await f.service.retryPersistence(first.retry, f.cap)).toMatchObject({
      state: "settled",
      decision: "capture",
    });
    expect(f.fetch).toHaveBeenCalledTimes(1);
    await expect(f.service.reconcile(first.retry, f.cap)).rejects.toThrow(
      "research_execution_binding_invalid",
    );
  });
  it("queued audit failure rolls back producer/settlement but never resends HTTP", async () => {
    const f = fixture();
    audit.mockRejectedValueOnce(new Error("controlled audit rollback"));
    const first = await f.service.execute(f.locator, f.cap);
    if (first.state !== "unknown" || !first.retry)
      throw new Error("missing handle");
    expect(f.finalities).toBe(0);
    expect(f.settlements).toBe(0);
    expect(f.row.final_revision_id).toBeNull();
    expect(await f.service.retryPersistence(first.retry, f.cap)).toMatchObject({
      state: "settled",
    });
    expect(f.fetch).toHaveBeenCalledTimes(1);
  });
  it.each([
    "owner",
    "member",
    "grant",
    "generation",
    "config",
    "privacy",
    "fence",
    "lease",
    "erased-input",
  ] as const)(
    "content loss %s cannot resurrect; explicit original-hold reconciliation needs no owner or current readiness",
    async (loss) => {
      const f = fixture({ persistFailure: true });
      const first = await f.service.execute(f.locator, f.cap);
      if (first.state !== "unknown" || !first.retry)
        throw new Error("missing handle");
      f.allowPersistence();
      if (loss === "owner") f.row.owner_current = false;
      if (loss === "member") f.removeMember();
      if (loss === "grant") f.row.grant_active = false;
      if (loss === "generation") f.row.current_generation++;
      if (loss === "fence") f.row.fencing_token = randomUUID();
      if (loss === "lease") f.row.lease_live = false;
      if (loss === "erased-input") f.row.input_refs = [];
      if (loss === "privacy")
        f.readConfiguration.mockReturnValue({
          config: {
            metaReady: false,
            tavilyReady: true,
            analysisReady: false,
            workerReady: true,
            privacyReady: false,
            maxCompetitors: 10,
          },
          revision: "c".repeat(64),
          keyring,
        });
      if (loss === "config")
        f.readConfiguration.mockReturnValue({
          config: {
            metaReady: false,
            tavilyReady: true,
            analysisReady: false,
            workerReady: true,
            privacyReady: true,
            maxCompetitors: 10,
          },
          revision: "d".repeat(64),
          keyring,
        });
      expect(
        await f.service.retryPersistence(first.retry, f.cap),
      ).toMatchObject({ state: "unknown" });
      f.readConfiguration.mockImplementation(() => {
        throw new Error("current readiness is unavailable");
      });
      const calls = f.repository.persistResearchObservations.mock.calls.length;
      expect(await f.service.reconcile(first.retry, f.cap)).toMatchObject({
        state: "settled",
        decision: "release",
      });
      expect(f.repository.persistResearchObservations).toHaveBeenCalledTimes(
        calls,
      );
      expect(f.row.reconciliation_epoch).toBe("1");
      expect(f.fetch).toHaveBeenCalledTimes(1);
      expect(f.deliveries).toBe(0);
    },
  );
  it("forged capability and copied/foreign result handles never authorize work", async () => {
    const f = fixture();
    await expect(
      f.service.execute(f.locator, {
        purpose: "intelligence.jobs.run",
      } as ServiceCapability),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.service.reconcile({} as PilotResearchResultHandle, f.cap),
    ).rejects.toThrow("research_execution_binding_invalid");
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.trace).toHaveLength(0);
  });
  it("unsent cancellation releases without HTTP; authorized cancellation retains unknown", async () => {
    const f = fixture();
    expect(await f.service.cancel(f.locator, f.cap)).toMatchObject({
      state: "settled",
      decision: "release",
    });
    expect(f.fetch).not.toHaveBeenCalled();
    const sent = fixture({ fetchError: true });
    await sent.service.execute(sent.locator, sent.cap);
    expect(await sent.service.cancel(sent.locator, sent.cap)).toMatchObject({
      state: "unknown",
    });
    expect(sent.finalities).toBe(0);
    expect(sent.settlements).toBe(0);
    await sent.service.execute(sent.locator, sent.cap);
    expect(sent.fetch).toHaveBeenCalledTimes(1);
  });
  it("capability disabled after acknowledged authorization prevents its HTTP", async () => {
    const f = fixture({ disableAfterAuthorization: true });
    expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
      state: "unknown",
    });
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.row.dispatch_id).not.toBeNull();
    expect(f.finalities).toBe(0);
  });
  it("capability disabled after awaited content persistence rolls back all content and settlement", async () => {
    const f = fixture();
    const persist =
      f.repository.persistResearchObservations.getMockImplementation();
    if (!persist) throw new Error("missing persistence");
    f.repository.persistResearchObservations.mockImplementationOnce(
      async (...args) => {
        const result = await persist(...args);
        vi.stubEnv("INTERNAL_JOB_SCOPES", "");
        return result;
      },
    );
    const result = await f.service.execute(f.locator, f.cap);
    if (result.state !== "unknown" || !result.retry)
      throw new Error("missing private result");
    expect(f.deliveries).toBe(0);
    expect(f.finalities).toBe(0);
    expect(f.settlements).toBe(0);
    await expect(
      f.service.retryPersistence(result.retry, f.cap),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
    expect(await f.service.retryPersistence(result.retry, f.cap)).toMatchObject(
      { state: "settled", decision: "capture" },
    );
    expect(f.fetch).toHaveBeenCalledTimes(1);
  });
  it("lost terminal acknowledgement retries exact persisted revision without new HTTP", async () => {
    const f = fixture({ terminalAckLost: true });
    const result = await f.service.execute(f.locator, f.cap);
    if (result.state !== "unknown" || !result.retry)
      throw new Error("missing private result");
    const revision = f.row.final_revision_id;
    expect(revision).not.toBeNull();
    await expect(
      f.service.retryPersistence({ ...result.retry }, f.cap),
    ).rejects.toThrow("research_execution_binding_invalid");
    expect(await f.service.retryPersistence(result.retry, f.cap)).toMatchObject(
      { state: "settled", decision: "capture" },
    );
    expect(f.row.final_revision_id).toBe(revision);
    expect(f.finalities).toBe(1);
    expect(f.fetch).toHaveBeenCalledTimes(1);
  });
});

it("does not send new HTTP when erasure content preflight fails", async () => {
  const f = fixture();
  f.repository.requireContentAvailable.mockRejectedValue(
    Error("erasure_required_key_unavailable"),
  );
  expect(await f.service.execute(f.locator, f.cap)).toMatchObject({
    state: "unknown",
  });
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.settlements).toBe(0);
});
it("retains original no-content known-result reconciliation when erasure keys become unavailable", async () => {
  const f = fixture({ persistFailure: true });
  const first = await f.service.execute(f.locator, f.cap);
  if (first.state !== "unknown" || !first.retry)
    throw Error("Missing actual private known-result handle");
  f.repository.requireContentAvailable.mockRejectedValue(
    Error("erasure_required_key_unavailable"),
  );
  f.allowPersistence();
  await expect(f.service.retryPersistence(first.retry, f.cap)).rejects.toThrow(
    "erasure_required_key_unavailable",
  );
  expect(await f.service.reconcile(first.retry, f.cap)).toMatchObject({
    state: "settled",
    decision: "release",
  });
  expect(f.deliveries).toBe(0);
  expect(f.fetch).toHaveBeenCalledTimes(1);
  expect(f.settlements).toBe(1);
});
