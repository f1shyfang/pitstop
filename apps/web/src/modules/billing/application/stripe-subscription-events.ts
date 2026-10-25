import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { BillingError } from "../domain/contracts";
import type { StripeAdapter } from "../infrastructure/stripe-adapter";
import type { BillingDatabase } from "./credit-ledger";
import type { SubscriptionGrantAuthority } from "./subscriptions";
import {
  annualGrantStarts,
  createSubscriptionGrantService,
} from "./subscriptions";

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}
function secondsDate(value: unknown): Date | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? new Date(value * 1000)
    : null;
}
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}
function string(value: unknown) {
  return typeof value === "string" ? value : null;
}

type ApprovedOffer = {
  key: string;
  amountMinor: string;
  currency: string;
  monthlyCredits: string;
  grantCadence: "monthly" | "annual_monthly";
  grantExpiresAfterDays: number | null;
};

/** Handles only provider-authenticated invoice.paid evidence; subscription completion alone never grants credits. */
export function createStripeSubscriptionEventProcessor(
  db: BillingDatabase,
  stripe: StripeAdapter,
  grantAuthority: SubscriptionGrantAuthority,
) {
  const grants = createSubscriptionGrantService(db, grantAuthority);

  async function claimSubscriptionLease(subscriptionId: string) {
    const token = randomUUID();
    const claimed = await db.transaction(
      async (tx) =>
        rows<{ lease_token: string }>(
          await tx.execute(sql`
        insert into billing_provider_reconciliation_leases(provider,resource_id,lease_token,lease_until)
        values('stripe',${subscriptionId},${token},now()+interval '30 seconds')
        on conflict(provider,resource_id) do update
          set lease_token=excluded.lease_token,lease_until=excluded.lease_until
          where billing_provider_reconciliation_leases.lease_until <= now()
        returning lease_token`),
        )[0],
    );
    if (!claimed || claimed.lease_token !== token)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Stripe subscription is already being reconciled",
        true,
      );
    return token;
  }

  async function assertSubscriptionLease(
    tx: { execute(query: ReturnType<typeof sql>): Promise<unknown> },
    subscriptionId: string,
    token: string,
  ) {
    const lease = rows<{ lease_token: string; lease_until: Date | string }>(
      await tx.execute(sql`
        select lease_token,lease_until from billing_provider_reconciliation_leases
        where provider='stripe' and resource_id=${subscriptionId} for update`),
    )[0];
    if (
      !lease ||
      lease.lease_token !== token ||
      new Date(lease.lease_until).getTime() <= Date.now()
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Stripe subscription reconciliation lease expired",
        true,
      );
  }

  async function releaseSubscriptionLease(
    subscriptionId: string,
    token: string,
  ) {
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        delete from billing_provider_reconciliation_leases
        where provider='stripe' and resource_id=${subscriptionId} and lease_token=${token}`);
    });
  }

  async function processPaidInvoice(invoiceId: string) {
    const preflight = await stripe.retrieveInvoice(invoiceId);
    if (preflight.status !== "paid")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Stripe invoice is not authoritatively paid",
        true,
      );
    const subscriptionId =
      string(preflight.subscription) ??
      string(
        record(preflight.parent)?.subscription_details &&
          record(record(preflight.parent)?.subscription_details)?.subscription,
      );
    if (!subscriptionId)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Paid invoice has no subscription binding",
        true,
      );
    const leaseToken = await claimSubscriptionLease(subscriptionId);
    try {
      const invoice = await stripe.retrieveInvoice(invoiceId);
      if (invoice.status !== "paid")
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Stripe invoice is not paid",
          true,
        );
      const observedSubscriptionId =
        string(invoice.subscription) ??
        string(
          record(record(invoice.parent)?.subscription_details)?.subscription,
        );
      if (observedSubscriptionId !== subscriptionId)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Invoice subscription binding changed",
          true,
        );
      const subscription = await stripe.retrieveSubscription(subscriptionId);
      const metadata = record(subscription.metadata) ?? {};
      const intentId = string(metadata.billing_intent_id);
      const customerId = string(subscription.customer);
      if (!customerId)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Stripe subscription customer binding is incomplete",
          true,
        );

      const binding = await db.transaction(async (tx) => {
        await assertSubscriptionLease(tx, subscriptionId, leaseToken);
        const current = rows<{
          account_id: string;
          catalog_version: string;
          plan_key: string;
          target_key: string;
          state: string;
        }>(
          await tx.execute(sql`
        select s.account_id,s.catalog_version,s.plan_key,s.status as state
        from billing_subscriptions s where s.provider='stripe' and s.provider_subscription_id=${subscriptionId} for update`),
        )[0];
        if (current) {
          return {
            stale: false as const,
            accountId: current.account_id,
            catalogVersion: current.catalog_version,
            targetKey: current.plan_key,
            intentId,
          };
        }
        if (!intentId)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Stripe subscription lacks its immutable billing intent",
            true,
          );
        const intent = rows<{
          account_id: string;
          catalog_version: string;
          target_key: string;
          state: string;
        }>(
          await tx.execute(sql`
        select account_id,catalog_version,target_key,state from billing_checkout_intents where id=${intentId} for update`),
        )[0];
        if (
          !intent ||
          !["open", "creating", "unknown", "pending"].includes(intent.state)
        )
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Stripe subscription does not match a current billing intent",
            true,
          );
        return {
          stale: false as const,
          accountId: intent.account_id,
          catalogVersion: intent.catalog_version,
          targetKey: intent.target_key,
          intentId,
        };
      });
      if (binding.stale) return { stale: true, grants: 0 };

      const offerAndSubscription = await db.transaction(async (tx) => {
        await assertSubscriptionLease(tx, subscriptionId, leaseToken);
        const accounts = rows<{ financial_hold: boolean }>(
          await tx.execute(
            sql`select financial_hold from billing_accounts where id=${binding.accountId} for update`,
          ),
        )[0];
        if (!accounts)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Billing account binding is unavailable",
            true,
          );
        const catalog = rows<{
          snapshot: { offers?: ApprovedOffer[] };
          enabled_at: Date | string | null;
          approved_at: Date | string | null;
          approved_by: string | null;
        }>(
          await tx.execute(
            sql`select snapshot,enabled_at,approved_at,approved_by from billing_catalog_versions where version=${binding.catalogVersion} for share`,
          ),
        )[0];
        const offer = catalog?.snapshot.offers?.find(
          (candidate) => candidate.key === binding.targetKey,
        );
        if (
          !catalog?.enabled_at ||
          !catalog.approved_at ||
          !catalog.approved_by ||
          !offer ||
          !/^[1-9]\d{0,15}$/.test(offer.monthlyCredits) ||
          !["monthly", "annual_monthly"].includes(offer.grantCadence) ||
          (offer.grantExpiresAfterDays !== null &&
            (!Number.isInteger(offer.grantExpiresAfterDays) ||
              offer.grantExpiresAfterDays < 1 ||
              offer.grantExpiresAfterDays > 3660))
        ) {
          await tx.execute(
            sql`update billing_accounts set financial_hold=true,version=version+1 where id=${binding.accountId}`,
          );
          return { stale: false as const, invalid: true as const };
        }
        const status =
          subscription.cancel_at_period_end === true
            ? "cancel_at_end"
            : "active";
        const providerStatus = string(subscription.status) ?? "unknown";
        if (providerStatus !== "active")
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Stripe subscription is not active for paid service",
            true,
          );
        const amountMinor = offer.amountMinor;
        const currency =
          typeof invoice.currency === "string"
            ? invoice.currency.toUpperCase()
            : "";
        const paid = invoice.amount_paid;
        const configuredPrice = stripe.configuredPriceId(binding.targetKey);
        const invoiceLines = record(invoice.lines);
        const lineData = Array.isArray(invoiceLines?.data)
          ? invoiceLines.data
          : [];
        const matchingLine = lineData.map(record).find((line) => {
          if (!line) return false;
          const pricing = record(line.pricing);
          const details = record(pricing?.price_details);
          const price = details?.price;
          return (
            (string(record(price)?.id) ?? string(price)) === configuredPrice
          );
        });
        const linePeriod = record(matchingLine?.period);
        const periodStart = secondsDate(linePeriod?.start);
        const periodEnd = secondsDate(linePeriod?.end);
        const lineAmount = matchingLine?.amount;
        if (
          !configuredPrice ||
          !/^(0|[1-9]\d{0,11})$/.test(amountMinor) ||
          !/^[A-Z]{3}$/.test(offer.currency) ||
          currency !== offer.currency ||
          typeof paid !== "number" ||
          !Number.isSafeInteger(paid) ||
          String(paid) !== amountMinor ||
          typeof lineAmount !== "number" ||
          !Number.isSafeInteger(lineAmount) ||
          String(lineAmount) !== amountMinor ||
          !periodStart ||
          !periodEnd ||
          periodStart >= periodEnd
        ) {
          await tx.execute(sql`
          update billing_accounts set financial_hold=true,version=version+1 where id=${binding.accountId}`);
          return { stale: false as const, invalid: true as const };
        }
        const otherLive = rows<{ id: string }>(
          await tx.execute(sql`
        select id from billing_subscriptions where account_id=${binding.accountId}
          and coalesce(provider_subscription_id,'')<>${subscriptionId}
          and status in ('pending','active','past_due','cancel_at_end','unknown')
        for update`),
        )[0];
        if (otherLive) {
          await tx.execute(sql`
          update billing_accounts set financial_hold=true,version=version+1 where id=${binding.accountId}`);
          return { stale: false as const, invalid: true as const };
        }
        const previous = rows<{
          id: string;
          provider_revision: string | null;
          paid_period_start: Date | string | null;
          paid_period_end: Date | string | null;
        }>(
          await tx.execute(
            sql`select id,provider_revision,paid_period_start,paid_period_end from billing_subscriptions where provider='stripe' and provider_subscription_id=${subscriptionId} for update`,
          ),
        )[0];
        if (
          previous?.paid_period_end &&
          new Date(previous.paid_period_end).getTime() > periodEnd.getTime()
        )
          return {
            stale: true as const,
            offer,
            subscriptionRowId: previous.id,
          };
        const localRevision = Number(previous?.provider_revision ?? "0") + 1;
        let subscriptionRowId = previous?.id;
        if (previous) {
          await tx.execute(
            sql`update billing_subscriptions set status=${status},provider_customer_id=${customerId},catalog_version=${binding.catalogVersion},plan_key=${binding.targetKey},paid_period_start=${periodStart.toISOString()},paid_period_end=${periodEnd.toISOString()},cancel_at_end=${status === "cancel_at_end"},provider_revision=${String(localRevision)},updated_at=now() where id=${previous.id}`,
          );
        } else {
          const inserted = rows<{ id: string }>(
            await tx.execute(sql`
          insert into billing_subscriptions(account_id,provider,provider_customer_id,provider_subscription_id,status,catalog_version,plan_key,paid_period_start,paid_period_end,cancel_at_end,provider_revision)
          values(${binding.accountId},'stripe',${customerId},${subscriptionId},${status},${binding.catalogVersion},${binding.targetKey},${periodStart.toISOString()},${periodEnd.toISOString()},${status === "cancel_at_end"},'1')
          returning id`),
          );
          subscriptionRowId = inserted[0]?.id;
        }
        if (!subscriptionRowId)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Internal subscription identifier was not persisted",
            true,
          );
        if (binding.intentId)
          await tx.execute(
            sql`update billing_checkout_intents set state='confirmed',provider_session_id=coalesce(provider_session_id,${string(subscription.latest_invoice)}),updated_at=now() where id=${binding.intentId}`,
          );
        return {
          stale: false as const,
          offer,
          subscriptionRowId,
          periodStart,
          periodEnd,
        };
      });
      if (offerAndSubscription.stale) {
        return { stale: true, grants: 0 };
      }
      if ("invalid" in offerAndSubscription && offerAndSubscription.invalid)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Invoice or subscription binding requires financial review",
          true,
        );

      const cadenceDates =
        offerAndSubscription.offer.grantCadence === "annual_monthly"
          ? annualGrantStarts(
              offerAndSubscription.periodStart,
              offerAndSubscription.periodEnd,
            )
          : [offerAndSubscription.periodStart];
      let scheduledGrants = 0;
      for (const grantStart of cadenceDates) {
        const expiresAt =
          offerAndSubscription.offer.grantExpiresAfterDays === null
            ? null
            : new Date(
                grantStart.getTime() +
                  offerAndSubscription.offer.grantExpiresAfterDays * 86_400_000,
              );
        const schedule = rows<{ id: string }>(
          await db.transaction(async (tx) => {
            const result = rows<{ id: string }>(
              await tx.execute(sql`
            insert into billing_subscription_grant_schedules(subscription_id,account_id,provider_invoice_id,period_start,period_end,grant_start,units,expires_at,source_hash,state)
            values(${offerAndSubscription.subscriptionRowId},${binding.accountId},${invoiceId},${offerAndSubscription.periodStart.toISOString()},${offerAndSubscription.periodEnd.toISOString()},${grantStart.toISOString()},${offerAndSubscription.offer.monthlyCredits},${expiresAt?.toISOString() ?? null},${`${String(invoice.id)}:${String(invoice.created)}`},'pending')
            on conflict(subscription_id,grant_start) do nothing returning id`),
            );
            const existing =
              result[0] ??
              rows<{ id: string }>(
                await tx.execute(sql`
            select id from billing_subscription_grant_schedules
            where subscription_id=${offerAndSubscription.subscriptionRowId} and grant_start=${grantStart.toISOString()}`),
              )[0];
            if (!existing)
              throw new BillingError(
                "RECONCILIATION_PENDING",
                "Grant schedule could not be persisted",
                true,
              );
            await tx.execute(sql`
            insert into billing_provider_outbox(account_id,kind,effect_key,payload,state,available_at)
            values(${binding.accountId},'subscription_grant_issue',${`subscription-grant:${existing.id}`},${JSON.stringify({ scheduleId: existing.id })}::jsonb,'pending',${grantStart.toISOString()})
            on conflict(effect_key) do nothing`);
            return [existing];
          }),
        );
        if (schedule.length) scheduledGrants += 1;
      }
      return { stale: false, grants: 0, scheduledGrants };
    } finally {
      await releaseSubscriptionLease(subscriptionId, leaseToken);
    }
  }

  async function reconcileSubscription(
    subscriptionId: string,
    _eventRevision: number,
  ) {
    const leaseToken = await claimSubscriptionLease(subscriptionId);
    try {
      const subscription = await stripe.retrieveSubscription(subscriptionId);
      const customerId = string(subscription.customer);
      const items = record(subscription.items);
      const firstItem = record(
        Array.isArray(items?.data) ? items.data[0] : null,
      );
      const periodStart =
        secondsDate(firstItem?.current_period_start) ??
        secondsDate(subscription.current_period_start);
      const periodEnd =
        secondsDate(firstItem?.current_period_end) ??
        secondsDate(subscription.current_period_end);
      if (!customerId || !periodStart || !periodEnd || periodStart >= periodEnd)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Stripe subscription interval is incomplete",
          true,
        );
      const state = string(subscription.status);
      const metadata = record(subscription.metadata) ?? {};
      const intentId = string(metadata.billing_intent_id);
      const result = await db.transaction(async (tx) => {
        await assertSubscriptionLease(tx, subscriptionId, leaseToken);
        const current = rows<{
          id: string;
          account_id: string;
          catalog_version: string;
          plan_key: string;
          provider_revision: string | null;
          status: string;
          paid_period_start: Date | string | null;
          paid_period_end: Date | string | null;
        }>(
          await tx.execute(
            sql`select id,account_id,catalog_version,plan_key,provider_revision,status,paid_period_start,paid_period_end from billing_subscriptions where provider='stripe' and provider_subscription_id=${subscriptionId} for update`,
          ),
        )[0];
        const localRevision = Number(current?.provider_revision ?? "0") + 1;
        const paidPeriodCurrent = Boolean(
          current?.paid_period_start &&
            current.paid_period_end &&
            new Date(current.paid_period_start).getTime() <= Date.now() &&
            new Date(current.paid_period_end).getTime() > Date.now() &&
            ["active", "cancel_at_end"].includes(current.status),
        );
        const status =
          state === "canceled" || state === "incomplete_expired"
            ? "canceled"
            : state === "past_due" || state === "unpaid"
              ? "past_due"
              : state === "active" && paidPeriodCurrent
                ? subscription.cancel_at_period_end === true
                  ? "cancel_at_end"
                  : "active"
                : state === "active" ||
                    state === "trialing" ||
                    state === "incomplete"
                  ? "pending"
                  : "unknown";
        let accountId = current?.account_id;
        let catalogVersion = current?.catalog_version;
        let planKey = current?.plan_key;
        if (!current) {
          if (!intentId)
            throw new BillingError(
              "RECONCILIATION_PENDING",
              "Subscription is not bound to a billing intent",
              true,
            );
          const intent = rows<{
            account_id: string;
            catalog_version: string;
            target_key: string;
            state: string;
          }>(
            await tx.execute(
              sql`select account_id,catalog_version,target_key,state from billing_checkout_intents where id=${intentId} for update`,
            ),
          )[0];
          if (
            !intent ||
            !["open", "creating", "unknown", "pending", "confirmed"].includes(
              intent.state,
            )
          )
            throw new BillingError(
              "RECONCILIATION_PENDING",
              "Subscription billing intent is invalid",
              true,
            );
          accountId = intent.account_id;
          catalogVersion = intent.catalog_version;
          planKey = intent.target_key;
        }
        if (!accountId || !catalogVersion || !planKey)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Subscription billing binding is incomplete",
            true,
          );
        if (current) {
          await tx.execute(
            sql`update billing_subscriptions set provider_customer_id=${customerId},status=${status},cancel_at_end=${status === "cancel_at_end"},provider_revision=${String(localRevision)},updated_at=now() where id=${current.id}`,
          );
        } else {
          await tx.execute(
            sql`insert into billing_subscriptions(account_id,provider,provider_customer_id,provider_subscription_id,status,catalog_version,plan_key,paid_period_start,paid_period_end,cancel_at_end,provider_revision) values(${accountId},'stripe',${customerId},${subscriptionId},${status},${catalogVersion},${planKey},null,null,false,'1')`,
          );
        }
        return { stale: false, status };
      });
      return result;
    } finally {
      await releaseSubscriptionLease(subscriptionId, leaseToken);
    }
  }

  async function processInvoiceEvent(inboxId: string) {
    const inbox = await db.transaction(
      async (tx) =>
        rows<{
          payload: Record<string, unknown>;
          event_type: string;
          processed_at: Date | string | null;
        }>(
          await tx.execute(
            sql`select payload,event_type,processed_at from billing_provider_inbox where id=${inboxId} and provider='stripe' for update`,
          ),
        )[0],
    );
    if (!inbox)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Stripe inbox event was not found",
        true,
      );
    if (inbox.processed_at) return { replay: true, grants: 0 };
    const data = record(inbox.payload.data);
    const object = record(data?.object);
    let result: { stale?: boolean; grants?: number } = {
      stale: true,
      grants: 0,
    };
    const created = Number.isSafeInteger(inbox.payload.created)
      ? Number(inbox.payload.created)
      : 0;
    if (
      inbox.event_type === "invoice.paid" ||
      inbox.event_type === "invoice.payment_failed"
    ) {
      const invoiceId = string(object?.id);
      if (!invoiceId?.startsWith("in_"))
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Stripe inbox item is not a valid invoice",
          true,
        );
      if (inbox.event_type === "invoice.paid")
        result = await processPaidInvoice(invoiceId);
      else {
        const invoice = await stripe.retrieveInvoice(invoiceId);
        const subscriptionId =
          string(invoice.subscription) ??
          string(
            record(record(invoice.parent)?.subscription_details)?.subscription,
          );
        if (subscriptionId)
          result = await reconcileSubscription(subscriptionId, created);
      }
    } else if (inbox.event_type.startsWith("customer.subscription.")) {
      const subscriptionId = string(object?.id);
      if (!subscriptionId?.startsWith("sub_"))
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Stripe subscription event is invalid",
          true,
        );
      result = await reconcileSubscription(subscriptionId, created);
    }
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`update billing_provider_inbox set processed_at=now(),attempts=attempts+1 where id=${inboxId} and processed_at is null`,
      );
    });
    return { replay: false, ...result };
  }

  async function processScheduledGrant(scheduleId: string) {
    const schedule = await db.transaction(async (tx) => {
      const [row] = rows<{
        id: string;
        subscription_id: string;
        account_id: string;
        provider_invoice_id: string;
        period_start: Date | string;
        period_end: Date | string;
        grant_start: Date | string;
        units: string | number | bigint;
        expires_at: Date | string | null;
        source_hash: string;
        state: string;
      }>(
        await tx.execute(sql`
        select * from billing_subscription_grant_schedules where id=${scheduleId} for update`),
      );
      if (!row)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Grant schedule is missing",
          true,
        );
      if (row.state === "issued") return { ...row, replay: true as const };
      if (new Date(row.grant_start).getTime() > Date.now())
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Grant period has not started",
          true,
        );
      const [subscription] = rows<{
        account_id: string;
        status: string;
        paid_period_start: Date | string | null;
        paid_period_end: Date | string | null;
      }>(
        await tx.execute(sql`
        select account_id,status,paid_period_start,paid_period_end from billing_subscriptions
        where id=${row.subscription_id} for update`),
      );
      const [account] = rows<{ financial_hold: boolean }>(
        await tx.execute(sql`
        select financial_hold from billing_accounts where id=${row.account_id} for update`),
      );
      if (
        !subscription ||
        subscription.account_id !== row.account_id ||
        !["active", "cancel_at_end"].includes(subscription.status) ||
        !subscription.paid_period_start ||
        !subscription.paid_period_end ||
        new Date(row.grant_start).getTime() <
          new Date(subscription.paid_period_start).getTime() ||
        new Date(row.grant_start).getTime() >=
          new Date(subscription.paid_period_end).getTime() ||
        !account ||
        account.financial_hold
      )
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Paid service interval is no longer grantable",
          true,
        );
      return { ...row, replay: false as const };
    });
    if (schedule.replay) return { replay: true };
    const result = await grants.issueMonthlyGrant({
      accountId: schedule.account_id,
      subscriptionId: schedule.subscription_id,
      providerInvoiceId: schedule.provider_invoice_id,
      periodStart: new Date(schedule.period_start),
      periodEnd: new Date(schedule.period_end),
      grantStart: new Date(schedule.grant_start),
      units: BigInt(schedule.units),
      expiresAt: schedule.expires_at ? new Date(schedule.expires_at) : null,
      sourceHash: schedule.source_hash,
    });
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        update billing_subscription_grant_schedules set state='issued'
        where id=${schedule.id} and state='pending'`);
    });
    return { replay: result.replay };
  }
  return { processPaidInvoice, processInvoiceEvent, processScheduledGrant };
}
