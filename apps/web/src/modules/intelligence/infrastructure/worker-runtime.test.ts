import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { ResearchProviderPorts } from "../application/research-worker";
import { toFailure } from "../presentation/http";
import { IntelligenceRepository } from "./drizzle-repository";
import { researchProviderConfigRevision } from "./provider-config";
import type { ProviderResult } from "./providers/shared";
import { runIntelligenceWorkerWithCapabilityForTests } from "./worker-runtime";
import "./runtime";

const testDbRef = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: () => testDbRef.current }));

const previousEnv = {
  erasure: process.env.INTELLIGENCE_ERASURE_HMAC_KEYRING,
  scopes: process.env.INTERNAL_JOB_SCOPES,
  token: process.env.INTERNAL_JOB_TOKEN,
  apiVersion: process.env.META_AD_LIBRARY_API_VERSION,
  countries: process.env.META_AD_LIBRARY_COUNTRIES,
  rights: process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED,
};
const client = new PGlite();
const db = drizzle(client);
const repository = new IntelligenceRepository((_workspaceId, run) =>
  db.transaction((tx) => run(tx as never)),
);

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

function billingSentinels() {
  return {
    reserve: vi.fn(async () => ({ reservationId: "unused", billable: true })),
    capture: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
    reconcile: vi.fn(async () => "unknown" as const),
  };
}

function providerResult(
  input: { externalId?: string; usageReference?: string } = {},
): ProviderResult {
  return {
    provider: "meta_ad_library",
    version: "v1",
    requestId: "provider-request-id-is-not-settlement-proof",
    ...(input.usageReference === undefined
      ? {}
      : { billingUsageReference: input.usageReference }),
    observations: input.externalId
      ? [
          {
            title: "Fixture ad",
            url: "https://www.facebook.com/ads/library/?id=fixture-42",
            excerpt: "Controlled provider output",
            externalId: input.externalId,
            observedAt: null,
          },
        ]
      : [],
    outcome: "succeeded",
  };
}

async function createQueuedExecution() {
  const workspaceId = randomUUID();
  const ownerId = randomUUID();
  const alternateOwnerId = randomUUID();
  const competitorId = randomUUID();
  const jobId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`insert into users(id,email) values(${ownerId},${`owner-${jobId}@fixture.invalid`}),(${alternateOwnerId},${`alternate-${jobId}@fixture.invalid`})`,
    );
    await tx.execute(
      sql`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},'Worker fixture',${ownerId})`,
    );
    await tx.execute(
      sql`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${ownerId}),(${workspaceId},${alternateOwnerId})`,
    );
    await tx.execute(
      sql`insert into intelligence_competitors(workspace_id,id,name,meta_page_id) values(${workspaceId},${competitorId},'Fixture competitor','123456789')`,
    );
    await repository.queueResearchJob(tx as never, {
      id: jobId,
      workspaceId,
      requestedBy: ownerId,
      type: "competitor_ads",
      provider: "meta_ad_library",
      configRevision: researchProviderConfigRevision("competitor_ads"),
      scopeHash: `scope-${jobId}`,
      snapshots: [{ id: competitorId, version: 1 }],
      generation: 1,
      reservationId: `reservation-${jobId}`,
    });
  });
  return { workspaceId, ownerId, alternateOwnerId, competitorId, jobId };
}

function runWorker(
  providerPorts: ResearchProviderPorts,
  billing = billingSentinels(),
) {
  const capability = serviceCapabilityForCli("intelligence.jobs.run");
  const result = runIntelligenceWorkerWithCapabilityForTests(
    capability,
    { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 10_000 },
    { billing, schedulerEnabled: true, providerPorts },
  );
  return { result, billing };
}

async function researchJob(jobId: string) {
  const [job] = rows<{
    state: string;
    safe_reason: string | null;
    billing_state: string;
    billing_reference: string | null;
    attempt: number;
    fencing_token: string | null;
    lease_until: Date | null;
  }>(
    await db.execute(sql`
      select state,safe_reason,billing_state,billing_reference,attempt,fencing_token,lease_until
      from intelligence_research_jobs where id=${jobId}
    `),
  );
  return job;
}

async function batchCount(jobId: string) {
  const [row] = rows<{ count: number }>(
    await db.execute(
      sql`select count(*)::int as count from intelligence_research_batches where job_id=${jobId}`,
    ),
  );
  return row?.count ?? 0;
}

async function observationCount(jobId: string) {
  const [row] = rows<{ count: number }>(
    await db.execute(sql`
      select count(*)::int as count from intelligence_batch_observations o
      join intelligence_research_batches b
        on b.workspace_id=o.workspace_id and b.id=o.batch_id
      where b.job_id=${jobId}
    `),
  );
  return row?.count ?? 0;
}

async function auditOutcomes(jobId: string) {
  return rows<{ action: string; metadata: { outcome?: string } }>(
    await db.execute(sql`
      select action,metadata from identity_audit_events
      where target_id=${jobId} order by created_at,id
    `),
  );
}

describe("Intelligence worker runtime with embedded PostgreSQL state", () => {
  beforeAll(async () => {
    testDbRef.current = db;
    await client.exec(
      await readFile(
        resolve(process.cwd(), "drizzle/0000_create_users.sql"),
        "utf8",
      ),
    );
    await client.exec(
      await readFile(
        resolve(process.cwd(), "drizzle/0001_sudden_salo.sql"),
        "utf8",
      ),
    );
    await client.exec(
      await readFile(
        resolve(process.cwd(), "drizzle/0002_identity_foundation.sql"),
        "utf8",
      ),
    );
    await client.exec(
      await readFile(
        resolve(process.cwd(), "drizzle/0004_intelligence.sql"),
        "utf8",
      ),
    );
    // This embedded worker fixture uses the legacy minimal schema, plus the
    // canonical evidence classification now written by the real repository.
    // Full pilot accounting migrations/guards are covered by the native suite.
    const protocol = await readFile(
      resolve(process.cwd(), "drizzle/0023_pilot_research_protocol.sql"),
      "utf8",
    );
    const sourceClassStatements = protocol
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) =>
        /^ALTER TABLE "intelligence_evidence_revisions" ADD (?:COLUMN "source_class"|CONSTRAINT "intelligence_revision_source_class_ck")/.test(
          statement,
        ),
      );
    expect(sourceClassStatements).toHaveLength(2);
    for (const statement of sourceClassStatements) await client.exec(statement);
    await client.exec(
      "ALTER TABLE intelligence_research_jobs ADD COLUMN accounting_protocol text NOT NULL DEFAULT 'legacy'",
    );
    // Minimal cancellation handoff only. Actual operation, child and grant
    // constraints are exercised together by the native execution suite.
    await client.exec(`
      CREATE TABLE intelligence_pilot_research_operations(workspace_id uuid,job_id uuid,final_revision_id uuid,cancel_requested_at timestamptz,PRIMARY KEY(workspace_id,job_id));
      CREATE TABLE intelligence_research_children(workspace_id uuid,job_id uuid,target_kind text,competitor_id uuid);
    `);
    // Exact canonical Intelligence DDL dependencies of the real producer. This
    // legacy worker fixture intentionally does not install Planning/accounting
    // birth guards: its marked pilot rows only test protocol isolation. Native
    // canonical suites exercise the full 0044 guards and populated workflow.
    const planningUse = await readFile(
      resolve(process.cwd(), "drizzle/0044_research_planning_use.sql"),
      "utf8",
    );
    const producerStatements = planningUse
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) =>
        /^CREATE TABLE "intelligence_audience_opportunities"|^ALTER TABLE "intelligence_audience_opportunities" ADD CONSTRAINT |^ALTER TABLE "intelligence_invalidation_outbox"|^CREATE UNIQUE INDEX "(?:intelligence_opportunity_active_pair_uq|intelligence_outbox_tenant_event_uq)"|ALTER TABLE intelligence_invalidation_outbox ALTER COLUMN event_protocol SET DEFAULT/u.test(
          statement,
        ),
      );
    expect(producerStatements).toHaveLength(18);
    for (const statement of producerStatements) await client.exec(statement);
    await client.exec(
      await readFile(
        resolve(
          process.cwd(),
          "drizzle/0046_intelligence_invalidation_retry.sql",
        ),
        "utf8",
      ),
    );
    await client.exec(
      await readFile(
        resolve(
          process.cwd(),
          "drizzle/0047_intelligence_erasure_suppression.sql",
        ),
        "utf8",
      ),
    );
    await client.exec(
      await readFile(
        resolve(
          process.cwd(),
          "drizzle/0059_private_research_observations.sql",
        ),
        "utf8",
      ),
    );
    // This legacy protocol fixture has no Pilot deliveries; retain an empty
    // locator relation for source-erasure graph discovery, never positive proof.
    await client.exec(
      "CREATE TABLE intelligence_research_deliveries(workspace_id uuid,job_id uuid,evidence_id uuid)",
    );
    process.env.INTELLIGENCE_ERASURE_HMAC_KEYRING = JSON.stringify({
      active: Buffer.alloc(32, 21).toString("base64url"),
      retained: [],
    });
    process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
    process.env.INTERNAL_JOB_TOKEN =
      "pglite-worker-fixture-service-token-123456789";
    process.env.META_AD_LIBRARY_API_VERSION = "v20.0";
    process.env.META_AD_LIBRARY_COUNTRIES = "US";
    process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED = "true";
  });

  afterEach(async () => {
    await db.execute(
      sql`UPDATE intelligence_research_jobs SET state='cancelled',finished_at=now(),lease_until=NULL,fencing_token=NULL WHERE state IN ('queued','running')`,
    );
  });

  beforeEach(() => {
    process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
    process.env.INTERNAL_JOB_TOKEN =
      "pglite-worker-fixture-service-token-123456789";
    process.env.META_AD_LIBRARY_API_VERSION = "v20.0";
    process.env.META_AD_LIBRARY_COUNTRIES = "US";
    process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED = "true";
  });

  afterAll(async () => {
    await client.close();
    testDbRef.current = null;
    if (previousEnv.erasure === undefined)
      delete process.env.INTELLIGENCE_ERASURE_HMAC_KEYRING;
    else process.env.INTELLIGENCE_ERASURE_HMAC_KEYRING = previousEnv.erasure;
    if (previousEnv.scopes === undefined)
      delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = previousEnv.scopes;
    if (previousEnv.token === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = previousEnv.token;
    if (previousEnv.apiVersion === undefined)
      delete process.env.META_AD_LIBRARY_API_VERSION;
    else process.env.META_AD_LIBRARY_API_VERSION = previousEnv.apiVersion;
    if (previousEnv.countries === undefined)
      delete process.env.META_AD_LIBRARY_COUNTRIES;
    else process.env.META_AD_LIBRARY_COUNTRIES = previousEnv.countries;
    if (previousEnv.rights === undefined)
      delete process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED;
    else process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED = previousEnv.rights;
  });

  // Embedded SQL boundary only: these marked rows deliberately do not claim
  // canonical admission/authorization/family integrity, covered by native tests.
  async function markedPilot() {
    const fixture = await createQueuedExecution();
    await db.execute(
      sql`UPDATE intelligence_research_jobs SET accounting_protocol='pilot_research_v1' WHERE id=${fixture.jobId}::uuid`,
    );
    return fixture;
  }

  it("legacy runnable selector excludes pilot while preserving legacy rows", async () => {
    const pilot = await markedPilot();
    const legacy = await createQueuedExecution();
    const selected = await repository.runnableResearchJobs(db as never, 1000);
    expect(selected.map((row) => row.id)).toContain(legacy.jobId);
    expect(selected.map((row) => row.id)).not.toContain(pilot.jobId);
  });
  it("legacy direct claim cannot claim a pilot ID", async () => {
    const pilot = await markedPilot();
    const before = await researchJob(pilot.jobId);
    const result = await db.transaction((tx) =>
      repository.claimResearchJob(tx as never, pilot.workspaceId, pilot.jobId),
    );
    expect(result).toBeNull();
    expect(await researchJob(pilot.jobId)).toEqual(before);
  });

  for (const changed of [false, true]) {
    it(`legacy queue cannot ${changed ? "cancel" : "reuse"} a same-scope pilot job`, async () => {
      const pilot = await markedPilot();
      const id = randomUUID();
      const before = await researchJob(pilot.jobId);
      await expect(
        db.transaction((tx) =>
          repository.queueResearchJob(tx as never, {
            id,
            workspaceId: pilot.workspaceId,
            requestedBy: pilot.ownerId,
            type: "competitor_ads",
            provider: "meta_ad_library",
            configRevision: researchProviderConfigRevision("competitor_ads"),
            scopeHash: `scope-${pilot.jobId}`,
            snapshots: [{ id: pilot.competitorId, version: 1 }],
            generation: changed ? 2 : 1,
            reservationId: `reservation-${id}`,
          }),
        ),
      ).rejects.toMatchObject({
        code: "conflict",
        reason: "research_accounting_protocol_conflict",
      });
      expect(await researchJob(pilot.jobId)).toEqual(before);
      expect(await researchJob(id)).toBeUndefined();
    });
  }

  it("legacy queue can create a different scope without changing a pilot job", async () => {
    const pilot = await markedPilot();
    const id = randomUUID();
    const before = await researchJob(pilot.jobId);
    const result = await db.transaction((tx) =>
      repository.queueResearchJob(tx as never, {
        id,
        workspaceId: pilot.workspaceId,
        requestedBy: pilot.ownerId,
        type: "competitor_ads",
        provider: "meta_ad_library",
        configRevision: researchProviderConfigRevision("competitor_ads"),
        scopeHash: `different-${id}`,
        snapshots: [{ id: pilot.competitorId, version: 1 }],
        generation: 1,
        reservationId: `reservation-${id}`,
      }),
    );
    expect(result).toMatchObject({ id, state: "queued", deduplicated: false });
    expect(await researchJob(pilot.jobId)).toEqual(before);
    expect(await researchJob(id)).toMatchObject({
      state: "queued",
      billing_reference: `reservation-${id}`,
    });
  });

  it("legacy expiration filters both queued and running pilot rows and refuses direct reconciliation", async () => {
    for (const state of ["queued", "running"] as const) {
      const pilot = await markedPilot();
      const legacy = await createQueuedExecution();
      for (const f of [pilot, legacy])
        await db.execute(
          sql`UPDATE intelligence_research_jobs SET state=${state},queued_at=now()-interval '10 minutes',started_at=CASE WHEN ${state}='running' THEN now() ELSE NULL END,attempt=CASE WHEN ${state}='running' THEN 1 ELSE 0 END,fencing_token=CASE WHEN ${state}='running' THEN ${randomUUID()}::uuid ELSE NULL END,lease_until=CASE WHEN ${state}='running' THEN now()-interval '1 minute' ELSE NULL END WHERE id=${f.jobId}::uuid`,
        );
      const selected = await repository.expiredResearchJobs(db as never, 1000);
      expect(selected.map((r) => r.id)).toContain(legacy.jobId);
      expect(selected.map((r) => r.id)).not.toContain(pilot.jobId);
      const before = await researchJob(pilot.jobId);
      expect(
        await db.transaction((tx) =>
          repository.reconcileExpiredResearchJob(
            tx as never,
            pilot.workspaceId,
            pilot.jobId,
          ),
        ),
      ).toBe(false);
      expect(await researchJob(pilot.jobId)).toEqual(before);
      expect(
        await db.transaction((tx) =>
          repository.reconcileExpiredResearchJob(
            tx as never,
            legacy.workspaceId,
            legacy.jobId,
          ),
        ),
      ).toBe(true);
    }
  });
  for (const method of [
    "cancelRevokedResearchExecution",
    "failClaimedResearchExecution",
    "expireClaimedResearchExecution",
    "failResearchJob",
    "finishResearchJob",
  ] as const) {
    it(`legacy direct ${method} cannot mutate pilot job or output`, async () => {
      const pilot = await markedPilot();
      const token = randomUUID();
      await db.execute(
        sql`UPDATE intelligence_research_jobs SET state='running',started_at=now(),attempt=1,fencing_token=${token}::uuid,lease_until=now()+interval '1 minute' WHERE id=${pilot.jobId}::uuid`,
      );
      if (method === "expireClaimedResearchExecution")
        await db.execute(
          sql`UPDATE intelligence_research_jobs SET lease_until=now()-interval '1 minute' WHERE id=${pilot.jobId}::uuid`,
        );
      const before = await researchJob(pilot.jobId);
      const result = await db.transaction<unknown>((tx) =>
        repository[method](tx as never, {
          workspaceId: pilot.workspaceId,
          jobId: pilot.jobId,
          requestedBy: pilot.ownerId,
          provider: "meta_ad_library",
          type: "competitor_ads",
          reservationId: `reservation-${pilot.jobId}`,
          attempt: 1,
          fencingToken: token,
          beforeWrite: () => {},
          reason: "controlled_failure",
          results: [
            { result: providerResult({ externalId: "must-not-persist" }) },
          ],
          digestSecret: "controlled-test-digest",
        }),
      );
      expect(result).toEqual(
        method === "finishResearchJob"
          ? { committed: false, inserted: 0 }
          : false,
      );
      expect(await researchJob(pilot.jobId)).toEqual(before);
      expect(await batchCount(pilot.jobId)).toBe(0);
      expect(await observationCount(pilot.jobId)).toBe(0);
      expect(await auditOutcomes(pilot.jobId)).toEqual([]);
    });
  }
  it("legacy terminal lock refuses pilot and user cancellation explicitly rejects", async () => {
    const pilot = await markedPilot();
    const before = await researchJob(pilot.jobId);
    expect(
      await db.transaction((tx) =>
        repository.lockResearchTerminalExecution(tx as never, {
          workspaceId: pilot.workspaceId,
          jobId: pilot.jobId,
        }),
      ),
    ).toBeNull();
    await expect(
      db.transaction((tx) =>
        repository.cancelResearchJob(
          tx as never,
          pilot.workspaceId,
          pilot.jobId,
        ),
      ),
    ).rejects.toMatchObject({
      code: "unavailable",
      reason: "pilot_research_cancel_unavailable",
    });
    expect(await researchJob(pilot.jobId)).toEqual(before);
    const legacy = await createQueuedExecution();
    expect(
      await db.transaction((tx) =>
        repository.cancelResearchJob(
          tx as never,
          legacy.workspaceId,
          legacy.jobId,
        ),
      ),
    ).toMatchObject({ id: legacy.jobId, state: "cancelled" });
  });
  it("bound legacy worker does not dispatch pilot rows", async () => {
    const pilot = await markedPilot();
    const before = await researchJob(pilot.jobId);
    const discover = vi.fn(async () => ({
      results: [],
      providerUsage: { kind: "not_reported" as const },
    }));
    const { result, billing } = runWorker({ discover });
    await result;
    expect(discover).not.toHaveBeenCalled();
    for (const method of Object.values(billing))
      expect(method).not.toHaveBeenCalled();
    expect(await researchJob(pilot.jobId)).toEqual(before);
  });

  it("protocol refusals map to explicit API errors before any success receipt", async () => {
    const pilot = await markedPilot();
    for (const [operation, status] of [
      [
        () =>
          db.transaction((tx) =>
            repository.activeResearchJob(
              tx as never,
              pilot.workspaceId,
              "competitor_ads",
              `scope-${pilot.jobId}`,
            ),
          ),
        409,
      ],
      [
        () =>
          db.transaction((tx) =>
            repository.cancelResearchJob(
              tx as never,
              pilot.workspaceId,
              pilot.jobId,
            ),
          ),
        503,
      ],
    ] as const) {
      let failure: unknown;
      try {
        await operation();
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeDefined();
      expect(toFailure(failure, "controlled-request").status).toBe(status);
    }
  });
  it("competitor invalidation requests original Pilot settlement without deciding it", async () => {
    const pilot = await markedPilot();
    await db.execute(
      sql`INSERT INTO intelligence_pilot_research_operations(workspace_id,job_id) VALUES(${pilot.workspaceId}::uuid,${pilot.jobId}::uuid)`,
    );
    await db.execute(
      sql`INSERT INTO intelligence_research_children VALUES(${pilot.workspaceId}::uuid,${pilot.jobId}::uuid,'competitor',${pilot.competitorId}::uuid)`,
    );
    const result = await db.transaction((tx) =>
      repository.archiveCompetitor(
        tx as never,
        pilot.workspaceId,
        pilot.competitorId,
        1,
      ),
    );
    expect(result.cancelledResearchJobIds).toEqual([]);
    expect(result.cancellationRequestedJobIds).toEqual([pilot.jobId]);
    expect(await researchJob(pilot.jobId)).toMatchObject({
      state: "queued",
      safe_reason: null,
      billing_state: "reserved",
    });
    const [intent] = rows<{ requested: boolean }>(
      await db.execute(
        sql`SELECT cancel_requested_at IS NOT NULL AS requested FROM intelligence_pilot_research_operations WHERE workspace_id=${pilot.workspaceId}::uuid AND job_id=${pilot.jobId}::uuid`,
      ),
    );
    expect(intent.requested).toBe(true);
  });

  it("persists zero-result output as succeeded with unknown settlement and no financial calls", async () => {
    const fixture = await createQueuedExecution();
    const discover = vi.fn(async () => ({
      results: [{ result: providerResult() }],
      providerUsage: { kind: "not_reported" as const },
    }));
    const { result, billing } = runWorker({ discover });
    await result;
    expect(discover).toHaveBeenCalledTimes(1);
    expect(await researchJob(fixture.jobId)).toMatchObject({
      state: "succeeded",
      safe_reason: null,
      billing_state: "unknown",
      billing_reference: `reservation-${fixture.jobId}`,
      attempt: 1,
      fencing_token: null,
    });
    expect(await batchCount(fixture.jobId)).toBe(1);
    expect(await observationCount(fixture.jobId)).toBe(0);
    expect(await auditOutcomes(fixture.jobId)).toContainEqual({
      action: "intelligence.research.succeeded",
      metadata: { outcome: "succeeded" },
    });
    expect(billing.reserve).not.toHaveBeenCalled();
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.reconcile).not.toHaveBeenCalled();
  });

  it("persists unmetered observations even when a provider usage reference is present", async () => {
    const fixture = await createQueuedExecution();
    const discover = vi.fn(async () => ({
      results: [
        {
          result: providerResult({
            externalId: `observation-${fixture.jobId}`,
            usageReference: "single-reference-is-not-proof",
          }),
          target: { id: fixture.competitorId, version: 1 },
        },
      ],
      providerUsage: {
        kind: "reported" as const,
        references: ["single-reference-is-not-proof"],
      },
    }));
    const { result, billing } = runWorker({ discover });
    await result;
    expect(discover).toHaveBeenCalledTimes(1);
    expect(await researchJob(fixture.jobId)).toMatchObject({
      state: "succeeded",
      billing_state: "unknown",
      billing_reference: `reservation-${fixture.jobId}`,
    });
    expect(await batchCount(fixture.jobId)).toBe(1);
    expect(await observationCount(fixture.jobId)).toBe(1);
    expect(
      rows(
        await db.execute(
          sql`SELECT source_class FROM intelligence_evidence_revisions WHERE workspace_id=${fixture.workspaceId}`,
        ),
      ),
    ).toEqual([{ source_class: "competitor_ad" }]);

    expect(await auditOutcomes(fixture.jobId)).toContainEqual({
      action: "intelligence.research.succeeded",
      metadata: { outcome: "succeeded" },
    });
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.reconcile).not.toHaveBeenCalled();
  });

  it("cancels output after ownership transfer without publishing observations", async () => {
    const fixture = await createQueuedExecution();
    let providerStarted!: () => void;
    let releaseProvider!: () => void;
    const started = new Promise<void>((resolveStarted) => {
      providerStarted = resolveStarted;
    });
    const waitForProvider = new Promise<void>((resolveProvider) => {
      releaseProvider = resolveProvider;
    });
    const discover = vi.fn(async () => {
      providerStarted();
      await waitForProvider;
      return {
        results: [
          {
            result: providerResult({ externalId: `revoked-${fixture.jobId}` }),
            target: { id: fixture.competitorId, version: 1 },
          },
        ],
        providerUsage: { kind: "not_reported" as const },
      };
    });
    const { result, billing } = runWorker({ discover });
    await started;
    await db.execute(
      sql`update identity_workspaces set owner_user_id=${fixture.alternateOwnerId} where id=${fixture.workspaceId}`,
    );
    releaseProvider();
    await result;
    expect(await researchJob(fixture.jobId)).toMatchObject({
      state: "cancelled",
      safe_reason: "initiator_revoked",
      billing_state: "unknown",
      billing_reference: `reservation-${fixture.jobId}`,
    });
    expect(await batchCount(fixture.jobId)).toBe(0);
    expect(await observationCount(fixture.jobId)).toBe(0);
    expect(await auditOutcomes(fixture.jobId)).toContainEqual({
      action: "intelligence.research.cancelled",
      metadata: { outcome: "cancelled" },
    });
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.reconcile).not.toHaveBeenCalled();
  });

  it("rechecks provider rights/config after the controlled provider wait", async () => {
    const fixture = await createQueuedExecution();
    let providerStarted!: () => void;
    let releaseProvider!: () => void;
    const started = new Promise<void>((resolveStarted) => {
      providerStarted = resolveStarted;
    });
    const waitForProvider = new Promise<void>((resolveProvider) => {
      releaseProvider = resolveProvider;
    });
    const discover = vi.fn(async () => {
      providerStarted();
      await waitForProvider;
      return {
        results: [
          {
            result: providerResult({
              externalId: `config-change-${fixture.jobId}`,
            }),
            target: { id: fixture.competitorId, version: 1 },
          },
        ],
        providerUsage: { kind: "not_reported" as const },
      };
    });
    const { result, billing } = runWorker({ discover });
    await started;
    process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED = "false";
    releaseProvider();
    await result;
    expect(await researchJob(fixture.jobId)).toMatchObject({
      state: "cancelled",
      safe_reason: "config_changed",
      billing_state: "unknown",
      billing_reference: `reservation-${fixture.jobId}`,
    });
    expect(await batchCount(fixture.jobId)).toBe(0);
    expect(await observationCount(fixture.jobId)).toBe(0);
    expect(await auditOutcomes(fixture.jobId)).toContainEqual({
      action: "intelligence.research.cancelled",
      metadata: { outcome: "cancelled" },
    });
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.reconcile).not.toHaveBeenCalled();
    process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED = "true";
  });

  it("cancels staged provider output when workspace generation changes during provider work", async () => {
    const fixture = await createQueuedExecution();
    let providerStarted!: () => void;
    let releaseProvider!: () => void;
    const started = new Promise<void>((resolveStarted) => {
      providerStarted = resolveStarted;
    });
    const waitForProvider = new Promise<void>((resolveProvider) => {
      releaseProvider = resolveProvider;
    });
    const discover = vi.fn(async () => {
      providerStarted();
      await waitForProvider;
      return {
        results: [
          {
            result: providerResult({
              externalId: `generation-${fixture.jobId}`,
            }),
            target: { id: fixture.competitorId, version: 1 },
          },
        ],
        providerUsage: { kind: "not_reported" as const },
      };
    });
    const { result, billing } = runWorker({ discover });
    await started;
    await db.execute(sql`
      update intelligence_workspace_state
      set generation=generation+1,updated_at=clock_timestamp()
      where workspace_id=${fixture.workspaceId}
    `);
    releaseProvider();
    await result;
    expect(await researchJob(fixture.jobId)).toMatchObject({
      state: "cancelled",
      safe_reason: "inputs_changed",
      billing_state: "unknown",
    });
    expect(await batchCount(fixture.jobId)).toBe(0);
    expect(await observationCount(fixture.jobId)).toBe(0);
    expect(await auditOutcomes(fixture.jobId)).toEqual([
      {
        action: "intelligence.research.cancelled",
        metadata: { outcome: "cancelled" },
      },
    ]);
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.reconcile).not.toHaveBeenCalled();
  });

  it("cancels staged provider output when evidence is redacted during provider work", async () => {
    const fixture = await createQueuedExecution();
    const evidenceId = randomUUID();
    await db.execute(sql`
      insert into intelligence_evidence(workspace_id,id,kind,origin)
      values(${fixture.workspaceId},${evidenceId},'trend_source','manual')
    `);
    let providerStarted!: () => void;
    let releaseProvider!: () => void;
    const started = new Promise<void>((resolveStarted) => {
      providerStarted = resolveStarted;
    });
    const waitForProvider = new Promise<void>((resolveProvider) => {
      releaseProvider = resolveProvider;
    });
    const discover = vi.fn(async () => {
      providerStarted();
      await waitForProvider;
      return {
        results: [
          {
            result: providerResult({ externalId: `redacted-${fixture.jobId}` }),
            target: { id: fixture.competitorId, version: 1 },
          },
        ],
        providerUsage: { kind: "not_reported" as const },
      };
    });
    const { result, billing } = runWorker({ discover });
    await started;
    await db.transaction((tx) =>
      repository.scrubEvidence(tx as never, fixture.workspaceId, evidenceId, 1),
    );
    releaseProvider();
    await result;
    expect(
      rows(
        await db.execute(sql`
      SELECT event_protocol,event_type,evidence_id,insight_id,audience_id,opportunity_id,destination
      FROM intelligence_invalidation_outbox
      WHERE workspace_id=${fixture.workspaceId} AND evidence_id=${evidenceId}
    `),
      ),
    ).toEqual([
      {
        event_protocol: "research_use_v1",
        event_type: "redacted",
        evidence_id: evidenceId,
        insight_id: null,
        audience_id: null,
        opportunity_id: null,
        destination: "planning",
      },
    ]);
    expect(await researchJob(fixture.jobId)).toMatchObject({
      state: "cancelled",
      safe_reason: "inputs_changed",
      billing_state: "unknown",
    });
    expect(await batchCount(fixture.jobId)).toBe(0);
    expect(await observationCount(fixture.jobId)).toBe(0);
    expect(await auditOutcomes(fixture.jobId)).toEqual([
      {
        action: "intelligence.research.cancelled",
        metadata: { outcome: "cancelled" },
      },
    ]);
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.reconcile).not.toHaveBeenCalled();
  });

  it("cancels staged provider output when its competitor input is archived during provider work", async () => {
    const fixture = await createQueuedExecution();
    let providerStarted!: () => void;
    let releaseProvider!: () => void;
    const started = new Promise<void>((resolveStarted) => {
      providerStarted = resolveStarted;
    });
    const waitForProvider = new Promise<void>((resolveProvider) => {
      releaseProvider = resolveProvider;
    });
    const discover = vi.fn(async () => {
      providerStarted();
      await waitForProvider;
      return {
        results: [
          {
            result: providerResult({ externalId: `archived-${fixture.jobId}` }),
            target: { id: fixture.competitorId, version: 1 },
          },
        ],
        providerUsage: { kind: "not_reported" as const },
      };
    });
    const { result, billing } = runWorker({ discover });
    await started;
    await db.execute(sql`
      update intelligence_competitors
      set archived_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp()
      where workspace_id=${fixture.workspaceId} and id=${fixture.competitorId}
    `);
    releaseProvider();
    await result;
    expect(await researchJob(fixture.jobId)).toMatchObject({
      state: "cancelled",
      safe_reason: "inputs_changed",
      billing_state: "unknown",
    });
    expect(await batchCount(fixture.jobId)).toBe(0);
    expect(await observationCount(fixture.jobId)).toBe(0);
    expect(await auditOutcomes(fixture.jobId)).toEqual([
      {
        action: "intelligence.research.cancelled",
        metadata: { outcome: "cancelled" },
      },
    ]);
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.reconcile).not.toHaveBeenCalled();
  });

  it("rolls back staged content when the success audit insert fails", async () => {
    const fixture = await createQueuedExecution();
    const triggerSuffix = randomUUID().replaceAll("-", "");
    const triggerName = `fail_research_audit_${triggerSuffix}`;
    const functionName = `${triggerName}_fn`;
    await client.exec(`
      CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'controlled audit insert failure'; END; $$;
      CREATE TRIGGER ${triggerName} BEFORE INSERT ON identity_audit_events
      FOR EACH ROW EXECUTE FUNCTION ${functionName}();
    `);
    try {
      const discover = vi.fn(async () => ({
        results: [
          {
            result: providerResult({
              externalId: `audit-failure-${fixture.jobId}`,
            }),
            target: { id: fixture.competitorId, version: 1 },
          },
        ],
        providerUsage: { kind: "not_reported" as const },
      }));
      const { result, billing } = runWorker({ discover });
      await expect(result).rejects.toThrow();
      expect(await researchJob(fixture.jobId)).toMatchObject({
        state: "running",
        billing_state: "reserved",
      });
      expect(await batchCount(fixture.jobId)).toBe(0);
      expect(await observationCount(fixture.jobId)).toBe(0);
      expect(await auditOutcomes(fixture.jobId)).toEqual([]);
      expect(billing.capture).not.toHaveBeenCalled();
      expect(billing.release).not.toHaveBeenCalled();
      expect(billing.reconcile).not.toHaveBeenCalled();
    } finally {
      await client.exec(
        `DROP TRIGGER ${triggerName} ON identity_audit_events; DROP FUNCTION ${functionName}();`,
      );
    }
  });

  it("rolls back inserted evidence and observations when the final job fence is lost", async () => {
    const fixture = await createQueuedExecution();
    const triggerSuffix = randomUUID().replaceAll("-", "");
    const triggerName = `lose_research_fence_${triggerSuffix}`;
    const functionName = `${triggerName}_fn`;
    await client.exec(`
      CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.state='succeeded' THEN RETURN NULL; END IF;
        RETURN NEW;
      END; $$;
      CREATE TRIGGER ${triggerName} BEFORE UPDATE ON intelligence_research_jobs
      FOR EACH ROW EXECUTE FUNCTION ${functionName}();
    `);
    try {
      const discover = vi.fn(async () => ({
        results: [
          {
            result: providerResult({
              externalId: `fence-loss-${fixture.jobId}`,
            }),
            target: { id: fixture.competitorId, version: 1 },
          },
        ],
        providerUsage: { kind: "not_reported" as const },
      }));
      const { result, billing } = runWorker({ discover });
      await result;
      expect(await researchJob(fixture.jobId)).toMatchObject({
        state: "failed",
        safe_reason: "provider_error",
        billing_state: "unknown",
      });
      expect(await batchCount(fixture.jobId)).toBe(0);
      expect(await observationCount(fixture.jobId)).toBe(0);
      expect(await auditOutcomes(fixture.jobId)).toEqual([
        {
          action: "intelligence.research.failed",
          metadata: { outcome: "failed" },
        },
      ]);
      expect(billing.capture).not.toHaveBeenCalled();
      expect(billing.release).not.toHaveBeenCalled();
      expect(billing.reconcile).not.toHaveBeenCalled();
    } finally {
      await client.exec(
        `DROP TRIGGER ${triggerName} ON intelligence_research_jobs; DROP FUNCTION ${functionName}();`,
      );
    }
  });

  it("terminalizes a lease that expires during provider work without retry or settlement", async () => {
    const fixture = await createQueuedExecution();
    let providerStarted!: () => void;
    let releaseProvider!: () => void;
    const started = new Promise<void>((resolveStarted) => {
      providerStarted = resolveStarted;
    });
    const waitForProvider = new Promise<void>((resolveProvider) => {
      releaseProvider = resolveProvider;
    });
    const discover = vi.fn(async () => {
      providerStarted();
      await waitForProvider;
      return {
        results: [
          {
            result: providerResult({ externalId: `expired-${fixture.jobId}` }),
            target: { id: fixture.competitorId, version: 1 },
          },
        ],
        providerUsage: { kind: "not_reported" as const },
      };
    });
    const { result, billing } = runWorker({ discover });
    await started;
    await db.execute(
      sql`update intelligence_research_jobs set lease_until=clock_timestamp()-interval '1 second' where workspace_id=${fixture.workspaceId} and id=${fixture.jobId}`,
    );
    releaseProvider();
    await result;
    expect(await researchJob(fixture.jobId)).toMatchObject({
      state: "failed",
      safe_reason: "interrupted",
      billing_state: "unknown",
      billing_reference: `reservation-${fixture.jobId}`,
      attempt: 1,
      fencing_token: null,
    });
    expect(await batchCount(fixture.jobId)).toBe(0);
    expect(await observationCount(fixture.jobId)).toBe(0);
    expect(await auditOutcomes(fixture.jobId)).toContainEqual({
      action: "intelligence.research.failed",
      metadata: { outcome: "failed" },
    });
    expect(discover).toHaveBeenCalledTimes(1);
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.reconcile).not.toHaveBeenCalled();
  });

  it("denies dispatch after service purpose is disabled and leaves the queued job unchanged", async () => {
    const fixture = await createQueuedExecution();
    const capability = serviceCapabilityForCli("intelligence.jobs.run");
    const discover = vi.fn(async () => ({
      results: [{ result: providerResult() }],
      providerUsage: { kind: "not_reported" as const },
    }));
    const billing = billingSentinels();
    process.env.INTERNAL_JOB_SCOPES = "";
    await expect(
      Promise.resolve().then(() =>
        runIntelligenceWorkerWithCapabilityForTests(
          capability,
          { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 10_000 },
          {
            billing,
            schedulerEnabled: true,
            providerPorts: { discover },
          },
        ),
      ),
    ).rejects.toThrow();
    expect(await researchJob(fixture.jobId)).toMatchObject({
      state: "queued",
      billing_state: "reserved",
      attempt: 0,
      fencing_token: null,
    });
    expect(await auditOutcomes(fixture.jobId)).toEqual([]);
    expect(discover).not.toHaveBeenCalled();
    expect(billing.reserve).not.toHaveBeenCalled();
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.reconcile).not.toHaveBeenCalled();
    process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
  });
});
