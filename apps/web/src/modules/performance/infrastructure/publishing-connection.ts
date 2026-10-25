import "server-only";
import type { PerformanceAccountPort } from "@/modules/publishing/application/ports";
import type { ProviderConnection } from "./provider-adapter";
import type { PerformanceConnectionLookupPort } from "./worker";

const supportedProviders = new Set([
  "tiktok",
  "instagram",
  "youtube",
  "linkedin",
  "meta",
]);

/** Adapt Publishing's transaction-bound account/credential capability to provider fetches. */
export function createPublishingPerformanceConnectionLookup(
  accounts: PerformanceAccountPort | null,
): PerformanceConnectionLookupPort {
  return {
    async resolve({ transaction, context, sourceId }) {
      if (!accounts) return null;
      const account = await accounts.resolve(transaction, context, {
        sourceId,
      });
      if (
        !account ||
        !supportedProviders.has(account.provider) ||
        !account.externalAccountId ||
        !account.accessToken ||
        !account.apiVersion ||
        !account.reportingTimeZone
      )
        return null;
      return {
        sourceId: account.sourceId,
        provider: account.provider as ProviderConnection["provider"],
        externalAccountId: account.externalAccountId,
        accessToken: account.accessToken,
        apiVersion: account.apiVersion,
        reportingTimeZone: account.reportingTimeZone,
      };
    },
  };
}
