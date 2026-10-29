import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import {
  type ServiceWorkspaceContext,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import type {
  MetaVersionPolicy,
  MetricsSourceBinding,
  MetricsSourceConfiguration,
  OwnerMetricsCredentialPort,
  PerformanceSourceConfigurationPort,
} from "./source-configuration";
import {
  createPerformanceSourceConnectionLookup,
  type PinnedPerformanceSource,
} from "./source-connection";

const binding: MetricsSourceBinding = {
  workspaceId: "11111111-1111-4111-8111-111111111111",
  sourceId: "22222222-2222-4222-8222-222222222222",
  configurationRevision: 2,
  upstreamAccountId: "33333333-3333-4333-8333-333333333333",
  externalAccountId: "UCabc123",
  upstreamBindingRevision: "owner-rev-7",
  definitionVersion: "youtube-v1",
  provider: "youtube",
  upstreamKind: "publishing_social",
  protocol: "youtube_analytics_v2",
  metadata: { authority: "protocol", evidenceRevision: "youtube-analytics-v2" },
};
const metaBinding: MetricsSourceBinding = {
  ...binding,
  provider: "meta",
  upstreamKind: "advertising",
  protocol: "meta_ads_insights",
  externalAccountId: "123456",
  metadata: {
    authority: "meta_ad_account",
    verifiedAt: "2026-10-25T12:00:00Z",
    evidenceRevision: "advertising-account-rev-9",
  },
  apiVersion: "v25.0",
  reportingTimeZone: "America/New_York",
};
const oldJobToken = process.env.INTERNAL_JOB_TOKEN;
const oldJobScopes = process.env.INTERNAL_JOB_SCOPES;
const tx = Object.freeze({
  marker: "test transaction sentinel",
}) as unknown as AppTx;
let context: ServiceWorkspaceContext;
let capability: ServiceWorkspaceContext["service"];

beforeAll(() => {
  process.env.INTERNAL_JOB_TOKEN =
    "performance-test-service-token-000000000000";
  process.env.INTERNAL_JOB_SCOPES = "performance.jobs.run";
  capability = serviceCapabilityForCli("performance.jobs.run");
  context = {
    workspaceId: workspaceId(binding.workspaceId),
    initiatorUserId: userId("44444444-4444-4444-8444-444444444444"),
    role: "owner",
    service: capability,
  };
});

afterAll(() => {
  if (oldJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
  else process.env.INTERNAL_JOB_TOKEN = oldJobToken;
  if (oldJobScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
  else process.env.INTERNAL_JOB_SCOPES = oldJobScopes;
});

const pin: PinnedPerformanceSource = {
  workspaceId: binding.workspaceId,
  sourceId: binding.sourceId,
  configurationRevision: binding.configurationRevision,
  upstreamBindingRevision: binding.upstreamBindingRevision,
};
const policy: MetaVersionPolicy = {
  supports: (version) => version === "v25.0",
};
const credential = {
  ...binding,
  accessToken: "ephemeral-secret",
  credentialExpiresAt: null,
};
const metaCredential = {
  ...metaBinding,
  accessToken: "meta-ephemeral-secret",
  credentialExpiresAt: null,
};
type MockedCurrent = PerformanceSourceConfigurationPort["current"] & {
  mock: { calls: readonly (readonly unknown[])[] };
};
type MockWithCalls = {
  mock: { calls: readonly (readonly unknown[])[] };
};

function setup(input?: {
  config?: unknown;
  current?: MockedCurrent;
  ownerCredential?: unknown;
  ownerVerify?: boolean;
  versionPolicy?: MetaVersionPolicy;
}) {
  const config =
    input && "config" in input ? input.config : { ...binding, state: "active" };
  const current =
    input?.current ??
    vi.fn(
      async (
        _tx: AppTx,
        _context: ServiceWorkspaceContext,
        _sourceId: string,
      ) => config as MetricsSourceConfiguration,
    );
  const configuration = {
    current,
  } satisfies PerformanceSourceConfigurationPort;
  const resolvePublishing = vi.fn<OwnerMetricsCredentialPort["resolve"]>(
    async () =>
      (input && "ownerCredential" in input
        ? input.ownerCredential
        : credential) as typeof credential,
  );
  const verifyPublishing = vi.fn<OwnerMetricsCredentialPort["verifyBinding"]>(
    async () => input?.ownerVerify ?? true,
  );
  const publishing = {
    resolve: resolvePublishing,
    verifyBinding: verifyPublishing,
  } satisfies OwnerMetricsCredentialPort;
  const advertising = {
    resolve: vi.fn<OwnerMetricsCredentialPort["resolve"]>(
      async () => metaCredential,
    ),
    verifyBinding: vi.fn<OwnerMetricsCredentialPort["verifyBinding"]>(
      async () => false,
    ),
  } satisfies OwnerMetricsCredentialPort;
  return {
    lookup: createPerformanceSourceConnectionLookup({
      configuration,
      publishing,
      advertising,
      metaVersionPolicy: input?.versionPolicy ?? policy,
    }),
    configuration,
    publishing,
    advertising,
  };
}

function callbackArgs(mock: MockWithCalls, index = 0) {
  return mock.mock.calls[index] ?? [];
}

describe("performance source connection lookup", () => {
  it("resolves an active identity and forwards exact transaction, context, and issued capability references", async () => {
    const ports = setup();
    const result = await ports.lookup.resolve({
      transaction: tx,
      context,
      pin,
    });
    expect(result).toEqual({
      sourceId: binding.sourceId,
      provider: "youtube",
      externalAccountId: binding.externalAccountId,
      accessToken: "ephemeral-secret",
    });
    const [configTx, configContext, configSourceId] = callbackArgs(
      ports.configuration.current,
    );
    expect(configTx).toBe(tx);
    expect(configContext).toBe(context);
    expect((configContext as ServiceWorkspaceContext).service).toBe(capability);
    expect(configSourceId).toBe(pin.sourceId);
    const [ownerTx, ownerContext, ownerBinding] = callbackArgs(
      ports.publishing.resolve,
    );
    expect(ownerTx).toBe(tx);
    expect(ownerContext).toBe(context);
    expect((ownerContext as ServiceWorkspaceContext).service).toBe(capability);
    expect(ownerBinding).toEqual(binding);
  });

  it("does not read owner credentials for missing or disabled configuration", async () => {
    for (const config of [null, { ...binding, state: "disabled" }]) {
      const ports = setup({ config });
      await expect(
        ports.lookup.resolve({ transaction: tx, context, pin }),
      ).resolves.toBeNull();
      await expect(
        ports.lookup.verifyBinding({ transaction: tx, context, pin }),
      ).resolves.toBe(false);
      expect(ports.publishing.resolve).not.toHaveBeenCalled();
      expect(ports.publishing.verifyBinding).not.toHaveBeenCalled();
      expect(ports.advertising.resolve).not.toHaveBeenCalled();
    }
  });

  it("does not read owner credentials when an active owner has no credential", async () => {
    const ports = setup({ ownerCredential: null });
    await expect(
      ports.lookup.resolve({ transaction: tx, context, pin }),
    ).resolves.toBeNull();
    expect(ports.publishing.resolve).toHaveBeenCalledTimes(1);
    expect(ports.advertising.resolve).not.toHaveBeenCalled();
  });

  it("rejects each workspace, source, configuration-revision, and upstream-revision pin mismatch", async () => {
    const mismatches = [
      { ...binding, workspaceId: "55555555-5555-4555-8555-555555555555" },
      { ...binding, sourceId: "55555555-5555-4555-8555-555555555555" },
      { ...binding, configurationRevision: 3 },
      { ...binding, upstreamBindingRevision: "owner-rev-8" },
    ];
    for (const mismatchedBinding of mismatches) {
      const ports = setup({
        config: { ...mismatchedBinding, state: "active" },
      });
      await expect(
        ports.lookup.resolve({ transaction: tx, context, pin }),
      ).rejects.toThrow("source_configuration_changed");
      expect(ports.publishing.resolve).not.toHaveBeenCalled();
    }
  });

  it("checks context workspace before reading configuration or owners", async () => {
    const ports = setup();
    const otherContext = {
      ...context,
      workspaceId: workspaceId("55555555-5555-4555-8555-555555555555"),
    };
    await expect(
      ports.lookup.resolve({ transaction: tx, context: otherContext, pin }),
    ).rejects.toThrow("source_configuration_changed");
    expect(ports.configuration.current).not.toHaveBeenCalled();
    expect(ports.publishing.resolve).not.toHaveBeenCalled();
  });

  it("rejects returned owner workspace, provider, account, subject, revision, and metadata mismatches without exposing tokens", async () => {
    const badProvider = {
      ...metaBinding,
      accessToken: "must-not-leak-provider",
      credentialExpiresAt: null,
    };
    const mismatches = [
      { ...credential, workspaceId: "55555555-5555-4555-8555-555555555555" },
      badProvider,
      {
        ...credential,
        upstreamAccountId: "55555555-5555-4555-8555-555555555555",
      },
      { ...credential, sourceId: "55555555-5555-4555-8555-555555555555" },
      { ...credential, configurationRevision: 3 },
      { ...credential, definitionVersion: "youtube-v2" },
      { ...credential, externalAccountId: "UCdifferent" },
      { ...credential, upstreamBindingRevision: "owner-rev-8" },
      {
        ...credential,
        metadata: { ...binding.metadata, evidenceRevision: "changed-evidence" },
      },
    ];
    for (const ownerCredential of mismatches) {
      const ports = setup({ ownerCredential });
      let thrown: unknown;
      try {
        await ports.lookup.resolve({ transaction: tx, context, pin });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toMatch(
        /^(owner_binding_unavailable|credential_invalid)$/,
      );
      expect((thrown as Error).message).not.toContain("must-not-leak");
      expect((thrown as Error).message).not.toContain("ephemeral-secret");
    }
  });

  it("uses only Advertising for valid Meta account configuration", async () => {
    const ports = setup({
      config: { ...metaBinding, state: "active" },
    });
    const result = await ports.lookup.resolve({
      transaction: tx,
      context,
      pin: {
        ...pin,
        sourceId: metaBinding.sourceId,
        configurationRevision: metaBinding.configurationRevision,
        upstreamBindingRevision: metaBinding.upstreamBindingRevision,
      },
    });
    expect(result?.provider).toBe("meta");
    expect(ports.advertising.resolve).toHaveBeenCalledTimes(1);
    expect(ports.publishing.resolve).not.toHaveBeenCalled();
    const [ownerTx, ownerContext] = callbackArgs(ports.advertising.resolve);
    expect(ownerTx).toBe(tx);
    expect(ownerContext).toBe(context);
    expect((ownerContext as ServiceWorkspaceContext).service).toBe(capability);
  });

  it("fails closed on missing or invalid Meta zone evidence and unsupported version policy", async () => {
    for (const config of [
      {
        ...metaBinding,
        metadata: { authority: "meta_ad_account" },
        state: "active",
      },
      { ...metaBinding, reportingTimeZone: "Mars/Base", state: "active" },
    ]) {
      const ports = setup({ config });
      await expect(
        ports.lookup.resolve({
          transaction: tx,
          context,
          pin: {
            ...pin,
            upstreamBindingRevision: metaBinding.upstreamBindingRevision,
          },
        }),
      ).rejects.toThrow();
      expect(ports.advertising.resolve).not.toHaveBeenCalled();
      expect(ports.publishing.resolve).not.toHaveBeenCalled();
    }
    const denied = setup({
      config: { ...metaBinding, state: "active" },
      versionPolicy: { supports: () => false },
    });
    await expect(
      denied.lookup.resolve({
        transaction: tx,
        context,
        pin: {
          ...pin,
          upstreamBindingRevision: metaBinding.upstreamBindingRevision,
        },
      }),
    ).rejects.toThrow("provider_version_unsupported");
    expect(denied.advertising.resolve).not.toHaveBeenCalled();
  });

  it("forwards verifyBinding references, propagates false, and stops when revision changes after resolve", async () => {
    const falsePorts = setup({ ownerVerify: false });
    await expect(
      falsePorts.lookup.verifyBinding({ transaction: tx, context, pin }),
    ).resolves.toBe(false);
    const [verifyTx, verifyContext, verifyBinding] = callbackArgs(
      falsePorts.publishing.verifyBinding,
    );
    expect(verifyTx).toBe(tx);
    expect(verifyContext).toBe(context);
    expect((verifyContext as ServiceWorkspaceContext).service).toBe(capability);
    expect(verifyBinding).toEqual(binding);
    expect(falsePorts.advertising.verifyBinding).not.toHaveBeenCalled();

    let reads = 0;
    const changed = setup({
      current: vi.fn(async () => {
        reads += 1;
        return {
          ...binding,
          upstreamBindingRevision:
            reads === 1 ? binding.upstreamBindingRevision : "owner-rev-8",
          state: "active",
        } as MetricsSourceConfiguration;
      }),
    });
    await changed.lookup.resolve({ transaction: tx, context, pin });
    await expect(
      changed.lookup.verifyBinding({ transaction: tx, context, pin }),
    ).rejects.toThrow("source_configuration_changed");
    expect(changed.publishing.verifyBinding).not.toHaveBeenCalled();
  });
});
