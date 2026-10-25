import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { BillingError } from "../domain/contracts";
import type { BillingDatabase, BillingTransaction } from "./credit-ledger";

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}
function minBigInt(a: bigint, b: bigint) {
  return a < b ? a : b;
}

export function referralAnniversary(anchor: Date): Date {
  const value = new Date(anchor);
  const year = value.getUTCFullYear() + 1;
  const month = value.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  value.setUTCFullYear(year, month, Math.min(value.getUTCDate(), lastDay));
  return value;
}

/** Allocate one settled invoice line over its eligible service overlap using integer arithmetic. */
export function eligibleNetMinor(input: {
  netMinor: bigint;
  lineStart: Date;
  lineEnd: Date;
  eligibleStart: Date;
  eligibleEnd: Date;
}): bigint {
  if (
    input.netMinor < BigInt(0) ||
    input.lineStart >= input.lineEnd ||
    input.eligibleStart >= input.eligibleEnd
  )
    return BigInt(0);
  const overlapStart = Math.max(
    input.lineStart.getTime(),
    input.eligibleStart.getTime(),
  );
  const overlapEnd = Math.min(
    input.lineEnd.getTime(),
    input.eligibleEnd.getTime(),
  );
  if (overlapEnd <= overlapStart) return BigInt(0);
  const totalMs = BigInt(input.lineEnd.getTime() - input.lineStart.getTime());
  const overlapMs = BigInt(overlapEnd - overlapStart);
  return (input.netMinor * overlapMs) / totalMs;
}

export function commissionMinor(
  netMinor: bigint,
  rateBasisPoints: number,
): bigint {
  if (
    !Number.isSafeInteger(rateBasisPoints) ||
    rateBasisPoints < 0 ||
    rateBasisPoints > 10_000 ||
    netMinor < BigInt(0)
  )
    throw new BillingError(
      "INVALID_INPUT",
      "Referral commission policy is invalid",
    );
  return (netMinor * BigInt(rateBasisPoints)) / BigInt(10_000);
}

export function cumulativeReversal(input: {
  commissionMinor: bigint;
  refundedNetMinor: bigint;
  originalNetMinor: bigint;
  previouslyReversedMinor: bigint;
}) {
  if (
    input.commissionMinor < BigInt(0) ||
    input.refundedNetMinor < BigInt(0) ||
    input.originalNetMinor <= BigInt(0)
  )
    throw new BillingError("INVALID_INPUT", "Referral reversal is invalid");
  const boundedRefund = minBigInt(
    input.refundedNetMinor,
    input.originalNetMinor,
  );
  const cumulative =
    (input.commissionMinor * boundedRefund) / input.originalNetMinor;
  return cumulative > input.previouslyReversedMinor
    ? cumulative - input.previouslyReversedMinor
    : BigInt(0);
}

export type ReferralPolicy = {
  attributionWindowDays: number;
  rateBasisPoints: number;
  enabled: boolean;
};
export interface ReferralAuthority {
  assertReferralPrincipal(
    tx: BillingTransaction,
    actorId: string,
  ): Promise<void>;
  verifyReferralCode(
    tx: BillingTransaction,
    codeHash: string,
  ): Promise<{
    valid: boolean;
    codeId: string;
    referrerActorId: string;
  } | null>;
  verifySettledInvoiceLine(
    tx: BillingTransaction,
    input: {
      referredCustomerId: string;
      invoiceId: string;
      lineId: string;
      currency: string;
      netMinor: string;
      lineStart: Date;
      lineEnd: Date;
      sourceHash: string;
    },
  ): Promise<{
    settled: true;
    serviceStart: Date;
    serviceEnd: Date;
    firstPaidStart: Date;
  }>;
}

export function createReferralAccounting(
  db: BillingDatabase,
  authority: ReferralAuthority,
  policy: ReferralPolicy | null,
) {
  async function attributeReferral(input: {
    code: string;
    referredCustomerId: string;
    now?: Date;
  }) {
    if (!policy?.enabled)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Referral attribution is not enabled",
        true,
      );
    if (
      !input.code ||
      input.code.length > 128 ||
      !input.referredCustomerId ||
      input.referredCustomerId.length > 256
    )
      throw new BillingError(
        "INVALID_INPUT",
        "Referral attribution is invalid",
      );
    const codeHash = createHash("sha256").update(input.code).digest("hex");
    const now = input.now ?? new Date();
    if (
      !Number.isInteger(policy.attributionWindowDays) ||
      policy.attributionWindowDays < 1 ||
      policy.attributionWindowDays > 90
    )
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Referral attribution window is not approved",
      );
    return db.transaction(async (tx) => {
      const prior = rows<{ id: string; referrer_actor_id: string }>(
        await tx.execute(
          sql`select id,referrer_actor_id from billing_referral_attributions where referred_customer_id=${input.referredCustomerId} for update`,
        ),
      )[0];
      if (prior) return { attributionId: prior.id, replay: true };
      const verified = await authority.verifyReferralCode(tx, codeHash);
      if (
        !verified?.valid ||
        verified.referrerActorId === input.referredCustomerId
      )
        throw new BillingError("INVALID_INPUT", "Referral code is invalid");
      const inserted = rows<{ id: string }>(
        await tx.execute(sql`
        insert into billing_referral_attributions(code_id,referrer_actor_id,referred_customer_id,attributed_at,qualifies_until,state)
        values(${verified.codeId},${verified.referrerActorId},${input.referredCustomerId},${now.toISOString()},${new Date(now.getTime() + policy.attributionWindowDays * 86_400_000).toISOString()},'attributed')
        on conflict(referred_customer_id) do nothing returning id`),
      )[0];
      if (!inserted) {
        const winner = rows<{ id: string }>(
          await tx.execute(
            sql`select id from billing_referral_attributions where referred_customer_id=${input.referredCustomerId}`,
          ),
        )[0];
        if (!winner)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Attribution winner is unavailable",
            true,
          );
        return { attributionId: winner.id, replay: true };
      }
      return { attributionId: inserted.id, replay: false };
    });
  }

  async function recordSettledInvoiceLine(input: {
    referredCustomerId: string;
    invoiceId: string;
    lineId: string;
    currency: string;
    netMinor: string;
    lineStart: Date;
    lineEnd: Date;
    sourceHash: string;
  }) {
    if (!policy?.enabled)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Referral accounting is not enabled",
        true,
      );
    if (
      !/^[A-Z]{3}$/.test(input.currency) ||
      !/^[1-9]\d{0,11}$/.test(input.netMinor) ||
      input.lineStart >= input.lineEnd
    )
      throw new BillingError("INVALID_INPUT", "Invoice line is invalid");
    return db.transaction(async (tx) => {
      const attribution = rows<{
        id: string;
        referrer_actor_id: string;
        attributed_at: Date | string;
        qualifies_until: Date | string;
        service_start: Date | string | null;
        service_end: Date | string | null;
      }>(
        await tx.execute(
          sql`select id,referrer_actor_id,attributed_at,qualifies_until,service_start,service_end from billing_referral_attributions where referred_customer_id=${input.referredCustomerId} for update`,
        ),
      )[0];
      if (
        !attribution ||
        new Date(attribution.attributed_at).getTime() >
          input.lineStart.getTime()
      )
        throw new BillingError(
          "ENTITLEMENT_DENIED",
          "Referral is outside its attribution window",
        );
      const paid = await authority.verifySettledInvoiceLine(tx, input);
      if (
        !attribution.service_start &&
        (paid.firstPaidStart < new Date(attribution.attributed_at) ||
          paid.firstPaidStart >= new Date(attribution.qualifies_until))
      )
        throw new BillingError(
          "ENTITLEMENT_DENIED",
          "First paid service began outside the referral attribution window",
        );
      const serviceStart = attribution.service_start
        ? new Date(attribution.service_start)
        : paid.firstPaidStart;
      const serviceEnd = attribution.service_end
        ? new Date(attribution.service_end)
        : referralAnniversary(paid.firstPaidStart);
      if (!attribution.service_start || !attribution.service_end) {
        await tx.execute(
          sql`update billing_referral_attributions set service_start=${serviceStart.toISOString()},service_end=${serviceEnd.toISOString()},state='qualified' where id=${attribution.id} and service_start is null`,
        );
      }
      const allocated = eligibleNetMinor({
        netMinor: BigInt(input.netMinor),
        lineStart: input.lineStart,
        lineEnd: input.lineEnd,
        eligibleStart: serviceStart,
        eligibleEnd: serviceEnd,
      });
      const commission = commissionMinor(allocated, policy.rateBasisPoints);
      const inserted = rows<{ id: string }>(
        await tx.execute(sql`
        insert into billing_referral_commissions(attribution_id,provider_invoice_id,invoice_line_id,currency,net_minor,commission_minor,rate_basis_points,source_hash,state)
        values(${attribution.id},${input.invoiceId},${input.lineId},${input.currency},${allocated.toString()},${commission.toString()},${policy.rateBasisPoints},${input.sourceHash},'accrued_unpaid')
        on conflict(attribution_id,provider_invoice_id,invoice_line_id) do nothing returning id`),
      )[0];
      if (!inserted) {
        const existing = rows<{
          id: string;
          net_minor: string;
          commission_minor: string;
          source_hash: string;
        }>(
          await tx.execute(
            sql`select id,net_minor::text,commission_minor::text,source_hash from billing_referral_commissions where attribution_id=${attribution.id} and provider_invoice_id=${input.invoiceId} and invoice_line_id=${input.lineId}`,
          ),
        )[0];
        if (
          !existing ||
          existing.net_minor !== allocated.toString() ||
          existing.commission_minor !== commission.toString() ||
          existing.source_hash !== input.sourceHash
        )
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Invoice line replay conflicts with stored referral accounting",
          );
        return {
          commissionId: existing.id,
          commissionMinor: existing.commission_minor,
          state: "accrued_unpaid",
          replay: true,
        };
      }
      return {
        commissionId: inserted.id,
        commissionMinor: commission.toString(),
        state: "accrued_unpaid",
        replay: false,
      };
    });
  }

  async function ownSummary(actorId: string) {
    if (!policy?.enabled)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Referral accounting is not enabled",
        true,
      );
    return db.transaction(async (tx) => {
      await authority.assertReferralPrincipal(tx, actorId);
      const totals = rows<{
        accrued_minor: string;
        reversed_minor: string;
        currency: string;
      }>(
        await tx.execute(sql`
        select coalesce(sum(c.commission_minor),0)::text accrued_minor,coalesce(sum(c.reversed_minor),0)::text reversed_minor,
          c.currency from billing_referral_attributions a join billing_referral_commissions c on c.attribution_id=a.id
        where a.referrer_actor_id=${actorId} group by c.currency order by c.currency`),
      );
      const counts = rows<{ referral_count: string; customer_count: string }>(
        await tx.execute(
          sql`select count(*)::text referral_count,count(distinct a.referred_customer_id) filter(where exists(select 1 from billing_referral_commissions c where c.attribution_id=a.id))::text customer_count from billing_referral_attributions a where referrer_actor_id=${actorId}`,
        ),
      )[0];
      return {
        currencies: totals,
        referralCount: counts?.referral_count ?? "0",
        customerCount: counts?.customer_count ?? "0",
        payoutStatus: "unavailable" as const,
        payoutAuthorityConfigured: false,
      };
    });
  }

  return { attributeReferral, recordSettledInvoiceLine, ownSummary };
}
