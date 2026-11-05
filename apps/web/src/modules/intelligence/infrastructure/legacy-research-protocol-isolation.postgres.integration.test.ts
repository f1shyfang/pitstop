import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import type { AppTxExecutor } from "./drizzle-repository";
import { admitPilotSourceResearch } from "./pilot-research-admission";
import { createPilotResearchExecutionService } from "./pilot-research-execution";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";

const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL_required");
const native = url ? describe : describe.skip;
const keyring = parseResearchKeyring(
  JSON.stringify({
    active: Buffer.alloc(32, 29).toString("base64url"),
    retained: [],
  }),
);
const config = {
  metaReady: false,
  tavilyReady: true,
  analysisReady: false,
  workerReady: true,
  privacyReady: true,
  maxCompetitors: 10,
};
const revision = "c".repeat(64);

// Canonical namespaced fixture/real admission and authorization. Readiness and
// provider transport are controlled test inputs, not deployed privacy/provider proof.
native("canonical legacy/pilot research protocol isolation", () => {
  let h: ResearchFixture;
  beforeAll(async () => {
    if (!url) throw new Error("explicit research URL required");
    h = await openResearchFixture(url);
  }, 120000);
  afterAll(async () => {
    if (h) await h.close();
  });
  async function accepted() {
    const owner = await h.ownerFixture();
    const accepted = await h.db.transaction((tx) =>
      admitPilotSourceResearch({
        tx,
        current: owner.owner,
        keyring,
        ports: h.runtime,
        command: {
          type: "customer_sources",
          query: "Canonical protocol isolation query",
        },
        requestKey: randomUUID(),
        config,
        configRevision: revision,
        repository: h.repo,
      }),
    );
    return { ...owner, jobId: accepted.id };
  }
  type Family = Awaited<ReturnType<typeof accepted>>;
  async function job(f: Family) {
    const [row] =
      await h.client`SELECT * FROM intelligence_research_jobs WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
    return row;
  }
  async function snapshot(f: Family) {
    const state: Record<string, unknown> = {};
    // Full persisted family, accounting and content rows: a no-op cannot be
    // "proved" merely because a deferred constraint later rolls back the call.
    for (const table of [
      "intelligence_research_jobs",
      "intelligence_pilot_research_operations",
      "intelligence_research_children",
      "intelligence_research_authorizations",
      "intelligence_research_finalities",
      "intelligence_research_deliveries",
      "intelligence_research_aggregates",
      "intelligence_research_request_bindings",
      "intelligence_mutation_receipts",
      "billing_pilot_reservations",
      "billing_pilot_usage",
      "identity_audit_events",
      "intelligence_evidence",
      "intelligence_evidence_revisions",
      "intelligence_research_batches",
      "intelligence_batch_observations",
    ]) {
      const [row] = await h.client.unsafe(
        `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) AS rows FROM ${table} t WHERE workspace_id=$1::uuid`,
        [f.workspaceId],
      );
      state[table] = row.rows;
    }
    const [lines] =
      await h.client`SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY to_jsonb(l)::text),'[]'::jsonb) AS rows FROM billing_pilot_reservation_lines l JOIN billing_pilot_reservations r ON r.id=l.reservation_id WHERE r.workspace_id=${f.workspaceId}`;
    state.lines = lines.rows;
    return state;
  }
  async function running() {
    const f = await accepted();
    let calls = 0;
    const execution = createPilotResearchExecutionService({
      db: h.db,
      ports: h.runtime,
      repository: h.repo,
      readConfiguration: () => ({ config, revision, keyring }),
      digestSecret: "native-isolation-controlled-secret",
      tavily: {
        apiKey: "synthetic-no-network-key",
        timeoutMs: 1000,
        fetch: async () => {
          calls++;
          throw new Error("controlled ambiguous transport");
        },
      },
    });
    expect(
      await execution.execute(
        { workspaceId: f.workspaceId, jobId: f.jobId },
        h.cap,
      ),
    ).toEqual({ state: "unknown", jobId: f.jobId });
    expect(calls).toBe(1);
    const [authorization] =
      await h.client`SELECT dispatch_id FROM intelligence_research_authorizations WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}`;
    expect(authorization.dispatch_id).toBeTruthy();
    expect((await job(f)).state).toBe("running");
    return f;
  }

  it("real admitted pilot is invisible to legacy runnable selection and direct claim", async () => {
    const f = await accepted();
    const before = await snapshot(f);
    await h.db.transaction(async (tx) => {
      expect(
        (
          await h.repo.runnableResearchJobs(
            tx as unknown as AppTxExecutor,
            1000,
          )
        ).map((r) => r.id),
      ).not.toContain(f.jobId);
      expect(
        await h.repo.claimResearchJob(
          tx as unknown as AppTxExecutor,
          f.workspaceId,
          f.jobId,
        ),
      ).toBeNull();
    });
    expect(await snapshot(f)).toEqual(before);
  });
  it("legacy terminal lock and user cancel refuse an actual authorized pilot", async () => {
    const f = await running();
    const before = await snapshot(f);
    await h.db.transaction(async (tx) => {
      expect(
        await h.repo.lockResearchTerminalExecution(
          tx as unknown as AppTxExecutor,
          {
            workspaceId: f.workspaceId,
            jobId: f.jobId,
          },
        ),
      ).toBeNull();
      await expect(
        h.repo.cancelResearchJob(
          tx as unknown as AppTxExecutor,
          f.workspaceId,
          f.jobId,
        ),
      ).rejects.toMatchObject({
        code: "unavailable",
        reason: "pilot_research_cancel_unavailable",
      });
    });
    expect(await snapshot(f)).toEqual(before);
  });
  for (const method of [
    "cancelRevokedResearchExecution",
    "failClaimedResearchExecution",
    "expireClaimedResearchExecution",
    "failResearchJob",
    "finishResearchJob",
  ] as const) {
    it(`direct legacy ${method} is a successful no-op on actual authorized pilot`, async () => {
      const f = await running();
      // Shorten only the mutable job lease after authorization's birth transaction;
      // this is controlled expiry scheduling, not a fabricated authorization.
      if (method === "expireClaimedResearchExecution")
        await h.client`UPDATE intelligence_research_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
      const row = await job(f);
      const before = await snapshot(f);
      await h.db.transaction(async (tx) => {
        const result = await h.repo[method](tx as unknown as AppTxExecutor, {
          workspaceId: f.workspaceId,
          jobId: f.jobId,
          requestedBy: f.actor.userId,
          provider: "tavily",
          type: "customer_sources",
          reservationId: row.billing_reference,
          attempt: row.attempt,
          fencingToken: row.fencing_token,
          beforeWrite: () => {},
          reason: "controlled_failure",
          results: [
            {
              result: {
                provider: "tavily",
                version: "v1",
                observations: [
                  {
                    title: "Must not persist",
                    url: "https://example.test/isolation",
                    excerpt: "Synthetic source",
                    externalId: "isolation",
                    observedAt: null,
                  },
                ],
                outcome: "succeeded",
              },
            },
          ],
          digestSecret: "controlled-isolation-digest",
          currentConfigRevision: revision,
        });
        expect(result).toEqual(
          method === "finishResearchJob"
            ? { committed: false, inserted: 0 }
            : false,
        );
      });
      expect(await snapshot(f)).toEqual(before);
    });
  }
  it("legacy expired selector and direct reconciler leave expired authorized pilot held", async () => {
    const f = await running();
    await h.client`UPDATE intelligence_research_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
    const before = await snapshot(f);
    await h.db.transaction(async (tx) => {
      expect(
        (
          await h.repo.expiredResearchJobs(tx as unknown as AppTxExecutor, 1000)
        ).map((r) => r.id),
      ).not.toContain(f.jobId);
      expect(
        await h.repo.reconcileExpiredResearchJob(
          tx as unknown as AppTxExecutor,
          f.workspaceId,
          f.jobId,
        ),
      ).toBe(false);
    });
    expect(await snapshot(f)).toEqual(before);
  });
  for (const changed of [false, true]) {
    it(`legacy queue cannot ${changed ? "cancel" : "reuse"} canonical pilot scope`, async () => {
      const f = await accepted();
      const row = await job(f);
      const before = await snapshot(f);
      await h.db.transaction(async (tx) => {
        await expect(
          h.repo.queueResearchJob(tx as unknown as AppTxExecutor, {
            id: randomUUID(),
            workspaceId: f.workspaceId,
            requestedBy: f.actor.userId,
            type: "customer_sources",
            provider: "tavily",
            configRevision: revision,
            scopeHash: row.scope_hash,
            query: "Canonical protocol isolation query",
            snapshots: [],
            generation: changed ? 2 : 1,
            reservationId:
              "historical-legacy-reference-not-new-pilot-admission",
          }),
        ).rejects.toMatchObject({
          code: "conflict",
          reason: "research_accounting_protocol_conflict",
        });
      });
      expect(await snapshot(f)).toEqual(before);
    });
  }
  it("historical legacy job remains selectable, claimable and terminal while pilot stays unchanged", async () => {
    const f = await accepted();
    const pilotBefore = await job(f);
    const id = randomUUID();
    // Commercial compatibility baseline: arbitrary legacy Billing reference is
    // intentionally historical and does not claim a new free-pilot admission.
    await h.db.transaction((tx) =>
      h.repo.queueResearchJob(tx as unknown as AppTxExecutor, {
        id,
        workspaceId: f.workspaceId,
        requestedBy: f.actor.userId,
        type: "customer_sources",
        provider: "tavily",
        configRevision: revision,
        scopeHash: `legacy-${id}`,
        query: "Historical legacy query",
        snapshots: [],
        generation: 1,
        reservationId: `legacy-${id}`,
      }),
    );
    await h.db.transaction(async (tx) => {
      expect(
        (
          await h.repo.runnableResearchJobs(
            tx as unknown as AppTxExecutor,
            1000,
          )
        ).map((r) => r.id),
      ).toContain(id);
      const claimed = await h.repo.claimResearchJob(
        tx as unknown as AppTxExecutor,
        f.workspaceId,
        id,
        revision,
      );
      expect(claimed).not.toBeNull();
      if (!claimed) throw new Error("legacy claim absent");
      expect(
        await h.repo.failResearchJob(tx as unknown as AppTxExecutor, {
          workspaceId: f.workspaceId,
          jobId: id,
          fencingToken: claimed.fencingToken,
          reason: "controlled_legacy_failure",
        }),
      ).toBe(true);
    });
    const [legacy] =
      await h.client`SELECT state,billing_state FROM intelligence_research_jobs WHERE workspace_id=${f.workspaceId} AND id=${id}`;
    expect(legacy).toEqual({ state: "failed", billing_state: "unknown" });
    expect(await job(f)).toEqual(pilotBefore);
    await h.client`SELECT intelligence_research_assert_family(${f.workspaceId}::uuid,${f.jobId}::uuid)`;
  });
});
