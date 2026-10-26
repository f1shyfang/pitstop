import { sql } from "drizzle-orm";
import type {
  ConfiguredBillingSummaryReadResult,
  EntitlementDecision,
  WorkspaceContext,
} from "../domain/contracts";
import { BillingError } from "../domain/contracts";

/** The narrow Drizzle executor used by request-scoped, already-authorized queries. */
export type BillingQueryTx = {
  execute(query: ReturnType<typeof sql>): Promise<unknown>;
};

export type BillingReadScope = {
  accountId: string;
  linkId: string;
  accountOwnerId: string;
};

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

export async function readBillingSummary(
  tx: BillingQueryTx,
  context: WorkspaceContext,
  scope: BillingReadScope,
): Promise<ConfiguredBillingSummaryReadResult> {
  const accountAdmin = context.actorId === scope.accountOwnerId;
  const [account] = rows<{ state: string; financial_hold: boolean }>(
    await tx.execute(sql`
      select state, financial_hold from billing_accounts where id=${scope.accountId}
    `),
  );
  if (account?.state !== "active")
    throw new BillingError(
      "CONFIGURATION_UNAVAILABLE",
      "Billing account is unavailable",
      true,
    );

  const [balance] = accountAdmin
    ? rows<{
        available: string;
        expired_available: string;
        reserved: string;
      }>(
        await tx.execute(sql`
          select coalesce(sum(available) filter (
                   where expires_at is null or expires_at > now()
                 ), 0)::text as available,
                 coalesce(sum(available) filter (
                   where expires_at is not null and expires_at <= now()
                 ), 0)::text as expired_available,
                 coalesce(sum(reserved), 0)::text as reserved
          from billing_credit_lots where account_id=${scope.accountId}
        `),
      )
    : [undefined];
  const [subscription] = rows<{
    status: string;
    catalog_version: string;
    paid_period_start: Date | string | null;
    paid_period_end: Date | string | null;
    approved_by: string | null;
    approved_at: Date | string | null;
    enabled_at: Date | string | null;
  }>(
    await tx.execute(sql`
      select s.status, s.catalog_version, s.paid_period_start, s.paid_period_end,
             c.approved_by, c.approved_at, c.enabled_at
      from billing_subscriptions s
      left join billing_catalog_versions c on c.version=s.catalog_version
      where s.account_id=${scope.accountId}
      order by s.updated_at desc, s.id desc limit 1
    `),
  );
  const entitlements = await readEntitlements(
    tx,
    context,
    scope.accountId,
    account.financial_hold,
  );
  const verifiedPlan = Boolean(
    !account.financial_hold &&
      subscription &&
      ["active", "cancel_at_end"].includes(subscription.status) &&
      subscription.paid_period_start &&
      subscription.paid_period_end &&
      new Date(subscription.paid_period_start).getTime() <= Date.now() &&
      new Date(subscription.paid_period_end).getTime() > Date.now() &&
      subscription.approved_by &&
      subscription.approved_at &&
      subscription.enabled_at &&
      new Date(subscription.enabled_at).getTime() <= Date.now(),
  );

  return {
    availability: { state: "configured" },
    scope: accountAdmin ? "account" : "workspace",
    plan: subscription
      ? {
          name: "Plan details unavailable",
          status: verifiedPlan ? subscription.status : "unavailable",
          paidPeriodEnd:
            verifiedPlan && subscription.paid_period_end
              ? new Date(subscription.paid_period_end).toISOString()
              : null,
        }
      : null,
    // Financial balances are account-wide and are only disclosed to the owner.
    credits: accountAdmin
      ? {
          available: balance?.available ?? "0",
          expiredAvailable: balance?.expired_available ?? "0",
          reserved: balance?.reserved ?? "0",
        }
      : null,
    capabilities: entitlements.map(({ capability, decision, reason }) => ({
      capability,
      decision,
      reason,
    })),
    financialHold: accountAdmin ? account.financial_hold : undefined,
    asOf: new Date().toISOString(),
  };
}

async function readEntitlements(
  tx: BillingQueryTx,
  context: Pick<WorkspaceContext, "workspaceId">,
  accountId: string,
  financialHold: boolean,
) {
  const [subscription] = rows<{
    status: string;
    paid_period_start: Date | string | null;
    paid_period_end: Date | string | null;
    snapshot: {
      features?: Record<string, unknown>;
      caps?: Record<string, unknown>;
    } | null;
    approved_by: string | null;
    approved_at: Date | string | null;
    enabled_at: Date | string | null;
  }>(
    await tx.execute(sql`
      select s.status, s.paid_period_start, s.paid_period_end,
             c.snapshot, c.approved_by, c.approved_at, c.enabled_at
      from billing_subscriptions s
      join billing_catalog_versions c on c.version=s.catalog_version
      where s.account_id=${accountId}
      order by s.updated_at desc, s.id desc limit 1
    `),
  );
  const capabilities = [
    ["creative.dispatch", "creative_dispatch", null],
    ["creative.static", "static_creations", "static_creations"],
    ["creative.video", "video_creations", "video_creations"],
    ["storage.write", "storage_bytes", "storage_bytes"],
    ["api.access", "api_access", null],
  ] as const;
  const verified = Boolean(
    !financialHold &&
      subscription &&
      ["active", "cancel_at_end"].includes(subscription.status) &&
      subscription.paid_period_start &&
      subscription.paid_period_end &&
      new Date(subscription.paid_period_start).getTime() <= Date.now() &&
      new Date(subscription.paid_period_end).getTime() > Date.now() &&
      subscription.approved_by &&
      subscription.approved_at &&
      subscription.enabled_at &&
      new Date(subscription.enabled_at).getTime() <= Date.now(),
  );
  const result: EntitlementDecision[] = [];
  for (const [capability, key, meter] of capabilities) {
    const enabled = subscription?.snapshot?.features?.[key];
    const rawCap = subscription?.snapshot?.caps?.[key];
    let used: string | null = null;
    if (meter) {
      const [occupancy] = rows<{ used: string; reserved: string }>(
        await tx.execute(sql`
          select used::text, reserved::text from billing_occupancy
          where workspace_id=${context.workspaceId} and meter=${meter}
        `),
      );
      used = occupancy
        ? (BigInt(occupancy.used) + BigInt(occupancy.reserved)).toString()
        : "0";
    }
    const validCap =
      rawCap === undefined ||
      (typeof rawCap === "number" &&
        Number.isSafeInteger(rawCap) &&
        rawCap >= 0);
    const missingMapping =
      !verified ||
      typeof enabled !== "boolean" ||
      !validCap ||
      (meter !== null && rawCap === undefined);
    const cap = typeof rawCap === "number" && validCap ? String(rawCap) : null;
    const overCap = cap !== null && used !== null && BigInt(used) > BigInt(cap);
    result.push({
      capability,
      decision: missingMapping
        ? "unavailable"
        : enabled && !overCap
          ? "allowed"
          : "denied",
      reason: missingMapping
        ? "approved_mapping_unavailable"
        : !enabled
          ? "not_in_approved_plan"
          : overCap
            ? "existing_usage_over_cap"
            : "approved",
      effectiveAt:
        verified && subscription?.paid_period_end
          ? new Date(subscription.paid_period_end).toISOString()
          : null,
      cap,
      used,
    });
  }
  return result;
}

/** Shared approved-catalog storage cap resolver for transaction-aware quota consumers. */
export async function resolveStorageCapForAuthorizedScope(
  tx: BillingQueryTx,
  scope: { workspaceId: string; accountId: string },
): Promise<bigint | null> {
  const [account] = rows<{ state: string; financial_hold: boolean }>(
    await tx.execute(sql`
      select state,financial_hold from billing_accounts where id=${scope.accountId}
    `),
  );
  if (!account || account.state !== "active") return null;
  const decisions = await readEntitlements(
    tx,
    { workspaceId: scope.workspaceId },
    scope.accountId,
    account.financial_hold,
  );
  const storage = decisions.find((item) => item.capability === "storage.write");
  if (!storage || storage.decision === "unavailable" || storage.cap === null)
    return null;
  if (storage.reason === "not_in_approved_plan") return BigInt(0);
  if (!/^(0|[1-9]\d{0,15})$/.test(storage.cap)) return null;
  return BigInt(storage.cap);
}

export async function readBillingCatalog(tx: BillingQueryTx) {
  const [row] = rows<{
    version: string;
    snapshot: { offers?: unknown[] };
    enabled_at: Date | string | null;
    approved_by: string | null;
    approved_at: Date | string | null;
  }>(
    await tx.execute(sql`
      select version, snapshot, enabled_at, approved_by, approved_at
      from billing_catalog_versions
      where enabled_at is not null and approved_by is not null and approved_at is not null
        and enabled_at <= now()
      order by enabled_at desc, id desc limit 1
    `),
  );
  if (!row)
    return { offers: [], state: "unavailable", asOf: new Date().toISOString() };
  const offers = Array.isArray(row.snapshot?.offers)
    ? row.snapshot.offers.flatMap((value) => {
        if (!value || typeof value !== "object" || Array.isArray(value))
          return [];
        const offer = value as Record<string, unknown>;
        const features = offer.features;
        const caps = offer.caps;
        if (
          typeof offer.key !== "string" ||
          !/^[a-zA-Z0-9:_-]{1,80}$/.test(offer.key) ||
          typeof offer.name !== "string" ||
          typeof offer.description !== "string" ||
          typeof offer.amountMinor !== "string" ||
          !/^(0|[1-9]\d{0,11})$/.test(offer.amountMinor) ||
          typeof offer.currency !== "string" ||
          !/^[A-Z]{3}$/.test(offer.currency) ||
          (offer.interval !== "month" && offer.interval !== "year") ||
          !Array.isArray(features) ||
          features.some((feature) => typeof feature !== "string") ||
          !caps ||
          typeof caps !== "object" ||
          Array.isArray(caps)
        )
          return [];
        const publicCaps: Record<string, string> = {};
        for (const [key, cap] of Object.entries(caps)) {
          if (
            typeof cap !== "string" &&
            !(typeof cap === "number" && Number.isSafeInteger(cap) && cap >= 0)
          )
            return [];
          publicCaps[key] = String(cap);
        }
        return [
          {
            key: offer.key,
            name: offer.name,
            description: offer.description,
            amountMinor: offer.amountMinor,
            currency: offer.currency,
            interval: offer.interval,
            features,
            caps: publicCaps,
          },
        ];
      })
    : [];
  return {
    version: row.version,
    offers,
    state: "available",
    asOf: new Date(row.enabled_at ?? Date.now()).toISOString(),
  };
}

export async function readBillingUsage(
  tx: BillingQueryTx,
  context: WorkspaceContext,
) {
  const occupancy = rows<{
    meter: string;
    used: string;
    reserved: string;
    account_id: string | null;
  }>(
    await tx.execute(sql`
      select meter, used::text, reserved::text, account_id
      from billing_occupancy where workspace_id=${context.workspaceId}
      order by meter
    `),
  );
  const buckets = rows<{
    meter: string;
    cap: string;
    used: string;
    reserved: string;
    period_start: Date | string;
    period_end: Date | string;
  }>(
    await tx.execute(sql`
      select meter, cap::text, used::text, reserved::text, period_start, period_end
      from billing_usage_buckets
      where scope_kind='workspace' and scope_id=${context.workspaceId}
        and period_end > now()
      order by period_start desc, meter
    `),
  );
  return {
    scope: "workspace",
    occupancy: occupancy.map((row) => ({
      meter: row.meter,
      used: row.used,
      reserved: row.reserved,
    })),
    buckets: buckets.map((row) => ({
      meter: row.meter,
      cap: row.cap,
      used: row.used,
      reserved: row.reserved,
      periodStart: new Date(row.period_start).toISOString(),
      periodEnd: new Date(row.period_end).toISOString(),
    })),
    asOf: new Date().toISOString(),
  };
}

function encodeLedgerCursor(
  context: WorkspaceContext,
  accountId: string,
  createdAt: Date,
  id: string,
) {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      w: context.workspaceId,
      a: accountId,
      t: createdAt.toISOString(),
      id,
    }),
  ).toString("base64url");
}
function decodeLedgerCursor(
  raw: string,
  context: WorkspaceContext,
  accountId: string,
) {
  if (raw.length > 512)
    throw new BillingError("INVALID_INPUT", "Ledger cursor is invalid");
  try {
    const cursor = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as {
      v: number;
      w: string;
      a: string;
      t: string;
      id: string;
    };
    if (
      cursor.v !== 1 ||
      cursor.w !== context.workspaceId ||
      cursor.a !== accountId ||
      !Number.isFinite(Date.parse(cursor.t)) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        cursor.id,
      )
    )
      throw new Error("invalid");
    return { createdAt: new Date(cursor.t), id: cursor.id };
  } catch {
    throw new BillingError("INVALID_INPUT", "Ledger cursor is invalid");
  }
}

export async function readBillingLedger(
  tx: BillingQueryTx,
  context: WorkspaceContext,
  scope: BillingReadScope,
  rawCursor: string | null,
  limit: number,
) {
  if (context.actorId !== scope.accountOwnerId)
    return { items: [], nextCursor: null, state: "unavailable" };
  const cursor = rawCursor
    ? decodeLedgerCursor(rawCursor, context, scope.accountId)
    : null;
  const rowsFound = rows<{
    id: string;
    workspace_id: string | null;
    event_kind: string;
    units: string;
    source_key: string;
    metadata: unknown;
    created_at: Date | string;
  }>(
    await tx.execute(
      cursor
        ? sql`
            select id,workspace_id,event_kind,units::text,source_key,metadata,created_at
            from billing_ledger where account_id=${scope.accountId}
              and (created_at,id) < (${cursor.createdAt.toISOString()}::timestamptz,${cursor.id}::uuid)
            order by created_at desc,id desc limit ${limit + 1}
          `
        : sql`
            select id,workspace_id,event_kind,units::text,source_key,metadata,created_at
            from billing_ledger where account_id=${scope.accountId}
            order by created_at desc,id desc limit ${limit + 1}
          `,
    ),
  );
  const items = rowsFound.slice(0, limit).map((row) => ({
    id: row.id,
    workspaceId: row.workspace_id,
    kind: row.event_kind,
    units: row.units,
    metadata: row.metadata,
    createdAt: new Date(row.created_at).toISOString(),
  }));
  const last = rowsFound.length > limit ? rowsFound[limit - 1] : null;
  return {
    items,
    nextCursor: last
      ? encodeLedgerCursor(
          context,
          scope.accountId,
          new Date(last.created_at),
          last.id,
        )
      : null,
  };
}

export async function readReferralSummary(
  tx: BillingQueryTx,
  actorId: string,
  authorityVerified = false,
) {
  if (!authorityVerified)
    return {
      state: "unavailable",
      reason: "referral_authority_unavailable",
      referredSignups: null,
      qualifiedPaidCustomers: null,
      commissions: [],
    };
  const [code] = rows<{ state: string; created_at: Date | string }>(
    await tx.execute(sql`
      select state, created_at from billing_referral_codes
      where referrer_actor_id=${actorId} and state='active'
      order by created_at desc,id desc limit 1
    `),
  );
  if (!code)
    return {
      state: "unavailable",
      reason: "referrer_not_eligible",
      referredSignups: null,
      qualifiedPaidCustomers: null,
      commissions: [],
    };
  const [counts] = rows<{
    referred_signups: number;
    qualified_paid_customers: number;
  }>(
    await tx.execute(sql`
      select count(distinct a.referred_customer_id) filter (
               where a.state in ('attributed','qualified')
             )::int as referred_signups,
             count(distinct a.referred_customer_id) filter (
               where a.state='qualified'
             )::int as qualified_paid_customers
      from billing_referral_attributions a
      where a.referrer_actor_id=${actorId}
    `),
  );
  const commissions = rows<{
    currency: string;
    state: string;
    commission_minor: string;
    reversed_minor: string;
    count: number;
  }>(
    await tx.execute(sql`
      select c.currency,c.state,
             coalesce(sum(c.commission_minor),0)::text as commission_minor,
             coalesce(sum(c.reversed_minor),0)::text as reversed_minor,
             count(*)::int as count
      from billing_referral_commissions c
      join billing_referral_attributions a on a.id=c.attribution_id
      where a.referrer_actor_id=${actorId}
      group by c.currency,c.state
      order by c.currency,c.state
    `),
  );
  return {
    state: code.state,
    referredSignups: counts?.referred_signups ?? 0,
    qualifiedPaidCustomers: counts?.qualified_paid_customers ?? 0,
    commissions: commissions.map((row) => ({
      currency: row.currency,
      state: row.state,
      commissionMinor: row.commission_minor,
      reversedMinor: row.reversed_minor,
      count: row.count,
    })),
    createdAt: new Date(code.created_at).toISOString(),
  };
}
