import { sql } from "drizzle-orm";
import { BillingError } from "../domain/contracts";
import type { BillingDatabase, BillingTransaction } from "./credit-ledger";

export type VerifiedPaidInterval = {
  accountId: string;
  subscriptionId: string;
  providerInvoiceId: string;
  periodStart: Date;
  periodEnd: Date;
  grantStart: Date;
  units: bigint;
  expiresAt: Date | null;
  sourceHash: string;
};
export interface SubscriptionGrantAuthority {
  authorizeVerifiedInvoice(
    tx: BillingTransaction,
    interval: VerifiedPaidInterval,
  ): Promise<void>;
}
function rows<T>(result: unknown): T[] {
  return Array.isArray(result)
    ? (result as T[])
    : ((result as { rows?: T[] }).rows ?? []);
}

/** Calendar-month addition against the original anchor (Jan 31 -> Feb 28/29 -> Mar 31). */
export function anchoredMonth(anchor: Date, monthIndex: number): Date {
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth() + monthIndex;
  const targetFirst = new Date(
    Date.UTC(
      year,
      month,
      1,
      anchor.getUTCHours(),
      anchor.getUTCMinutes(),
      anchor.getUTCSeconds(),
      anchor.getUTCMilliseconds(),
    ),
  );
  const last = new Date(
    Date.UTC(targetFirst.getUTCFullYear(), targetFirst.getUTCMonth() + 1, 0),
  ).getUTCDate();
  targetFirst.setUTCDate(Math.min(anchor.getUTCDate(), last));
  return targetFirst;
}

export function annualGrantStarts(anchor: Date, paidEnd: Date): Date[] {
  const result: Date[] = [];
  for (let month = 0; month < 12; month += 1) {
    const start = anchoredMonth(anchor, month);
    if (start >= paidEnd) break;
    result.push(start);
  }
  return result;
}

export function createSubscriptionGrantService(
  db: BillingDatabase,
  authority: SubscriptionGrantAuthority,
) {
  async function issueMonthlyGrant(interval: VerifiedPaidInterval) {
    if (
      interval.units <= BigInt(0) ||
      interval.periodStart >= interval.periodEnd ||
      interval.grantStart < interval.periodStart ||
      interval.grantStart >= interval.periodEnd
    )
      throw new BillingError("INVALID_INPUT", "Grant interval is invalid");
    return db.transaction(async (tx) => {
      await authority.authorizeVerifiedInvoice(tx, interval);
      const accounts = rows<{ id: string; financial_hold: boolean }>(
        await tx.execute(
          sql`select id,financial_hold from billing_accounts where id=${interval.accountId} for update`,
        ),
      );
      if (!accounts[0] || accounts[0].financial_hold)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Billing account is unavailable for grant issuance",
          true,
        );
      const subscription = rows<{
        account_id: string;
        status: string;
        paid_period_start: Date | string | null;
        paid_period_end: Date | string | null;
        cancel_at_end: boolean;
      }>(
        await tx.execute(
          sql`select account_id,status,paid_period_start,paid_period_end,cancel_at_end from billing_subscriptions where id=${interval.subscriptionId} for update`,
        ),
      )[0];
      if (
        !subscription ||
        subscription.account_id !== interval.accountId ||
        !["active", "cancel_at_end"].includes(subscription.status) ||
        !subscription.paid_period_start ||
        !subscription.paid_period_end ||
        interval.grantStart.getTime() <
          new Date(subscription.paid_period_start).getTime() ||
        interval.grantStart.getTime() >=
          new Date(subscription.paid_period_end).getTime()
      )
        throw new BillingError(
          "ENTITLEMENT_DENIED",
          "Grant is outside the verified paid service interval",
        );
      const sourceKey = `${interval.subscriptionId}:monthly`;
      const grantPeriod = interval.grantStart.toISOString();
      const inserted = rows<{ id: string }>(
        await tx.execute(sql`
        insert into billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available,expires_at)
        values(${interval.accountId},'subscription',${sourceKey},${grantPeriod},${interval.units.toString()},${interval.units.toString()},${interval.expiresAt?.toISOString() ?? null}::timestamptz)
        on conflict(account_id,origin_kind,origin_key,grant_period) do nothing returning id`),
      )[0];
      if (!inserted) {
        const existing = rows<{ id: string; units: string }>(
          await tx.execute(
            sql`select id,units::text from billing_credit_lots where account_id=${interval.accountId} and origin_kind='subscription' and origin_key=${sourceKey} and grant_period=${grantPeriod}`,
          ),
        )[0];
        if (!existing || existing.units !== interval.units.toString())
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Duplicate invoice grant conflicts with persisted economics",
          );
        return { lotId: existing.id, replay: true };
      }
      const grantLedgerKey = `${sourceKey}:${grantPeriod}`;
      await tx.execute(
        sql`insert into billing_ledger(account_id,event_kind,source_key,lot_id,units,metadata) values(${interval.accountId},'grant',${grantLedgerKey},${inserted.id},${interval.units.toString()},${JSON.stringify({ sourceHash: interval.sourceHash, providerInvoiceId: interval.providerInvoiceId })}::jsonb)`,
      );
      return { lotId: inserted.id, replay: false };
    });
  }
  return { issueMonthlyGrant };
}
