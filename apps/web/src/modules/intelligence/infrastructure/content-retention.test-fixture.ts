/** Actual source/Planning producers; only native timestamps are intentionally aged. */
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { withManualAuthoring } from "./manual-authoring.test-fixture";
import type { ResearchFixture } from "./pilot-research-protocol.test-fixture";
import {
  authorized,
  executor,
  link,
  seed,
} from "./planning-default-delivery.test-fixture";
export async function retainedContentFixture(h: ResearchFixture) {
  // Existing fixture's readiness/external account prerequisites are controlled;
  // manual source/citation/opportunity/link/correction and delivery remain real.
  const f = await seed(h);
  await link(h, f);
  await authorized(h, f.owner, (tx) =>
    h.repo.correctManualEvidence(executor(tx), f.workspaceId, f.evidence, 1, {
      excerpt:
        "Fresh current revision must not renew older retained private text",
    }),
  );
  const revisions =
    await h.client`SELECT revision,excerpt FROM intelligence_evidence_revisions WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence} ORDER BY revision`;
  expect(revisions).toHaveLength(2);
  return f;
}
export async function independentInsightFixture(h: ResearchFixture) {
  const f = await h.ownerFixture();
  const result = await authorized(h, f.owner, async (tx) => {
    const evidence = await h.repo.createManualEvidence(
      executor(tx),
      f.workspaceId,
      {
        excerpt: "Fresh cited evidence must survive independent insight expiry",
      },
    );
    const insight = await h.repo.createManualInsight(
      executor(tx),
      f.workspaceId,
      {
        kind: "customer",
        title: "Old independent interpretation",
        body: "Private independent insight body",
        sources: [{ evidenceId: String(evidence.id), revision: 1 }],
      },
    );
    return { evidenceId: String(evidence.id), insightId: String(insight.id) };
  });
  return { ...f, ...result };
}
export async function createOrdinaryReceipt(workspaceId: string) {
  const { POST } = await import(
    "@/app/api/intelligence/workspaces/[workspaceId]/evidence/route"
  );
  const key = randomUUID();
  const response = await withManualAuthoring(() =>
    POST(
      new Request(
        `http://127.0.0.1:1/api/intelligence/workspaces/${workspaceId}/evidence`,
        {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:1",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": key,
          },
          body: JSON.stringify({
            excerpt: "Fresh nonfinancial ordinary receipt source",
          }),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    ),
  );
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBeLessThan(300);
  return { key, body };
}
export async function simpleContent(
  h: ResearchFixture,
  owner?: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>,
  excerpt = `Owned retention ${randomUUID()}`,
) {
  const f = owner ?? (await h.ownerFixture());
  const e = await authorized(h, f.owner, (tx) =>
    h.repo.createManualEvidence(executor(tx), f.workspaceId, { excerpt }),
  );
  return { ...f, evidenceId: String(e.id), excerpt };
}
export async function actualCompetitorOriginal(
  h: ResearchFixture,
  bind: (id: string) => void,
) {
  const f = await h.ownerFixture();
  bind(f.actor.clerkUserId);
  const { getPilotStorageComposition } = await import(
    "@/lib/pilot-storage-composition"
  );
  const { PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION } = await import(
    "@/modules/identity/application/pilot-recovery"
  );
  await authorized(h, f.owner, (tx, current) =>
    getPilotStorageComposition().pilot.recoverPilotCompetitorCapacityInTransaction(
      tx,
      current,
      {
        operationId: randomUUID(),
        disclosureVersion: PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION,
      },
    ),
  );
  const { POST } = await import(
    "@/app/api/intelligence/workspaces/[workspaceId]/competitors/route"
  );
  const key = randomUUID(),
    body = {
      name: "Genuine protected receipt owner",
      website: "https://protected-retention.invalid",
    };
  const invoke = () =>
    POST(
      new Request(
        `http://127.0.0.1:1/api/intelligence/workspaces/${f.workspaceId}/competitors`,
        {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:1",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": key,
          },
          body: JSON.stringify(body),
        },
      ),
      { params: Promise.resolve({ workspaceId: f.workspaceId }) },
    );
  const response = await invoke(),
    result = await response.json();
  expect(response.status, JSON.stringify(result)).toBeLessThan(300);
  return { ...f, key, invoke, result };
}
