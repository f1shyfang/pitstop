import "server-only";
import { createHash } from "node:crypto";
import { conflict, notFound } from "@/lib/api/errors";
import { appendAuditReturningId } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import "../application/audit";
import {
  CHILD_CREATE_PROTOCOL,
  type ChildCreateBody,
  type ChildCreateOperation,
  childCreateCommandText,
  childCreateReceiptSchema,
  stableChildCreateJson,
} from "../application/child-create-contract";
import {
  type ChildCreateStoredReceipt,
  currentCreatedChild,
  findChildCreateReceipt,
  insertChildCreateReceipt,
} from "./child-create-receipts";
import { createAd, createAdSet } from "./repository";

type Scope = {
  operation: ChildCreateOperation;
  requestKey: string;
  campaignId: string;
  adSetId: string | null;
};
function pathMatches(row: ChildCreateStoredReceipt, scope: Scope) {
  return (
    row.campaignId.toLowerCase() === scope.campaignId.toLowerCase() &&
    (scope.operation === "adset.create" ||
      row.adSetId.toLowerCase() === scope.adSetId?.toLowerCase())
  );
}
function wire(
  row: Pick<
    ChildCreateStoredReceipt,
    | "operation"
    | "requestKey"
    | "commandHash"
    | "adSetId"
    | "adId"
    | "campaignId"
    | "campaignRevisionAfterCreate"
  >,
) {
  return childCreateReceiptSchema.parse({
    protocol: CHILD_CREATE_PROTOCOL,
    operation: row.operation,
    requestKey: row.requestKey,
    commandHash: row.commandHash,
    childId: row.operation === "adset.create" ? row.adSetId : row.adId,
    campaignId: row.campaignId,
    adSetId: row.adSetId,
    campaignRevisionAfterCreate: row.campaignRevisionAfterCreate,
  });
}
/** Caller supplies the genuine current-owner workspace-locked AppTx. */
export async function readChildCreation(
  tx: AppTx,
  current: WorkspaceContext,
  scope: Scope,
) {
  const row = await findChildCreateReceipt(tx, {
    workspaceId: current.workspaceId,
    actorId: current.actor.userId,
    ...scope,
  });
  if (!row || !pathMatches(row, scope)) throw notFound();
  return wire(row);
}
export async function createChildOnce(
  tx: AppTx,
  current: WorkspaceContext,
  requestedScope: Scope,
  body: ChildCreateBody,
) {
  const scope = { ...requestedScope };
  const originalBody: ChildCreateBody = JSON.parse(stableChildCreateJson(body));
  if (
    (scope.operation === "ad.create" &&
      (!scope.adSetId || !("ad" in originalBody))) ||
    (scope.operation === "adset.create" &&
      (scope.adSetId !== null || !("adSet" in originalBody)))
  )
    throw conflict("Invalid creation command scope.");
  const workspaceId = current.workspaceId.toLowerCase(),
    actorId = current.actor.userId.toLowerCase(),
    campaignId = scope.campaignId.toLowerCase(),
    adSetId = scope.adSetId?.toLowerCase() ?? null;
  const commandHash = createHash("sha256")
    .update(
      childCreateCommandText({
        ...scope,
        workspaceId,
        actorId,
        campaignId,
        adSetId,
        body: originalBody,
      }),
    )
    .digest("hex");
  const existing = await findChildCreateReceipt(tx, {
    workspaceId,
    actorId,
    ...scope,
  });
  if (existing) {
    if (!pathMatches(existing, scope) || existing.commandHash !== commandHash)
      throw conflict("This creation key belongs to a different command.");
    return {
      ...(await currentCreatedChild(tx, existing)),
      creationReceipt: wire(existing),
      replayed: true,
    };
  }
  let receipt: ReturnType<typeof wire> | undefined;
  const beforeInsert = async (childId: string) => {
    const auditId = await appendAuditReturningId(tx, {
      workspaceId: current.workspaceId,
      actorUserId: current.actor.userId,
      actorKind: "user",
      action:
        scope.operation === "adset.create"
          ? "advertising.adset.created"
          : "advertising.ad.created",
      targetType: scope.operation === "adset.create" ? "ad_set" : "ad",
      targetId: childId,
      metadata: {},
    });
    const stored = {
      workspaceId,
      actorId,
      operation: scope.operation,
      requestKey: scope.requestKey,
      commandHash,
      campaignId,
      adSetId: scope.operation === "adset.create" ? childId : (adSetId ?? ""),
      adId: scope.operation === "ad.create" ? childId : null,
      expectedRevision: originalBody.expectedRevision,
      campaignRevisionAfterCreate: originalBody.expectedRevision + 1,
      auditId,
    };
    await insertChildCreateReceipt(tx, stored);
    receipt = wire(stored);
  };
  let child:
    | Awaited<ReturnType<typeof createAdSet>>
    | Awaited<ReturnType<typeof createAd>>;
  if (
    scope.operation === "adset.create" &&
    "adSet" in originalBody &&
    adSetId === null
  )
    child = await createAdSet(
      tx,
      workspaceId,
      campaignId,
      originalBody.expectedRevision,
      originalBody.adSet,
      beforeInsert,
    );
  else if (scope.operation === "ad.create" && "ad" in originalBody && adSetId)
    child = await createAd(
      tx,
      workspaceId,
      campaignId,
      adSetId,
      originalBody.expectedRevision,
      originalBody.ad,
      beforeInsert,
    );
  else throw conflict("Invalid creation command scope.");
  if (!receipt) throw Error("Creation receipt was not recorded.");
  return { ...child, creationReceipt: receipt, replayed: false };
}
