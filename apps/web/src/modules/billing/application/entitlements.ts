import { sql } from "drizzle-orm";
import type {
  BillingCapability,
  EntitlementDecision,
  WorkspaceContext,
} from "../domain/contracts";
import { BillingError } from "../domain/contracts";
import type {
  BillingAuthorizationPort,
  BillingDatabase,
} from "./credit-ledger";

type Snapshot = {
  features?: Record<string, unknown>;
  caps?: Record<string, unknown>;
};
function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}
const capKey: Record<BillingCapability, string> = {
  "creative.dispatch": "creative_dispatch",
  "creative.static": "static_creations",
  "creative.video": "video_creations",
  "storage.write": "storage_bytes",
  "api.access": "api_access",
};

/** Resolve from current paid provider state and approved immutable catalog data. Unknown stays unavailable. */
export function createEntitlementResolver(
  db: BillingDatabase,
  auth: BillingAuthorizationPort,
) {
  return async function resolveEntitlements(
    context: WorkspaceContext,
  ): Promise<EntitlementDecision[]> {
    return db.transaction(async (tx) => {
      const scope = await auth.lockAuthorizedBillingScope(tx, context);
      const account = rows<{ financial_hold: boolean }>(
        await tx.execute(
          sql`select financial_hold from billing_accounts where id=${scope.accountId}`,
        ),
      )[0];
      if (!account)
        throw new BillingError("FORBIDDEN", "Billing account is unavailable");
      const subscription = rows<{
        status: string;
        paid_period_start: Date | string | null;
        paid_period_end: Date | string | null;
        snapshot: Snapshot;
        approved_by: string | null;
        approved_at: Date | string | null;
        enabled_at: Date | string | null;
      }>(
        await tx.execute(sql`
        select s.status,s.paid_period_start,s.paid_period_end,c.snapshot,c.approved_by,c.approved_at,c.enabled_at from billing_subscriptions s
        join billing_catalog_versions c on c.version=s.catalog_version where s.account_id=${scope.accountId}
        order by s.updated_at desc limit 1`),
      )[0];
      if (
        account.financial_hold ||
        !subscription ||
        !subscription.paid_period_start ||
        !subscription.paid_period_end ||
        !subscription.approved_by ||
        !subscription.approved_at ||
        !subscription.enabled_at ||
        new Date(subscription.paid_period_start).getTime() > Date.now() ||
        new Date(subscription.paid_period_end).getTime() <= Date.now() ||
        new Date(subscription.enabled_at).getTime() > Date.now() ||
        !["active", "cancel_at_end"].includes(subscription.status)
      )
        return unavailable("subscription_not_verified");
      const results: EntitlementDecision[] = [];
      for (const capability of Object.keys(capKey) as BillingCapability[]) {
        const key = capKey[capability];
        const enabled = subscription.snapshot.features?.[key];
        const rawCap = subscription.snapshot.caps?.[key];
        const requiresCap =
          capability === "creative.static" ||
          capability === "creative.video" ||
          capability === "storage.write";
        if (
          typeof enabled !== "boolean" ||
          (requiresCap && rawCap === undefined) ||
          (rawCap !== undefined &&
            (typeof rawCap !== "number" ||
              !Number.isSafeInteger(rawCap) ||
              rawCap < 0))
        ) {
          results.push({
            capability,
            decision: "unavailable",
            reason: "catalog_mapping_missing",
            effectiveAt: null,
            cap: null,
            used: null,
          });
          continue;
        }
        let used: string | null = null;
        if (
          capability === "storage.write" ||
          capability === "creative.static" ||
          capability === "creative.video"
        ) {
          const meter =
            capability === "storage.write"
              ? "storage_bytes"
              : capability === "creative.static"
                ? "static_creations"
                : "video_creations";
          const occupancy = rows<{ used: string; reserved: string }>(
            await tx.execute(
              sql`select used::text,reserved::text from billing_occupancy where workspace_id=${context.workspaceId} and meter=${meter}`,
            ),
          )[0];
          used = (
            occupancy
              ? BigInt(occupancy.used) + BigInt(occupancy.reserved)
              : BigInt(0)
          ).toString();
        }
        const cap = rawCap === undefined ? null : String(rawCap);
        const overCap =
          cap !== null && used !== null && BigInt(used) > BigInt(cap);
        results.push({
          capability,
          decision: enabled && !overCap ? "allowed" : "denied",
          reason: !enabled
            ? "not_in_approved_plan"
            : overCap
              ? "existing_usage_over_cap"
              : "approved",
          effectiveAt: new Date(subscription.paid_period_end).toISOString(),
          cap,
          used,
        });
      }
      return results;
    });
  };
}

function unavailable(reason: string): EntitlementDecision[] {
  return (Object.keys(capKey) as BillingCapability[]).map((capability) => ({
    capability,
    decision: "unavailable",
    reason,
    effectiveAt: null,
    cap: null,
    used: null,
  }));
}
