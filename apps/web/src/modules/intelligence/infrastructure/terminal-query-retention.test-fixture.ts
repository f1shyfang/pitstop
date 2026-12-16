import { appendAudit } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import { assertServiceCapability } from "@/lib/jobs/service";
import { authorized, executor } from "./planning-default-delivery.test-fixture";
import {
  type ClaimedResearchExecution,
  expireResearchTerminal,
} from "./research-terminal";
import "./runtime";
import "./worker-runtime";
/** Real producers with controlled transport; timestamps are aged only by native tests. */
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import { admitPilotSourceResearch } from "./pilot-research-admission";
import { createPilotResearchExecutionService } from "./pilot-research-execution";
import type { ResearchFixture } from "./pilot-research-protocol.test-fixture";

const keyring = parseResearchKeyring(
  JSON.stringify({
    active: Buffer.alloc(32, 27).toString("base64url"),
    retained: [],
  }),
);
// Controlled source admission, not operational policy/provider approval.
const config = {
  metaReady: false,
  tavilyReady: true,
  analysisReady: false,
  workerReady: true,
  privacyReady: true,
  maxCompetitors: 10,
};
const revision = "c".repeat(64);
export async function pilotQueryFixture(
  h: ResearchFixture,
  outcome: "terminal" | "unknown" | "queued" | "cancelled" = "terminal",
  existingOwner?: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>,
) {
  const owner = existingOwner ?? (await h.ownerFixture()),
    query = `Synthetic owned terminal query ${randomUUID()}`,
    requestKey = randomUUID();
  const accept = () =>
    h.db.transaction((tx) =>
      admitPilotSourceResearch({
        tx,
        current: owner.owner,
        keyring,
        ports: h.runtime,
        command: { type: "customer_sources", query },
        requestKey,
        config,
        configRevision: revision,
        repository: h.repo,
      }),
    );
  const accepted = await accept();
  let calls = 0;
  const execution = createPilotResearchExecutionService({
    db: h.db,
    ports: h.runtime,
    repository: h.repo,
    readConfiguration: () => ({ config, revision, keyring }),
    digestSecret: "synthetic-terminal-query-native-digest-secret",
    tavily: {
      apiKey: "controlled-no-live-key",
      timeoutMs: 1000,
      fetch: async () => {
        calls++;
        if (outcome === "unknown")
          throw Error("Controlled actual lost provider response");
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "Owned synthetic source",
                url: "https://example.test/terminal-retention",
                content: "Synthetic controlled usable observation",
                id: randomUUID(),
              },
            ],
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      },
    },
  });
  const locator = { workspaceId: owner.workspaceId, jobId: accepted.id };
  if (outcome === "terminal")
    expect(await execution.execute(locator, h.cap)).toEqual({
      state: "settled",
      jobId: accepted.id,
      decision: "capture",
    });
  if (outcome === "unknown")
    expect(await execution.execute(locator, h.cap)).toEqual({
      state: "unknown",
      jobId: accepted.id,
    });
  if (outcome === "cancelled") await execution.cancel(locator, h.cap);
  return {
    ...owner,
    jobId: accepted.id,
    query,
    requestKey,
    accept,
    execution,
    locator,
    calls: () => calls,
  };
}

export async function legacyQueryFixture(
  h: ResearchFixture,
  outcome: "failed" | "cancelled" | "running" | "queued" = "failed",
) {
  const f = await h.ownerFixture(),
    jobId = randomUUID(),
    query = `Synthetic original legacy query ${randomUUID()}`;
  const references = await authorized(h, f.owner, async (tx) => {
    const a = await h.repo.createManualEvidence(executor(tx), f.workspaceId, {
        excerpt: "Owned first legacy reference",
      }),
      b = await h.repo.createManualEvidence(executor(tx), f.workspaceId, {
        excerpt: "Owned second legacy reference",
      });
    return [
      { id: String(a.id), version: 1 },
      { id: String(b.id), version: 1 },
    ];
  });
  const reservationId = `historical-opaque-native-${randomUUID()}`;
  await authorized(h, f.owner, async (tx) => {
    const generation = await h.repo.currentGeneration(
      executor(tx),
      f.workspaceId,
    );
    await h.repo.queueResearchJob(executor(tx), {
      id: jobId,
      workspaceId: f.workspaceId,
      requestedBy: f.actor.userId,
      type: "customer_sources",
      provider: "tavily",
      configRevision: revision,
      scopeHash: randomUUID(),
      snapshots: references,
      generation,
      reservationId,
      query,
    });
  });
  let execution: ClaimedResearchExecution | undefined;
  if (outcome !== "queued") {
    const claim = await authorized(h, f.owner, (tx) =>
      h.repo.claimResearchJob(executor(tx), f.workspaceId, jobId, revision),
    );
    if (!claim) throw Error("Actual legacy claim unavailable");
    execution = {
      workspaceId: f.workspaceId,
      jobId,
      requestedBy: f.actor.userId,
      type: "customer_sources",
      provider: "tavily",
      reservationId: claim.reservationId,
      attempt: claim.attempt,
      fencingToken: claim.fencingToken,
    };
    if (outcome === "failed") {
      const claimedExecution = execution;
      // Actual expired-lease terminal path; no invented provider failure or paid settlement.
      await h.client`UPDATE intelligence_research_jobs SET lease_until=CURRENT_TIMESTAMP-interval '1 second' WHERE workspace_id=${f.workspaceId} AND id=${jobId}`;
      expect(
        await h.db.transaction((tx) =>
          expireResearchTerminal({
            tx: executor(tx),
            capability: h.cap,
            repository: h.repo,
            execution: claimedExecution,
            audit: (auditTx, ws, id, result) =>
              appendAudit(auditTx as AppTx, {
                workspaceId: ws as never,
                actorUserId: null,
                actorKind: "system",
                action: `intelligence.research.${result}`,
                targetType: "research_job",
                targetId: id,
                metadata: { outcome: result },
              }),
          }),
        ),
      ).toBe(true);
    }
    if (outcome === "cancelled")
      await authorized(h, f.owner, (tx) =>
        h.repo.cancelResearchJob(executor(tx), f.workspaceId, jobId),
      );
  }
  return { ...f, jobId, query, references, reservationId, execution };
}

export async function clearQueriesInTransaction(
  h: ResearchFixture,
  tx: AppTx,
  shouldContinue = () => true,
) {
  const allowed = () => {
    assertServiceCapability(h.cap, "intelligence.jobs.run");
    return shouldContinue();
  };
  assertServiceCapability(h.cap, "intelligence.jobs.run");
  return h.repo.clearExpiredTerminalQueries(executor(tx), {
    shouldContinue: allowed,
    onCleared: (workspaceId, jobId) =>
      appendAudit(tx, {
        workspaceId: workspaceId as never,
        actorUserId: null,
        actorKind: "system",
        action: "intelligence.research.query_scrubbed",
        targetType: "research_job",
        targetId: jobId,
        metadata: { outcome: "cleared" },
      }),
  });
}

export async function retainedQueryProof(h: ResearchFixture) {
  const tables = [
    "billing_operations",
    "billing_allocations",
    "billing_credit_lots",
    "billing_pilot_reservations",
    "billing_pilot_reservation_lines",
    "billing_pilot_usage",
    "billing_pilot_settlement_evidence",
    "intelligence_pilot_research_operations",
    "intelligence_research_children",
    "intelligence_research_authorizations",
    "intelligence_research_finalities",
    "intelligence_research_deliveries",
    "intelligence_research_aggregates",
    "intelligence_research_request_bindings",
    "intelligence_mutation_receipts",
  ];
  const proof: Record<string, string> = {};
  for (const table of tables) {
    const [r] =
      await h.client`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS body FROM ${h.client(table)} t`;
    proof[table] = String(r.body);
  }
  return proof;
}
