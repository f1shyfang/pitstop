import "server-only";

import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import { z } from "zod";

const identity = z.object({
  workspaceId: z.string().uuid(),
  sourceId: z.string().uuid(),
  configurationRevision: z.number().int().positive().safe(),
  upstreamAccountId: z.string().uuid(),
  externalAccountId: z.string().min(1).max(255),
  upstreamBindingRevision: z.string().min(1).max(255),
  definitionVersion: z.string().min(1).max(100),
});

export const youtubeMetricsSourceBindingSchema = identity
  .extend({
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

export const metaMetricsSourceBindingSchema = identity
  .extend({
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
export type MetricsSourceBinding = z.infer<
  typeof metricsSourceBindingSchema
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

export interface PerformanceSourceConfigurationPort {
  current(
    transaction: AppTx,
    workspaceId: string,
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
      | "owner_binding_unavailable",
  ) {
    super(code);
    this.name = "SourceConfigurationError";
  }
}

const exactKeys = (value: object, expected: readonly string[]) => {
  const keys = Object.keys(value).sort();
  return (
    keys.length === expected.length &&
    keys.every((key, index) => key === [...expected].sort()[index])
  );
};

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

export function sameMetricsSourceBinding(
  left: MetricsSourceBinding,
  right: MetricsSourceBinding,
): boolean {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stable(item)]),
    );
  };
  return JSON.stringify(stable(left)) === JSON.stringify(stable(right));
}

export function assertMetricsSourceConfiguration(
  value: unknown,
  metaVersionPolicy: MetaVersionPolicy,
): MetricsSourceConfiguration {
  if (
    typeof value !== "object" ||
    value === null ||
    !("state" in value) ||
    (value.state !== "active" && value.state !== "disabled")
  )
    throw new SourceConfigurationError("source_configuration_invalid");
  const record = value as Record<string, unknown>;
  const { state, ...binding } = record;
  const parsed = parseMetricsSourceBinding(binding, metaVersionPolicy);
  const expected = [...Object.keys(parsed), "state"];
  if (!exactKeys(value, expected))
    throw new SourceConfigurationError("source_configuration_invalid");
  return { ...parsed, state };
}
