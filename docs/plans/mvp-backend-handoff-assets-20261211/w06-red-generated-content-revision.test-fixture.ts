/** Same genuine generated source, new owning annotation; no second capture/accounting. */
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import {
  type DeletionDatabase,
  mutationRequest,
} from "@/modules/creative/infrastructure/generated-output-deletion.native-fixture";
import {
  linkedData,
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
