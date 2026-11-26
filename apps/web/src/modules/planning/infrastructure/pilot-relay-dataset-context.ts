import "server-only";
import { createHash } from "node:crypto";
import {
  GENERATION_SOURCE_POST_LIMIT,
  generationSourceIdentitySchema,
  loadGenerationSourceContext,
} from "@repo/datasets-infrastructure";
import { datasetConfiguration } from "@repo/env/datasets";
import { z } from "zod";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import { queryInTransaction } from "@/lib/db/query";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { resolveDatasetBindingInTransaction } from "@/modules/identity/application/dataset-bindings";

const sourceReceipt = generationSourceIdentitySchema.extend({
  excerptSha256: z.string().regex(/^[0-9a-f]{64}$/u),
});
const datasetReceiptSchema = z.strictObject({
  workspaceId: z.uuid(),
  datasetWorkspaceId: z.uuid(),
  bindingVersion: z.number().int().positive(),
  sources: z.array(sourceReceipt).min(1).max(GENERATION_SOURCE_POST_LIMIT),
});
export type PilotRelayDatasetReceipt = z.infer<typeof datasetReceiptSchema>;

async function requireDatasetScope(
  tx: AppTx,
  actor: Actor,
  workspaceId: string,
) {
  if (datasetConfiguration().enabled !== "true")
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Dataset context is unavailable.",
    );
  return resolveDatasetBindingInTransaction(tx, actor, workspaceId);
}

function receiptFor({
  excerpt,
  ...identity
}: Awaited<ReturnType<typeof loadGenerationSourceContext>>[number]) {
  return {
    ...identity,
    excerptSha256: createHash("sha256").update(excerpt, "utf8").digest("hex"),
  };
}

export async function collectPilotRelayDatasetContextInTransaction(
  tx: AppTx,
  actor: Actor,
  input: { workspaceId: string; query: string },
) {
  const scope = await requireDatasetScope(tx, actor, input.workspaceId);
  const sources = await loadGenerationSourceContext(queryInTransaction(tx), {
    kind: "keyword",
    workspaceId: scope.datasetWorkspaceId,
    query: input.query,
  });
  if (sources.length === 0)
    throw conflict("No eligible Dataset sources matched the request.");

  const receipt: PilotRelayDatasetReceipt = {
    workspaceId: scope.workspaceId,
    datasetWorkspaceId: scope.datasetWorkspaceId,
    bindingVersion: scope.bindingVersion,
    sources: sources.map(receiptFor),
  };
  return {
    receipt,
    membershipVersion: scope.membershipVersion,
    context: sources.map(({ postId, revisionId, excerpt }) => ({
      kind: "library" as const,
      sourceId: postId,
      sourceVersion: revisionId,
      text: excerpt,
    })),
  };
}

/** The viewer's current Dataset membership is checked independently of the
 * member who originally selected the sources. */
export async function assertPilotRelayDatasetSourcesCurrentInTransaction(
  tx: AppTx,
  actor: Actor,
  workspaceId: string,
  rawReceipt: unknown,
) {
  const receipt = datasetReceiptSchema.parse(rawReceipt);
  const scope = await requireDatasetScope(tx, actor, workspaceId);
  if (
    scope.workspaceId !== receipt.workspaceId ||
    scope.datasetWorkspaceId !== receipt.datasetWorkspaceId ||
    scope.bindingVersion !== receipt.bindingVersion
  )
    throw notFound();

  const current = await loadGenerationSourceContext(queryInTransaction(tx), {
    kind: "posts",
    workspaceId: scope.datasetWorkspaceId,
    postIds: receipt.sources.map(({ postId }) => postId),
  });
  const evidence = new Map(
    current.map((row) => [row.postId, canonicalJson(receiptFor(row))]),
  );
  if (
    evidence.size !== receipt.sources.length ||
    receipt.sources.some(
      (source) => evidence.get(source.postId) !== canonicalJson(source),
    )
  )
    throw notFound();
  return scope.membershipVersion;
}
