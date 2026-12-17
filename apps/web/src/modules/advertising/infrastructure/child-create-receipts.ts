import "server-only";
import { and, eq } from "drizzle-orm";
import { notFound } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import type { ChildCreateOperation } from "../application/child-create-contract";
import {
  advertisingAdSets,
  advertisingAds,
  advertisingChildCreateReceipts,
} from "./schema";
export type ChildCreateStoredReceipt =
  typeof advertisingChildCreateReceipts.$inferSelect;
export async function findChildCreateReceipt(
  tx: AppTx,
  scope: {
    workspaceId: string;
    actorId: string;
    operation: ChildCreateOperation;
    requestKey: string;
  },
) {
  const [receipt] = await tx
    .select()
    .from(advertisingChildCreateReceipts)
    .where(
      and(
        eq(advertisingChildCreateReceipts.workspaceId, scope.workspaceId),
        eq(advertisingChildCreateReceipts.actorId, scope.actorId),
        eq(advertisingChildCreateReceipts.operation, scope.operation),
        eq(advertisingChildCreateReceipts.requestKey, scope.requestKey),
      ),
    )
    .limit(1);
  return receipt;
}
export async function insertChildCreateReceipt(
  tx: AppTx,
  receipt: typeof advertisingChildCreateReceipts.$inferInsert,
) {
  await tx.insert(advertisingChildCreateReceipts).values(receipt);
}
export async function currentCreatedChild(
  tx: AppTx,
  receipt: ChildCreateStoredReceipt,
) {
  if (receipt.operation === "adset.create") {
    const [row] = await tx
      .select()
      .from(advertisingAdSets)
      .where(
        and(
          eq(advertisingAdSets.workspaceId, receipt.workspaceId),
          eq(advertisingAdSets.campaignId, receipt.campaignId),
          eq(advertisingAdSets.id, receipt.adSetId),
        ),
      )
      .limit(1);
    if (!row) throw notFound();
    return row;
  }
  if (!receipt.adId) throw notFound();
  const [row] = await tx
    .select()
    .from(advertisingAds)
    .where(
      and(
        eq(advertisingAds.workspaceId, receipt.workspaceId),
        eq(advertisingAds.campaignId, receipt.campaignId),
        eq(advertisingAds.adSetId, receipt.adSetId),
        eq(advertisingAds.id, receipt.adId),
      ),
    )
    .limit(1);
  if (!row) throw notFound();
  return row;
}
