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

  async function processPaidInvoice(invoiceId: string) {
    const invoice = await stripe.retrieveInvoice(invoiceId);
    if (invoice.status !== "paid")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Stripe invoice is not authoritatively paid",
        true,
      );
    const subscriptionId =
      string(invoice.subscription) ??
      string(
        record(invoice.parent)?.subscription_details &&
          record(record(invoice.parent)?.subscription_details)?.subscription,
      );
    if (!subscriptionId)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Paid invoice has no subscription binding",
        true,
      );
    const subscription = await stripe.retrieveSubscription(subscriptionId);
    const metadata = record(subscription.metadata) ?? {};
    const intentId = string(metadata.billing_intent_id);
    const customerId = string(subscription.customer);
    const revision = Number.isSafeInteger(invoice.created)
      ? Number(invoice.created)
      : 0;
    const periods = record(subscription.items);
    const items = Array.isArray(periods?.data) ? periods.data : [];
    const item = record(items[0]);
    const periodStart =
      secondsDate(item?.current_period_start) ??
      secondsDate(subscription.current_period_start);
    const periodEnd =
      secondsDate(item?.current_period_end) ??
      secondsDate(subscription.current_period_end);
    if (!periodStart || !periodEnd || periodStart >= periodEnd || !customerId)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Stripe subscription service interval is incomplete",
        true,
      );

    const binding = await db.transaction(async (tx) => {
      const current = rows<{
        account_id: string;
        catalog_version: string;
        plan_key: string;
        target_key: string;
        state: string;
        provider_revision: string | null;
      }>(
        await tx.execute(sql`
        select s.account_id,s.catalog_version,s.plan_key,s.status as state,s.provider_revision
        from billing_subscriptions s where s.provider='stripe' and s.provider_subscription_id=${subscriptionId} for update`),
      )[0];
      if (current) {
        if (Number(current.provider_revision ?? "0") > revision)
          return { stale: true as const };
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
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Approved grant policy is missing or invalid",
          true,
        );
      }
      const status =
        subscription.cancel_at_period_end === true ? "cancel_at_end" : "active";
      const providerStatus = string(subscription.status) ?? "unknown";
      if (providerStatus !== "active" && providerStatus !== "trialing")
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Stripe subscription is not active for paid service",
          true,
        );
      const previous = rows<{ id: string; provider_revision: string | null }>(
        await tx.execute(
          sql`select id,provider_revision from billing_subscriptions where provider='stripe' and provider_subscription_id=${subscriptionId} for update`,
        ),
      )[0];
      if (previous && Number(previous.provider_revision ?? "0") > revision)
        return { stale: true as const, offer, subscriptionRowId: previous.id };
      if (previous) {
        await tx.execute(
          sql`update billing_subscriptions set status=${status},provider_customer_id=${customerId},catalog_version=${binding.catalogVersion},plan_key=${binding.targetKey},paid_period_start=${periodStart.toISOString()},paid_period_end=${periodEnd.toISOString()},cancel_at_end=${status === "cancel_at_end"},provider_revision=${String(revision)},updated_at=now() where id=${previous.id}`,
        );
      } else {
        await tx.execute(
          sql`insert into billing_subscriptions(account_id,provider,provider_customer_id,provider_subscription_id,status,catalog_version,plan_key,paid_period_start,paid_period_end,cancel_at_end,provider_revision) values(${binding.accountId},'stripe',${customerId},${subscriptionId},${status},${binding.catalogVersion},${binding.targetKey},${periodStart.toISOString()},${periodEnd.toISOString()},${status === "cancel_at_end"},${String(revision)})`,
        );
      }
      if (binding.intentId)
        await tx.execute(
          sql`update billing_checkout_intents set state='confirmed',provider_session_id=coalesce(provider_session_id,${string(subscription.latest_invoice)}),updated_at=now() where id=${binding.intentId}`,
        );
      return {
        stale: false as const,
        offer,
        subscriptionRowId: previous?.id ?? subscriptionId,
      };
    });
    if (offerAndSubscription.stale) return { stale: true, grants: 0 };

    const cadenceDates =
      offerAndSubscription.offer.grantCadence === "annual_monthly"
        ? annualGrantStarts(periodStart, periodEnd)
        : [periodStart];
    let issued = 0;
    for (const grantStart of cadenceDates) {
      const expiresAt =
        offerAndSubscription.offer.grantExpiresAfterDays === null
          ? null
          : new Date(
              grantStart.getTime() +
                offerAndSubscription.offer.grantExpiresAfterDays * 86_400_000,
            );
      const result = await grants.issueMonthlyGrant({
        accountId: binding.accountId,
        subscriptionId,
        providerInvoiceId: invoiceId,
        periodStart,
        periodEnd,
        grantStart,
        units: BigInt(offerAndSubscription.offer.monthlyCredits),
        expiresAt,
        sourceHash: `${String(invoice.id)}:${String(invoice.created)}`,
      });
      if (!result.replay) issued += 1;
    }
    return { stale: false, grants: issued };
  }

  async function reconcileSubscription(
    subscriptionId: string,
    revision: number,
  ) {
    const subscription = await stripe.retrieveSubscription(subscriptionId);
    const customerId = string(subscription.customer);
    const items = record(subscription.items);
    const firstItem = record(Array.isArray(items?.data) ? items.data[0] : null);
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
    const status =
      state === "canceled" || state === "incomplete_expired"
        ? "canceled"
        : state === "past_due" || state === "unpaid"
          ? "past_due"
          : state === "active" || state === "trialing"
            ? subscription.cancel_at_period_end === true
              ? "cancel_at_end"
              : "active"
            : state === "incomplete"
              ? "pending"
              : "unknown";
    const metadata = record(subscription.metadata) ?? {};
    const intentId = string(metadata.billing_intent_id);
    return db.transaction(async (tx) => {
      const current = rows<{
        id: string;
        account_id: string;
        catalog_version: string;
        plan_key: string;
        provider_revision: string | null;
      }>(
        await tx.execute(
          sql`select id,account_id,catalog_version,plan_key,provider_revision from billing_subscriptions where provider='stripe' and provider_subscription_id=${subscriptionId} for update`,
        ),
      )[0];
      if (current && Number(current.provider_revision ?? "0") > revision)
        return { stale: true };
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
          sql`update billing_subscriptions set provider_customer_id=${customerId},status=${status},paid_period_start=${periodStart.toISOString()},paid_period_end=${periodEnd.toISOString()},cancel_at_end=${status === "cancel_at_end"},provider_revision=${String(revision)},updated_at=now() where id=${current.id}`,
        );
      } else {
        await tx.execute(
          sql`insert into billing_subscriptions(account_id,provider,provider_customer_id,provider_subscription_id,status,catalog_version,plan_key,paid_period_start,paid_period_end,cancel_at_end,provider_revision) values(${accountId},'stripe',${customerId},${subscriptionId},${status},${catalogVersion},${planKey},${periodStart.toISOString()},${periodEnd.toISOString()},${status === "cancel_at_end"},${String(revision)})`,
        );
      }
      return { stale: false, status };
    });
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
  return { processPaidInvoice, processInvoiceEvent };
}
