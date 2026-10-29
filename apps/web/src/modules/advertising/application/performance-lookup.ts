import "server-only";
import { and, eq } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import {
  advertisingAccounts,
  advertisingConnections,
} from "../infrastructure/schema";

export type AdvertisingMetricSecretPort = {
  read(input: {
    workspaceId: string;
    secretRef: string;
    provider: "meta";
    credentialKind: "user_access_token";
    purpose: "performance.jobs.run";
  }): Promise<{ plaintext: string; expiresAt?: Date } | null>;
};

export type PerformanceConnectionResult = {
  sourceId: string;
  provider: "meta";
  externalAccountId: string;
  accessToken: string;
  apiVersion: "v26.0";
  reportingTimeZone: string;
  /** Compatibility aliases for the current Performance contract. */
  timeZone: string;
  connectionVersion: string;
  tokenExpiresAt: string | null;
};

/**
 * Server-only Performance connection lookup. The caller owns the transaction
 * and supplies the genuine Identity service context created under the workspace
 * lock. Advertising returns account authority plus one short-lived secret read;
 * it does not grant a browser or Performance database access to credentials.
 */
export function createPerformanceConnectionLookup(
  secrets: AdvertisingMetricSecretPort,
) {
  return {
    async resolve(
      tx: AppTx,
      input: {
        workspaceId: string;
        sourceId: string;
        initiatorUserId: string;
        serviceContext: ServiceWorkspaceContext;
      },
    ): Promise<PerformanceConnectionResult | null> {
      const context = input.serviceContext;
      if (
        context.service.purpose !== "performance.jobs.run" ||
        String(context.workspaceId) !== input.workspaceId ||
        String(context.initiatorUserId) !== input.initiatorUserId
      )
        throw new IdentityError(
          "FORBIDDEN",
          "A verified Performance service workspace context is required.",
        );

      const [row] = await tx
        .select({
          accountId: advertisingAccounts.id,
          externalAccountId: advertisingAccounts.externalAccountId,
          timezone: advertisingAccounts.providerTimezone,
          accountState: advertisingAccounts.state,
          connectionId: advertisingConnections.id,
          connectionState: advertisingConnections.state,
          connectionRevision: advertisingConnections.revision,
          secretRef: advertisingConnections.secretRef,
          provider: advertisingConnections.provider,
        })
        .from(advertisingAccounts)
        .innerJoin(
          advertisingConnections,
          and(
            eq(
              advertisingConnections.workspaceId,
              advertisingAccounts.workspaceId,
            ),
            eq(advertisingConnections.id, advertisingAccounts.connectionId),
          ),
        )
        .where(
          and(
            eq(advertisingAccounts.workspaceId, input.workspaceId),
            eq(advertisingAccounts.id, input.sourceId),
          ),
        )
        .limit(1);
      if (
        !row ||
        row.provider !== "meta" ||
        row.accountState !== "connected" ||
        row.connectionState !== "connected" ||
        !row.secretRef
      )
        return null;

      const credential = await secrets.read({
        workspaceId: input.workspaceId,
        secretRef: row.secretRef,
        provider: "meta",
        credentialKind: "user_access_token",
        purpose: "performance.jobs.run",
      });
      if (!credential?.plaintext) return null;
      if (credential.expiresAt && credential.expiresAt.getTime() <= Date.now())
        return null;

      const version = String(row.connectionRevision);
      const tokenExpiresAt = credential.expiresAt?.toISOString() ?? null;
      return {
        sourceId: row.accountId,
        provider: "meta",
        externalAccountId: row.externalAccountId,
        accessToken: credential.plaintext,
        apiVersion: "v26.0",
        reportingTimeZone: row.timezone,
        timeZone: row.timezone,
        connectionVersion: version,
        tokenExpiresAt,
      };
    },
  };
}
