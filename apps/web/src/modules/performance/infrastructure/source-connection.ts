import "server-only";

import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import type {
  PerformanceProviderAdapter,
  ProviderConnection,
} from "./provider-adapter";
import {
  assertMetricsSourceConfiguration,
  parseMetricsSourceBinding,
  sameMetricsSourceBinding,
  SourceConfigurationError,
  type MetaVersionPolicy,
  type MetricsSourceBinding,
  type OwnerMetricsCredentialPort,
  type PerformanceSourceConfigurationPort,
  type VerifiedMetricsCredential,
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

function bindingOf(
  credential: VerifiedMetricsCredential,
  metaVersionPolicy: MetaVersionPolicy,
): MetricsSourceBinding {
  const { accessToken: _accessToken, credentialExpiresAt: _expiry, ...binding } =
    credential;
  return parseMetricsSourceBinding(binding, metaVersionPolicy);
}

function asProviderConnection(
  binding: MetricsSourceBinding,
  accessToken: string,
): ProviderConnection {
  if (binding.provider === "youtube")
    return {
      sourceId: binding.sourceId,
      configurationRevision: binding.configurationRevision,
      upstreamBindingRevision: binding.upstreamBindingRevision,
      provider: "youtube",
      externalAccountId: binding.externalAccountId,
      accessToken,
      protocol: "youtube_analytics_v2",
      reportingTimeZone: "America/Los_Angeles",
    };
  return {
    sourceId: binding.sourceId,
    configurationRevision: binding.configurationRevision,
    upstreamBindingRevision: binding.upstreamBindingRevision,
    provider: "meta",
    externalAccountId: binding.externalAccountId,
    accessToken,
    protocol: "meta_ads_insights",
    apiVersion: binding.apiVersion,
    reportingTimeZone: binding.reportingTimeZone,
    metadataEvidenceRevision: binding.metadata.evidenceRevision,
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
    pin: PinnedPerformanceSource,
  ): Promise<MetricsSourceBinding | null> {
    const config = await input.configuration.current(
      transaction,
      pin.workspaceId,
      pin.sourceId,
    );
    if (!config || config.state !== "active") return null;
    const validated = assertMetricsSourceConfiguration(
      config,
      input.metaVersionPolicy,
    );
    if (
      validated.workspaceId !== pin.workspaceId ||
      validated.sourceId !== pin.sourceId ||
      validated.configurationRevision !== pin.configurationRevision ||
      validated.upstreamBindingRevision !== pin.upstreamBindingRevision
    )
      throw new SourceConfigurationError("source_configuration_changed");
    return validated;
  }

  return {
    async resolve({ transaction, context, pin }) {
      const binding = await currentBinding(transaction, pin);
      if (!binding) return null;
      const owner = ownerPort(binding);
      const credential = await owner.resolve(transaction, context, binding);
      if (!credential?.accessToken) return null;
      if (
        credential.credentialExpiresAt !== null &&
        Date.parse(credential.credentialExpiresAt) <= Date.now()
      )
        return null;
      const returnedBinding = bindingOf(credential, input.metaVersionPolicy);
      if (!sameMetricsSourceBinding(binding, returnedBinding))
        throw new SourceConfigurationError("owner_binding_unavailable");
      return asProviderConnection(binding, credential.accessToken);
    },
    async verifyBinding({ transaction, context, pin }) {
      const binding = await currentBinding(transaction, pin);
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
  return adapters.find((adapter) => adapter.platform === connection.provider) ?? null;
}
