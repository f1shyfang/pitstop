/** Real native source producers; no invented capture, provider receipt or erased identity. */
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import { admitPilotSourceResearch } from "./pilot-research-admission";
import { createPilotResearchExecutionService } from "./pilot-research-execution";
import type { ResearchFixture } from "./pilot-research-protocol.test-fixture";
export const erasureDigestSecret =
  "controlled-erasure-native-digest-secret-000000000000000000";
const keyring = parseResearchKeyring(
  JSON.stringify({
    active: Buffer.alloc(32, 27).toString("base64url"),
    retained: [],
  }),
);
// Existing controlled test admission, not deployed privacy/provider policy.
const config = {
  metaReady: false,
  tavilyReady: true,
  analysisReady: false,
  workerReady: true,
  privacyReady: true,
  maxCompetitors: 10,
};
const revision = "c".repeat(64);
export type ControlledErasureSource = {
  id?: string;
  url: string;
  content: string;
  title: string;
};
export async function sourceOperation(
  h: ResearchFixture,
  source: ControlledErasureSource,
  owner?: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>,
  beforeResponse?: () => Promise<void>,
) {
  const f = owner ?? (await h.ownerFixture()),
    query = `Controlled erasure discovery ${randomUUID()}`,
    requestKey = randomUUID();
  const job = await h.db.transaction((tx) =>
    admitPilotSourceResearch({
      tx,
      current: f.owner,
      keyring,
      ports: h.runtime,
      command: { type: "customer_sources", query },
      requestKey,
      config,
      configRevision: revision,
      repository: h.repo,
    }),
  );
  let calls = 0;
  const execution = createPilotResearchExecutionService({
    db: h.db,
    ports: h.runtime,
    repository: h.repo,
    readConfiguration: () => ({ config, revision, keyring }),
    digestSecret: erasureDigestSecret,
    tavily: {
      apiKey: "controlled-no-live-key",
      timeoutMs: 1000,
      fetch: async () => {
        calls++;
        await beforeResponse?.();
        return new Response(JSON.stringify({ results: [source] }), {
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  });
  const run = () =>
    execution.execute({ workspaceId: f.workspaceId, jobId: job.id }, h.cap);
  return {
    ...f,
    jobId: job.id,
    query,
    source,
    run,
    execution,
    calls: () => calls,
  };
}
export async function capturedSource(
  h: ResearchFixture,
  source: ControlledErasureSource,
) {
  const f = await sourceOperation(h, source);
  expect(await f.run()).toEqual({
    state: "settled",
    jobId: f.jobId,
    decision: "capture",
  });
  expect(f.calls()).toBe(1);
  const [head] =
    await h.client`SELECT e.id,e.version,e.current_revision FROM intelligence_research_deliveries d JOIN intelligence_evidence e ON e.workspace_id=d.workspace_id AND e.id=d.evidence_id WHERE d.workspace_id=${f.workspaceId} AND d.job_id=${f.jobId}`;
  expect(head).toBeDefined();
  return {
    ...f,
    evidenceId: String(head.id),
    evidenceVersion: Number(head.version),
  };
}
export async function originalFinancialProof(
  h: ResearchFixture,
  jobId: string,
) {
  const [proof] =
    await h.client`SELECT to_jsonb(o) AS producer,to_jsonb(r) AS reservation,(SELECT jsonb_agg(to_jsonb(l) ORDER BY meter) FROM billing_pilot_reservation_lines l WHERE l.reservation_id=r.id) AS lines FROM intelligence_pilot_research_operations o JOIN billing_pilot_reservations r ON r.id=o.reservation_id WHERE o.job_id=${jobId}`;
  return proof;
}

export async function erasureSnapshot(h: ResearchFixture) {
  const tables =
    await h.client`SELECT tablename FROM pg_tables WHERE schemaname=${h.namespace} AND tablename<>'__drizzle_migrations' ORDER BY tablename`;
  const result: Record<string, { body: string; count: number }> = {};
  for (const table of tables) {
    const [row] =
      await h.client`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS body,count(*)::int AS count FROM ${h.client(String(table.tablename))} t`;
    result[String(table.tablename)] = {
      body: String(row.body),
      count: Number(row.count),
    };
  }
  return result;
}
export async function bareErasureOwner(h: ResearchFixture) {
  const actor = {
    userId: randomUUID(),
    clerkUserId: `owned-erasure-bare-${randomUUID()}`,
    sessionId: "owned-erasure-native",
  } as Actor;
  const workspaceId = randomUUID();
  await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${actor.userId},${actor.clerkUserId})`;
  await h.client.begin(async (tx) => {
    await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Owned unfunded erasure cascade fixture',${actor.userId})`;
    await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actor.userId})`;
  });
  const owner = await h.db.transaction((tx) =>
    requireWorkspaceInTransaction(tx, actor, workspaceId, "owner"),
  );
  return { actor, workspaceId, owner };
}
