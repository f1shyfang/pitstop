import "server-only";

import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";

const base = {
  workspaceId: z.string().uuid(),
  sourceId: z.string().uuid(),
  configurationRevision: z.number().int().positive().safe(),
  upstreamAccountId: z.string().uuid(),
  externalAccountId: z.string().min(1).max(255),
  upstreamBindingRevision: z.string().min(1).max(255),
  definitionVersion: z.string().min(1).max(100),
};

export const youtubeMetricsSourceBindingSchema = z
  .object({
    ...base,
    provider: z.literal("youtube"),
    upstreamKind: z.literal("publishing_social"),
    protocol: z.literal("youtube_analytics_v2"),
    metadata: z
      .object({
        authority: z.literal("protocol"),
        evidenceRevision: z.literal("youtube-analytics-v2"),
      })
      .strict(),
  })
  .strict();

export const metaMetricsSourceBindingSchema = z
  .object({
    ...base,
    provider: z.literal("meta"),
    upstreamKind: z.literal("advertising"),
    protocol: z.literal("meta_ads_insights"),
    metadata: z
      .object({
        authority: z.literal("meta_ad_account"),
        verifiedAt: z.string().datetime({ offset: true }),
        evidenceRevision: z.string().min(1).max(255),
      })
      .strict(),
    apiVersion: z.string().regex(/^v\d+\.\d+$/),
    reportingTimeZone: z.string().min(1).max(128),
  })
  .strict();

export const metricsSourceBindingSchema = z.discriminatedUnion("provider", [
  youtubeMetricsSourceBindingSchema,
  metaMetricsSourceBindingSchema,
]);

export type YouTubeMetricsSourceBinding = z.infer<
  typeof youtubeMetricsSourceBindingSchema
>;
export type MetaMetricsSourceBinding = z.infer<
  typeof metaMetricsSourceBindingSchema
>;
export type MetricsSourceBinding = z.infer<typeof metricsSourceBindingSchema>;
export type OwnerMetricsSetup =
  | Omit<
      YouTubeMetricsSourceBinding,
      "workspaceId" | "sourceId" | "configurationRevision"
    >
  | Omit<
      MetaMetricsSourceBinding,
      "workspaceId" | "sourceId" | "configurationRevision"
    >;
export type MetricsSourceConfiguration = MetricsSourceBinding & {
  state: "active" | "disabled";
};
export type VerifiedMetricsCredential = MetricsSourceBinding & {
  accessToken: string;
  credentialExpiresAt: string | null;
};

export type MetaVersionPolicy = Readonly<{
  supports(apiVersion: string): boolean;
}>;

export interface OwnerMetricsCredentialPort {
  resolve(
    transaction: AppTx,
    context: ServiceWorkspaceContext,
    binding: MetricsSourceBinding,
  ): Promise<VerifiedMetricsCredential | null>;
  verifyBinding(
    transaction: AppTx,
    context: ServiceWorkspaceContext,
    binding: MetricsSourceBinding,
  ): Promise<boolean>;
}

export type OwnerMetricsSetupOption = Readonly<{
  accountId: string;
  provider: "youtube" | "meta";
  label: string;
  state: "connected" | "unavailable";
}>;
export type OwnerMetricsSetupOptions = Readonly<{
  items: OwnerMetricsSetupOption[];
  nextCursor: string | null;
}>;
export interface OwnerMetricsSetupPort extends OwnerMetricsCredentialPort {
  verifyBindingForMember(input: {
    tx: AppTx;
    actor: Actor;
    workspaceId: string;
    binding: MetricsSourceBinding;
    configuredBy: string;
  }): Promise<boolean>;

  listSetupOptionsForOwner(input: {
    tx: AppTx;
    actor: Actor;
    workspaceId: string;
    cursor?: string | null;
    limit?: number;
  }): Promise<OwnerMetricsSetupOptions>;
  inspectSetupForOwner(input: {
    tx: AppTx;
    actor: Actor;
    workspaceId: string;
    accountId: string;
  }): Promise<OwnerMetricsSetup | null>;
}

export interface PerformanceSourceConfigurationPort {
  current(
    transaction: AppTx,
    context: ServiceWorkspaceContext,
    sourceId: string,
  ): Promise<MetricsSourceConfiguration | null>;
}

export class SourceConfigurationError extends Error {
  constructor(
    readonly code:
      | "source_configuration_unavailable"
      | "source_configuration_invalid"
      | "source_configuration_changed"
      | "provider_version_unsupported"
      | "provider_timezone_invalid"
      | "owner_binding_unavailable"
      | "credential_invalid",
  ) {
    super(code);
    this.name = "SourceConfigurationError";
  }
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stable(item)]),
  );
}

export function parseMetricsSourceBinding(
  value: unknown,
  metaVersionPolicy: MetaVersionPolicy,
): MetricsSourceBinding {
  const parsed = metricsSourceBindingSchema.safeParse(value);
  if (!parsed.success)
    throw new SourceConfigurationError("source_configuration_invalid");
  if (parsed.data.provider === "meta") {
    if (!metaVersionPolicy.supports(parsed.data.apiVersion))
      throw new SourceConfigurationError("provider_version_unsupported");
    if (
      !/^[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)*$/.test(
        parsed.data.reportingTimeZone,
      )
    )
      throw new SourceConfigurationError("provider_timezone_invalid");
    try {
      new Intl.DateTimeFormat("en", {
        timeZone: parsed.data.reportingTimeZone,
      }).format(0);
    } catch {
      throw new SourceConfigurationError("provider_timezone_invalid");
    }
  }
  return parsed.data;
}

/** Validates a full binding and then makes the credential/state-free identity projection. */
export function projectMetricsSourceBinding(
  value: unknown,
  metaVersionPolicy: MetaVersionPolicy,
): MetricsSourceBinding {
  let bindingValue = value;
  if (
    typeof value === "object" &&
    value !== null &&
    "state" in value &&
    (value.state === "active" || value.state === "disabled")
  ) {
    const { state: _state, ...configurationBinding } = value;
    bindingValue = configurationBinding;
  }
  const parsed = metricsSourceBindingSchema.safeParse(bindingValue);
  if (!parsed.success)
    throw new SourceConfigurationError("source_configuration_invalid");
  return parseMetricsSourceBinding(parsed.data, metaVersionPolicy);
}

export function sameMetricsSourceBinding(
  left: MetricsSourceBinding,
  right: MetricsSourceBinding,
): boolean {
  return JSON.stringify(stable(left)) === JSON.stringify(stable(right));
}

export function assertMetricsSourceConfiguration(
  value: unknown,
  metaVersionPolicy: MetaVersionPolicy,
): MetricsSourceConfiguration {
  const parsed = z
    .object({ ...base, state: z.enum(["active", "disabled"]) })
    .passthrough()
    .safeParse(value);
  if (!parsed.success || typeof value !== "object" || value === null)
    throw new SourceConfigurationError("source_configuration_invalid");
  const record = value as Record<string, unknown>;
  const { state, ...rawBinding } = record;
  const binding = projectMetricsSourceBinding(rawBinding, metaVersionPolicy);
  if (Object.keys(record).length !== Object.keys(binding).length + 1)
    throw new SourceConfigurationError("source_configuration_invalid");
  return { ...binding, state: state as "active" | "disabled" };
}

export function assertVerifiedMetricsCredential(
  value: unknown,
  metaVersionPolicy: MetaVersionPolicy,
  now = Date.now(),
): { binding: MetricsSourceBinding; accessToken: string } {
  if (typeof value !== "object" || value === null)
    throw new SourceConfigurationError("credential_invalid");
  const record = value as Record<string, unknown>;
  const { accessToken, credentialExpiresAt, ...rawBinding } = record;
  let binding: MetricsSourceBinding;
  try {
    binding = projectMetricsSourceBinding(rawBinding, metaVersionPolicy);
  } catch {
    throw new SourceConfigurationError("credential_invalid");
  }
  if (
    Object.keys(record).length !== Object.keys(binding).length + 2 ||
    typeof accessToken !== "string" ||
    !/^[\x21-\x7e]{1,8192}$/.test(accessToken) ||
    accessToken.trim() !== accessToken ||
    (credentialExpiresAt !== null &&
      (typeof credentialExpiresAt !== "string" ||
        !z.string().datetime({ offset: true }).safeParse(credentialExpiresAt)
          .success ||
        Date.parse(credentialExpiresAt) <= now))
  )
    throw new SourceConfigurationError("credential_invalid");
  return { binding, accessToken };
}
