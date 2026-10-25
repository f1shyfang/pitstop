import { sql } from "drizzle-orm";
import type { WorkspaceContext } from "../domain/contracts";
import { BillingError } from "../domain/contracts";
import type { StripeAdapter } from "../infrastructure/stripe-adapter";
import type {
  BillingAuthorizationPort,
  BillingDatabase,
  BillingTransaction,
} from "./credit-ledger";

function rows<T>(result: unknown): T[] {
  return Array.isArray(result)
    ? (result as T[])
    : ((result as { rows?: T[] }).rows ?? []);
}
type SubscriptionAuth = BillingAuthorizationPort & {
  assertBillingAdministrator(
    tx: BillingTransaction,
    context: WorkspaceContext,
    accountId: string,
  ): Promise<void>;
};

export function createSubscriptionCheckoutService(
  db: BillingDatabase,
  auth: SubscriptionAuth,
  stripe: StripeAdapter | null,
) {
  async function startCheckout(
    context: WorkspaceContext,
    input: { catalogKey: string; idempotencyKey: string },
  ) {
    if (
      !/^[a-zA-Z0-9:_-]{16,128}$/.test(input.idempotencyKey) ||
      !/^[a-zA-Z0-9:_-]{1,80}$/.test(input.catalogKey)
    )
      throw new BillingError("INVALID_INPUT", "Checkout request is invalid");
    return db.transaction((tx) =>
      startCheckoutInTransaction(tx, context, input),
    );
  }

  async function startCheckoutInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
    input: { catalogKey: string; idempotencyKey: string },
  ) {
    if (
      !/^[a-zA-Z0-9:_-]{16,128}$/.test(input.idempotencyKey) ||
      !/^[a-zA-Z0-9:_-]{1,80}$/.test(input.catalogKey)
    )
      throw new BillingError("INVALID_INPUT", "Checkout request is invalid");
    const scope = await auth.lockAuthorizedBillingScope(tx, context);
    await auth.assertBillingAdministrator(tx, context, scope.accountId);
    const replay = rows<{
      id: string;
      target_key: string;
      workspace_id: string;
      actor_id: string;
      state: string;
      checkout_url: string | null;
      idempotency_key: string;
    }>(
      await tx.execute(sql`
        select id,target_key,workspace_id,actor_id,state,checkout_url,idempotency_key from billing_checkout_intents
        where account_id=${scope.accountId} and idempotency_key=${input.idempotencyKey} for update`),
    )[0];
    if (replay) {
      if (
        replay.target_key !== input.catalogKey ||
        replay.workspace_id !== context.workspaceId ||
        replay.actor_id !== context.actorId
      )
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "Checkout key is bound to another scope or target",
        );
      return {
        intentId: replay.id,
        state: replay.state,
        checkoutUrl: replay.checkout_url,
        replay: true,
      };
    }
    if (!stripe)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Stripe checkout is not configured",
        true,
      );
    const account = rows<{ financial_hold: boolean }>(
      await tx.execute(
        sql`select financial_hold from billing_accounts where id=${scope.accountId} for update`,
      ),
    )[0];
    if (!account || account.financial_hold)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Billing account is on hold",
        true,
      );
    const target = rows<{
      version: string;
      snapshot: {
        offers?: Array<{ key?: string; providerPriceKey?: string }>;
      };
      enabled_at: Date | null;
    }>(
      await tx.execute(sql`
        select version,snapshot,enabled_at from billing_catalog_versions where enabled_at is not null order by enabled_at desc limit 1 for share`),
    )[0];
    if (
      !target?.enabled_at ||
      !target.snapshot.offers?.some(
        (offer) => offer.key === input.catalogKey && offer.providerPriceKey,
      )
    )
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Requested offer is not approved and enabled",
        true,
      );
    const active = rows<{ status: string; paid_period_end: Date | null }>(
      await tx.execute(sql`
        select status,paid_period_end from billing_subscriptions where account_id=${scope.accountId}
          and status in ('pending','active','past_due','cancel_at_end','unknown') for update`),
    )[0];
    if (active)
      throw new BillingError(
        "ENTITLEMENT_DENIED",
        "An existing subscription requires reconciliation or portal management",
      );
    const unresolved = rows<{
      id: string;
      target_key: string;
      workspace_id: string;
      actor_id: string;
      state: string;
      checkout_url: string | null;
      idempotency_key: string;
    }>(
      await tx.execute(sql`
        select id,target_key,workspace_id,actor_id,state,checkout_url,idempotency_key from billing_checkout_intents
        where account_id=${scope.accountId} and state in ('pending','creating','open','unknown') for update`),
    )[0];
    if (unresolved) {
      if (
        unresolved.target_key !== input.catalogKey ||
        unresolved.workspace_id !== context.workspaceId ||
        unresolved.actor_id !== context.actorId ||
        unresolved.idempotency_key !== input.idempotencyKey
      )
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "An unresolved checkout already targets a different offer or scope",
        );
      return {
        intentId: unresolved.id,
        state: unresolved.state,
        checkoutUrl: unresolved.checkout_url,
        replay: true,
      };
    }
    const inserted = rows<{ id: string }>(
      await tx.execute(sql`
        insert into billing_checkout_intents(account_id,workspace_id,actor_id,target_key,catalog_version,idempotency_key,state)
        values(${scope.accountId},${context.workspaceId},${context.actorId},${input.catalogKey},${target.version},${input.idempotencyKey},'pending') returning id`),
    )[0];
    await tx.execute(sql`
        insert into billing_provider_outbox(account_id,kind,effect_key,payload,state)
        values(${scope.accountId},'subscription_checkout_create',${`subscription:${inserted.id}`},${JSON.stringify({ intentId: inserted.id, accountId: scope.accountId, catalogKey: input.catalogKey })}::jsonb,'pending')`);
    return {
      intentId: inserted.id,
      state: "pending",
      checkoutUrl: null,
      replay: false,
    };
  }

  async function createCheckoutEffect(effect: {
    intentId: string;
    accountId: string;
    catalogKey: string;
  }) {
    if (!stripe)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Stripe checkout is not configured",
        true,
      );
    const intent = await db.transaction(async (tx) => {
      const row = rows<{
        id: string;
        account_id: string;
        target_key: string;
        catalog_version: string;
        state: string;
        checkout_url: string | null;
        updated_at: Date | string;
      }>(
        await tx.execute(
          sql`select id,account_id,target_key,catalog_version,state,checkout_url,updated_at from billing_checkout_intents where id=${effect.intentId} for update`,
        ),
      )[0];
      if (
        !row ||
        row.account_id !== effect.accountId ||
        row.target_key !== effect.catalogKey
      )
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Subscription checkout intent is invalid",
        );
      if (row.checkout_url) return row;
      if (row.state === "unknown") return row;
      // Stripe may prune idempotency records after 24 hours. Never repeat an
      // ambiguous create after 20 hours; quarantine it for metadata reconciliation.
      if (
        row.state === "creating" &&
        Date.now() - new Date(row.updated_at).getTime() > 20 * 60 * 60 * 1000
      ) {
        await tx.execute(
          sql`update billing_checkout_intents set state='unknown',updated_at=now() where id=${row.id} and state='creating'`,
        );
        return { ...row, state: "unknown" };
      }
      await tx.execute(
        sql`update billing_checkout_intents set state='creating',updated_at=case when state='creating' then updated_at else now() end where id=${row.id} and state in ('pending','creating','open')`,
      );
      return row;
    });
    if (intent.checkout_url) return intent.checkout_url;
    if (intent.state === "unknown")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Ambiguous checkout requires provider metadata reconciliation",
        true,
      );
    const result = await stripe.createSubscriptionCheckout({
      accountId: effect.accountId,
      intentId: intent.id,
      catalogKey: intent.target_key,
    });
    if (typeof result.id !== "string" || typeof result.url !== "string")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Stripe returned an incomplete Checkout Session",
        true,
      );
    const safeUrl = new URL(result.url);
    if (
      safeUrl.protocol !== "https:" ||
      safeUrl.hostname !== "checkout.stripe.com"
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Stripe returned an invalid checkout URL",
      );
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`update billing_checkout_intents set state='open',provider_session_id=${result.id},checkout_url=${safeUrl.toString()},updated_at=now() where id=${intent.id} and state in ('creating','pending','unknown')`,
      );
    });
    return safeUrl.toString();
  }
  return { startCheckout, startCheckoutInTransaction, createCheckoutEffect };
}
