import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import { requireSocialReconciliationInTransaction } from "@/lib/jobs/social-reconciliation";
import type {
  SocialOperationId,
  SocialSettlementLocator,
} from "@/modules/creative/social-posts/application/ports";
import type { SocialRequestKey } from "@/modules/creative/social-posts/domain/contracts";
import type { createSocialReceipts } from "@/modules/creative/social-posts/infrastructure/social-receipts";
import { userId } from "@/modules/identity/domain/ids";
import { createSocialBillingPort } from "../application/consumer-contracts";
import { BillingError } from "../domain/contracts";
import { socialBillingIdentity } from "./identity-runtime";

type Receipts = Pick<
  ReturnType<typeof createSocialReceipts>,
  "lockEvidence" | "resolveEvidence"
>;

async function forbidden(): Promise<never> {
  throw new BillingError(
    "FORBIDDEN",
    "Social workers cannot fund new requests",
  );
}

// Reconstruct only the original key from the immutable quote binding. The
// service must never accept a caller's purpose, hashes, evidence or account.
async function operation(tx: AppTx, id: SocialOperationId) {
  type Bound = Omit<SocialRequestKey, "actor"> & { reservationId: string };
  const [row] = await tx.execute<Bound>(sql`
    SELECT b.workspace_id AS "workspaceId", b.operation_id AS "operationId",
      b.reservation_id AS "reservationId", b.context_id AS "contextId", b."use", b.target,
      b.purpose, b.input_hash AS "inputHash"
    FROM creative_social_operation_bindings b
    JOIN billing_operations o ON o.id::text=b.reservation_id AND o.quote_id=b.quote_id
      AND o.actor_id=b.actor_id::text AND o.workspace_id=b.workspace_id::text
    WHERE b.workspace_id=${id.workspaceId} AND b.actor_id=${id.actorId} AND b.operation_id=${id.operationId}`);
  if (!row)
    throw new BillingError("FORBIDDEN", "Social reservation unavailable");
  const { reservationId, ...request } = row;
  // The frozen Billing key uses Actor for interactive calls. Only its userId
  // enters the canonical payload here. The service context supplies all
  // authority; this projection cannot pass an interactive Identity check.
  const actor = { userId: userId(id.actorId) } as SocialRequestKey["actor"];
  return { key: { ...request, actor }, reservationId };
}

export function createSocialSettlement(receipts: Receipts) {
  function port(
    resolveLookupContext: Awaited<ReturnType<typeof socialBillingIdentity>>,
  ) {
    return createSocialBillingPort({
      authorization: {
        lockAuthorizedBillingScope: forbidden,
        authorizeOperation: forbidden,
        assertEntitled: forbidden,
        authorizeSettlement: forbidden,
      },
      resolveLookupContext,
      resolveEvidence: receipts.resolveEvidence,
    });
  }
  return {
    async lookup(tx: AppTx, service: ServiceCapability, id: SocialOperationId) {
      const authorize = await socialBillingIdentity(tx, {
        kind: "dispatch",
        service,
        id,
      });
      const { key, reservationId } = await operation(tx, id);
      const hold = await port(authorize).lookup(tx, key);
      if (hold && hold.reservationId !== reservationId)
        throw new BillingError("FORBIDDEN", "Social reservation changed");
      return hold;
    },
    async finish(
      tx: AppTx,
      service: ServiceCapability,
      locator: SocialSettlementLocator,
    ) {
      const proof = await requireSocialReconciliationInTransaction(
        tx,
        service,
        locator,
      );
      const authorize = await socialBillingIdentity(tx, {
        kind: "settle",
        id: locator,
        proof,
      });
      // Lock Creative evidence before Billing's canonical account/operation
      // prefix. The verifier only rereads the same rows in this transaction.
      await receipts.lockEvidence(tx, locator);
      const { key, reservationId } = await operation(tx, locator);
      if (reservationId !== locator.reservationId)
        throw new BillingError("FORBIDDEN", "Social reservation changed");
      return port(authorize).finish(
        tx,
        key,
        { reservationId },
        locator.evidenceId,
      );
    },
  };
}
