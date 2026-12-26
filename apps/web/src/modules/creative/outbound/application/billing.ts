import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { conflict } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import {
  createTransactionCreditLedger,
  lockSettlementScopeInTransaction,
} from "@/modules/billing/application/credit-ledger";
import type { BillingIdentityConsumerBoundary } from "@/modules/billing/infrastructure/identity-runtime";
import type { Scope } from "../infrastructure/drafts";
import {
  outboundJobs as jobs,
  outboundObligations as obligations,
} from "../infrastructure/schema";

export type Quote = {
  id: string;
  units: string;
  catalog: string;
  expiresAt: string;
};
export const action = "creative.outbound_generation";

// There is no outbound price in the shipped action registry. Require a
// separately supplied quote authority. Only the isolated test supplies one.
export type OutboundBilling = {
  identity: BillingIdentityConsumerBoundary;
  quote(tx: AppTx, scope: Scope, payload: string): Promise<Quote>;
};

export async function hold(
  tx: AppTx,
  billing: OutboundBilling,
  scope: Scope,
  payload: string,
  quote: Quote,
  jobId: string,
  requestId: string,
) {
  const identity = billing.identity;
  const context = await identity.resolveAuthorizedContext(tx, scope);
  if (
    !z.uuid().safeParse(quote.id).success ||
    typeof quote.units !== "string" ||
    typeof quote.catalog !== "string" ||
    !quote.catalog.trim() ||
    !z.iso.datetime().safeParse(quote.expiresAt).success ||
    Date.parse(quote.expiresAt) <= Date.now() ||
    !/^[1-9]\d{0,15}$/.test(quote.units) ||
    BigInt(quote.units) > BigInt("9000000000000000")
  )
    throw conflict();
  const reservation = await createTransactionCreditLedger(
    identity.authorization,
  ).reserveInTransaction(tx, context, {
    action,
    idempotencyKey: requestId,
    canonicalPayload: payload,
    quoteId: quote.id,
    cost: BigInt(quote.units),
    catalogVersion: quote.catalog,
  });
  if (reservation.replay || reservation.state !== "reserved") throw conflict();
  await tx.insert(obligations).values({
    ...scope,
    jobId,
    requestId,
    reservationId: reservation.operationId,
    quoteId: quote.id,
    quotedAmount: BigInt(quote.units),
    policyVersion: quote.catalog,
    action,
    state: "reserved",
    disposition: "pending",
  });
}

// Publication and capture share a commit. A failed write rolls back both.
// Release remains possible after the initiating member loses access.
export async function settle(
  tx: AppTx,
  identity: BillingIdentityConsumerBoundary,
  job: typeof jobs.$inferSelect,
  disposition: string,
) {
  const [obligation] = await tx
    .select()
    .from(obligations)
    .where(
      and(
        eq(obligations.workspaceId, job.workspaceId),
        eq(obligations.jobId, job.id),
        eq(obligations.actorId, job.actorId),
        eq(obligations.requestId, job.requestId),
      ),
    );
  if (obligation?.state !== "reserved" || obligation.action !== action)
    throw conflict();
  const scope = await lockSettlementScopeInTransaction(
    tx,
    obligation.reservationId,
    job,
  );
  if (
    scope.state !== "reserved" ||
    scope.action !== action ||
    scope.units !== String(obligation.quotedAmount)
  )
    throw conflict();
  const publish = disposition === "publish";
  const target = publish ? "captured" : "released";
  await createTransactionCreditLedger(
    identity.authorization,
  ).settleInTransaction(
    tx,
    obligation.reservationId,
    target,
    { evidenceId: job.id, authority: "outbound" },
    scope,
  );
  await tx
    .update(obligations)
    .set({
      state: target,
      disposition,
      publishedAt: publish ? new Date() : null,
    })
    .where(eq(obligations.id, obligation.id));
  await tx
    .update(jobs)
    .set({
      state: publish
        ? "succeeded"
        : disposition === "failed"
          ? "failed"
          : disposition === "blocked"
            ? "blocked"
            : "cancelled",
      disposition,
      leaseToken: null,
      leaseUntil: null,
      fence: job.fence + 1,
    })
    .where(eq(jobs.id, job.id));
}
