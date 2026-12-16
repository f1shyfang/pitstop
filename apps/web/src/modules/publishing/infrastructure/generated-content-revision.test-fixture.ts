/** Same genuine generated source, new owning annotation; no second capture/accounting. */
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import {
  type DeletionDatabase,
  mutationRequest,
} from "@/modules/creative/infrastructure/generated-output-deletion.native-fixture";
import {
  linkedData,
  observeProducedObjectReads,
  type produceLinkedSource,
} from "./linked-draft-workflow.test-fixture";
export async function appendDistributionAnnotation(
  db: DeletionDatabase,
  f: Awaited<ReturnType<typeof produceLinkedSource>>,
  caption: string,
) {
  const [head] =
    await db.client`SELECT version FROM creative_annotation_heads WHERE workspace_id=${f.id} AND variant_id=${f.variantId}`;
  const route = await import(
    "@/app/api/workspaces/[workspaceId]/creative/variants/[variantId]/annotations/route"
  );
  const { annotation } = await linkedData(
    await route.PATCH(
      mutationRequest(
        f,
        `variants/${f.variantId}/annotations`,
        { expectedVersion: head.version, caption, feedback: null },
        randomUUID(),
        "PATCH",
      ),
      { params: Promise.resolve({ variantId: f.variantId }) },
    ),
  );
  expect(annotation.revisionId).not.toBe(f.annotationId);
  expect(annotation.caption).toBe(caption);
  return annotation;
}
export async function generatedOriginalProof(
  db: DeletionDatabase,
  workspaceId: string,
) {
  const result: Record<string, unknown> = {};
  for (const table of [
    "creative_jobs",
    "creative_quotes",
    "creative_generation_receipts",
    "creative_media",
    "billing_pilot_creative_operations",
    "billing_pilot_generated_output_allocations",
    "billing_pilot_generated_output_effects",
    "billing_pilot_reservations",
    "billing_pilot_reservation_lines",
    "billing_pilot_usage",
  ]) {
    result[table] = JSON.parse(
      String(
        (
          await db.client`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS value FROM ${db.client(table)} t WHERE workspace_id=${workspaceId}`
        )[0].value,
      ),
    );
  }
  return result;
}

export type GeneratedSource = Awaited<ReturnType<typeof produceLinkedSource>>;
export function distributionCommand(
  f: GeneratedSource,
  annotationRevisionId: string,
  requestKey = randomUUID(),
) {
  return {
    requestKey,
    creativeVersionId: f.variantId,
    mediaId: f.mediaId,
    assetVersion: f.assetVersion,
    annotationRevisionId,
  };
}
export function distributionReview(
  f: GeneratedSource,
  caption: string,
  distributionRevisionId: string,
  draft: { id: string; expectedRevision: number },
) {
  return {
    requestKey: randomUUID(),
    draft,
    distributionRevisionId,
    creativeVersionId: f.variantId,
    mediaId: f.mediaId,
    assetVersion: f.assetVersion,
    campaignId: null,
    accountId: f.accountId,
    mode: "youtube_shorts",
    caption,
    audience: "public",
    disclosures: ["synthetic_media"],
    providerOptions: { madeForKids: false, notifySubscribers: false },
    localDateTime: new Date(Date.now() + 3000).toISOString().slice(0, 19),
    timeZone: "UTC",
  };
}

/** Exact produced object; only mutable retry timing advances after the actual approved due instant. */
export async function publishDistributionRevision(
  db: DeletionDatabase,
  f: GeneratedSource,
  transport: ReturnType<
    typeof import("./linked-draft-workflow.test-fixture").configureLinkedWorkflow
  >,
  reviewed: { placementId: string; snapshot: { scheduledAt: string } },
  caption: string,
) {
  const [job] =
    await db.client`SELECT id FROM publishing_jobs WHERE workspace_id=${f.id} AND placement_id=${reviewed.placementId}`;
  expect(job).toBeDefined();
  const runner = await import("@/app/api/internal/jobs/publishing/run/route");
  const run = () =>
    runner.POST(
      new Request(
        "https://creative-deletion.test.invalid/api/internal/jobs/publishing/run",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ maxJobs: 1 }),
        },
      ),
    );
  const reads = observeProducedObjectReads(transport);
  try {
    if (Date.parse(reviewed.snapshot.scheduledAt) > Date.now()) {
      const before = transport.publicationCalls.length;
      await linkedData(await run());
      expect(transport.publicationCalls).toHaveLength(before);
    }
    const wait = Math.max(
      0,
      Date.parse(reviewed.snapshot.scheduledAt) - Date.now() + 20,
    );
    expect(wait).toBeLessThan(4000);
    await new Promise((resolve) => setTimeout(resolve, wait));
    for (let attempt = 0; attempt < 5; attempt++) {
      await db.client`UPDATE publishing_jobs SET not_before=clock_timestamp() WHERE id=${job.id} AND status='waiting'`;
      await linkedData(await run());
      const [operation] =
        await db.client`SELECT state FROM publishing_pilot_post_operations WHERE workspace_id=${f.id} AND placement_id=${reviewed.placementId}`;
      if (operation?.state === "published") break;
    }
    const [operation] =
      await db.client`SELECT state,remote_id,final_outcome_id FROM publishing_pilot_post_operations WHERE workspace_id=${f.id} AND placement_id=${reviewed.placementId}`;
    expect(operation).toMatchObject({
      state: "published",
      remote_id: "owned-linked-public-video",
    });
    expect(operation.final_outcome_id).toBeTruthy();
    const [media] =
      await db.client`SELECT object_key FROM creative_media WHERE workspace_id=${f.id} AND id=${f.mediaId}`;
    expect(reads.reads.length).toBeGreaterThan(0);
    expect(reads.reads.every((read) => read.key === media.object_key)).toBe(
      true,
    );
    const starts = transport.publicationCalls.filter(
      (c) => c.method === "POST",
    );
    expect(starts).toHaveLength(1);
    expect(JSON.parse(starts[0].body ?? "{}")).toMatchObject({
      snippet: { title: caption.split("\n")[0], description: caption },
    });
    const uploads = transport.publicationCalls.filter(
      (c) => c.method === "PUT",
    );
    expect(uploads).toHaveLength(1);
    const object = [...transport.generation.objects.values()].find(
      (o) =>
        uploads[0].bytes &&
        Buffer.from(o.bytes).equals(Buffer.from(uploads[0].bytes)),
    );
    expect(object).toBeDefined();
    const count = transport.publicationCalls.length;
    await linkedData(await run());
    expect(transport.publicationCalls).toHaveLength(count);
    return operation;
  } finally {
    reads.restore();
  }
}

/** Generation proof stays unchanged while a new post consumes its own Publishing meter. */
export async function generationCaptureProof(
  db: DeletionDatabase,
  workspaceId: string,
) {
  const all = await generatedOriginalProof(db, workspaceId);
  for (const key of [
    "billing_pilot_reservations",
    "billing_pilot_reservation_lines",
    "billing_pilot_usage",
  ])
    delete all[key];
  all.creativeUsage = JSON.parse(
    String(
      (
        await db.client`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY meter),'[]'::jsonb)::text AS value FROM billing_pilot_usage t WHERE workspace_id=${workspaceId} AND meter LIKE 'creative.%'`
      )[0].value,
    ),
  );
  return all;
}
