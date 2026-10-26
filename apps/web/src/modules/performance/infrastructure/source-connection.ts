import "server-only";

import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import type {
  PerformanceProviderAdapter,
  ProviderConnection,
} from "./provider-adapter";
import {
  assertMetricsSourceConfiguration,
  assertVerifiedMetricsCredential,
  type MetaVersionPolicy,
  type MetricsSourceBinding,
  type OwnerMetricsCredentialPort,
  type PerformanceSourceConfigurationPort,
  projectMetricsSourceBinding,
  SourceConfigurationError,
  sameMetricsSourceBinding,
} from "./source-configuration";

export type PinnedPerformanceSource = Readonly<{
  workspaceId: string;
  sourceId: string;
  configurationRevision: number;
  upstreamBindingRevision: string;
}>;

export type PerformanceSourceConnectionLookupPort = Readonly<{
  resolve(input: {
    transaction: AppTx;
    context: ServiceWorkspaceContext;
    pin: PinnedPerformanceSource;
  }): Promise<ProviderConnection | null>;
  verifyBinding(input: {
    transaction: AppTx;
    context: ServiceWorkspaceContext;
    pin: PinnedPerformanceSource;
  }): Promise<boolean>;
}>;

function asProviderConnection(
  binding: MetricsSourceBinding,
  accessToken: string,
): ProviderConnection {
  return {
    sourceId: binding.sourceId,
    provider: binding.provider,
    externalAccountId: binding.externalAccountId,
    accessToken,
    ...(binding.provider === "meta"
      ? {
          apiVersion: binding.apiVersion,
          reportingTimeZone: binding.reportingTimeZone,
        }
      : {}),
  };
}

export function createPerformanceSourceConnectionLookup(input: {
  configuration: PerformanceSourceConfigurationPort;
  publishing: OwnerMetricsCredentialPort;
  advertising: OwnerMetricsCredentialPort;
  metaVersionPolicy: MetaVersionPolicy;
}): PerformanceSourceConnectionLookupPort {
  const ownerPort = (binding: MetricsSourceBinding) =>
    binding.upstreamKind === "publishing_social"
      ? input.publishing
      : input.advertising;

  async function currentBinding(
    transaction: AppTx,
    context: ServiceWorkspaceContext,
    pin: PinnedPerformanceSource,
  ): Promise<MetricsSourceBinding | null> {
    if (context.workspaceId !== pin.workspaceId)
      throw new SourceConfigurationError("source_configuration_changed");
    const config = await input.configuration.current(
      transaction,
      context,
      pin.sourceId,
    );
    if (!config) return null;
    const validated = assertMetricsSourceConfiguration(
      config,
      input.metaVersionPolicy,
    );
    if (validated.state !== "active") return null;
    if (
      validated.workspaceId !== pin.workspaceId ||
      validated.sourceId !== pin.sourceId ||
      validated.configurationRevision !== pin.configurationRevision ||
      validated.upstreamBindingRevision !== pin.upstreamBindingRevision
    )
      throw new SourceConfigurationError("source_configuration_changed");
    return projectMetricsSourceBinding(validated, input.metaVersionPolicy);
  }

  return {
    async resolve({ transaction, context, pin }) {
      const binding = await currentBinding(transaction, context, pin);
      if (!binding) return null;
      const credential = await ownerPort(binding).resolve(
        transaction,
        context,
        binding,
      );
      if (!credential) return null;
      const validated = assertVerifiedMetricsCredential(
        credential,
        input.metaVersionPolicy,
      );
      if (!sameMetricsSourceBinding(binding, validated.binding))
        throw new SourceConfigurationError("owner_binding_unavailable");
      return asProviderConnection(binding, validated.accessToken);
    },
    async verifyBinding({ transaction, context, pin }) {
      const binding = await currentBinding(transaction, context, pin);
      if (!binding) return false;
      return ownerPort(binding).verifyBinding(transaction, context, binding);
    },
  };
}

/** Useful for factory composition tests without requiring adapter mutation. */
export function providerAdapterFor(
  adapters: readonly PerformanceProviderAdapter[],
  connection: ProviderConnection,
): PerformanceProviderAdapter | null {
  return (
    adapters.find((adapter) => adapter.platform === connection.provider) ?? null
  );
}
