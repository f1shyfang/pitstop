import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { POST as jobs } from "@/app/api/performance/jobs/route";
import { GET as analytics } from "@/app/api/workspaces/[workspaceId]/performance/analytics/route";
import { POST as createSource } from "@/app/api/workspaces/[workspaceId]/performance/sources/route";
import { POST as syncSource } from "@/app/api/workspaces/[workspaceId]/performance/sync/route";
import type { ResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

export async function runOAuthMetricsNativeFlow(input: {
  fixture: ResearchFixture;
  workspaceId: string;
  actorId: string;
  origin: string;
  provider: "youtube" | "meta";
  accountId: string;
  externalAccountId: string;
  upstreamBindingRevision: string;
  from: string;
  to: string;
  expectedMetrics: string[];
}) {
  const { fixture: h, workspaceId } = input;
  const request = (path: string, method = "GET", body?: unknown) =>
    new Request(
      `${input.origin}/api/workspaces/${workspaceId}/performance/${path}`,
      {
        method,
        headers: {
          origin: input.origin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
  const route = { params: Promise.resolve({ workspaceId }) };
  const data = async (response: Response) => {
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBeLessThan(300);
    return body.data;
  };
  const postingBefore =
    await h.client`SELECT to_jsonb(u) AS value FROM billing_pilot_usage u WHERE workspace_id=${workspaceId} AND meter='publishing.posts'`;
  const reservationsBefore =
    await h.client`SELECT id,state FROM billing_pilot_reservations WHERE workspace_id=${workspaceId} ORDER BY id`;
  const configured = await data(
    await createSource(
      request("sources", "POST", {
        provider: input.provider,
        upstreamAccountId: input.accountId,
      }),
      route,
    ),
  );
  expect(configured).toMatchObject({
    configurationRevision: 1,
    state: "active",
  });
  const [configuration] =
    await h.client`SELECT c.*,s.current_metrics_configuration_revision::text,s.metrics_configuration_version::text FROM performance_metrics_configurations c JOIN performance_sources s ON s.workspace_id=c.workspace_id AND s.id=c.source_id WHERE c.workspace_id=${workspaceId} AND c.source_id=${configured.sourceId}`;
  expect(configuration).toMatchObject({
    provider: input.provider,
    state: "active",
    upstream_account_id: input.accountId,
    external_account_id: input.externalAccountId,
    upstream_binding_revision: input.upstreamBindingRevision,
    configured_by: input.actorId,
    current_metrics_configuration_revision: "1",
    metrics_configuration_version: "1",
  });
  const queued = await data(
    await syncSource(
      request("sync", "POST", {
        sourceId: configured.sourceId,
        from: input.from,
        to: input.to,
      }),
      route,
    ),
  );
  expect(queued.status).toBe("queued");
  const completed = await data(
    await jobs(
      new Request(`${input.origin}/api/performance/jobs`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jobIds: [queued.id] }),
      }),
    ),
  );
  expect(completed.outcomes).toContainEqual(
    expect.objectContaining({ runId: queued.id, status: "succeeded" }),
  );
  const [run] =
    await h.client`SELECT status,configuration_revision::text,upstream_binding_revision,initiator_user_id FROM performance_sync_runs WHERE workspace_id=${workspaceId} AND id=${queued.id}`;
  expect(run).toMatchObject({
    status: "succeeded",
    configuration_revision: "1",
    upstream_binding_revision: input.upstreamBindingRevision,
    initiator_user_id: input.actorId,
  });
  const revisions =
    await h.client`SELECT r.id,r.metric,r.value::text,r.amount_minor::text,r.currency,r.configuration_revision::text,r.sync_run_id,r.definition_version FROM performance_metric_heads head JOIN performance_metric_revisions r ON r.workspace_id=head.workspace_id AND r.id=head.revision_id WHERE r.workspace_id=${workspaceId} AND r.source_id=${configured.sourceId} ORDER BY r.metric`;
  expect(revisions.map((r) => r.metric).sort()).toEqual(
    [...input.expectedMetrics].sort(),
  );
  expect(
    revisions.every(
      (r) =>
        r.configuration_revision === "1" &&
        r.sync_run_id === queued.id &&
        r.definition_version === configuration.definition_version,
    ),
  ).toBe(true);
  const coverage =
    await h.client`SELECT metric,configuration_revision::text,sync_run_id,complete FROM performance_coverage_segments WHERE workspace_id=${workspaceId} AND source_id=${configured.sourceId} ORDER BY metric`;
  expect(coverage.map((r) => r.metric).sort()).toEqual(
    [...input.expectedMetrics].sort(),
  );
  expect(
    coverage.every(
      (r) =>
        r.configuration_revision === "1" &&
        r.sync_run_id === queued.id &&
        r.complete === true,
    ),
  ).toBe(true);
  const summary = await data(
    await analytics(
      request(
        `analytics?from=${encodeURIComponent(input.from)}&to=${encodeURIComponent(input.to)}`,
      ),
      route,
    ),
  );
  expect(summary.sources).toContainEqual(
    expect.objectContaining({
      id: configured.sourceId,
      provider: input.provider,
      state: "active",
    }),
  );
  expect(
    await h.client`SELECT to_jsonb(u) AS value FROM billing_pilot_usage u WHERE workspace_id=${workspaceId} AND meter='publishing.posts'`,
  ).toEqual(postingBefore);
  expect(
    await h.client`SELECT id,state FROM billing_pilot_reservations WHERE workspace_id=${workspaceId} ORDER BY id`,
  ).toEqual(reservationsBefore);
  const [postingReservations] =
    await h.client`SELECT count(*)::int AS count FROM billing_pilot_reservation_lines l JOIN billing_pilot_reservations r ON r.id=l.reservation_id WHERE r.workspace_id=${workspaceId} AND l.meter='publishing.posts'`;
  expect(postingReservations.count).toBe(0);
  return { configured, run, revisions, coverage, summary };
}
