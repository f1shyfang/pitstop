import "server-only";

import { createHash } from "node:crypto";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { identityWorkspaces } from "@/lib/db/schema";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import {
  type MetaVersionPolicy,
  type MetricsSourceBinding,
  type OwnerMetricsSetupPort,
  sameMetricsSourceBinding,
} from "@/modules/performance/infrastructure/source-configuration";
import type { KeyringPort } from "@/modules/publishing/application/ports";
import { createAdvertisingCredentialReference } from "@/modules/publishing/infrastructure/advertising-credential-reference";
import {
  inspectCredentialMetadataForMember,
  inspectCredentialMetadataForOwner,
  inspectCredentialMetadataForService,
} from "@/modules/publishing/infrastructure/credential-metadata-reference";
import {
  advertisingAccounts,
  advertisingConnections,
  advertisingMetricsMetadataEvidence,
} from "./schema";

const REVIEWED_POLICY = "meta-insights-v26-20261115";
const API_VERSION = "v26.0";
const METADATA_MAX_AGE_MS = 24 * 60 * 60_000;
type Setup = Omit<
  Extract<MetricsSourceBinding, { provider: "meta" }>,
  "workspaceId" | "sourceId" | "configurationRevision"
>;
type Authority =
  | { kind: "owner"; actor: Actor; workspaceId: string }
  | { kind: "member"; actor: Actor; workspaceId: string; configuredBy: string }
  | { kind: "service"; context: ServiceWorkspaceContext };

export function createReviewedMetaMetricsVersionPolicy(): MetaVersionPolicy {
  return Object.freeze({
    supports(version: string) {
      return (
        version === API_VERSION &&
        process.env.META_ADS_API_VERSION === API_VERSION &&
        process.env.PERFORMANCE_META_METRICS_POLICY === REVIEWED_POLICY
      );
    },
  });
}

export function createAdvertisingMetricsOwner(input: {
  keyring: KeyringPort;
  metaVersionPolicy?: MetaVersionPolicy;
  metadataMaxAgeMs?: number;
}): OwnerMetricsSetupPort {
  const metadataMaxAgeMs = Math.min(
    METADATA_MAX_AGE_MS,
    input.metadataMaxAgeMs ?? METADATA_MAX_AGE_MS,
  );
  if (!Number.isSafeInteger(metadataMaxAgeMs) || metadataMaxAgeMs <= 0)
    throw new Error("invalid_metadata_age_policy");
  const policy =
    input.metaVersionPolicy ?? createReviewedMetaMetricsVersionPolicy();
  const credentials = createAdvertisingCredentialReference({
    keyring: input.keyring,
  });

  async function current(tx: AppTx, authority: Authority, accountId: string) {
    if (authority.kind === "service")
      assertServiceCapability(
        authority.context.service,
        "performance.jobs.run",
      );
    const context =
      authority.kind !== "service"
        ? await requireWorkspaceInTransaction(
            tx,
            authority.actor,
            authority.workspaceId,
            authority.kind === "member" ? "member" : "owner",
          )
        : await requireServiceWorkspaceInTransaction(
            tx,
            authority.context.service,
            authority.context,
            "owner",
          );
    if (authority.kind === "service" && context.role !== authority.context.role)
      return null;
    if (authority.kind === "member") {
      const [workspace] = await tx
        .select({ owner: identityWorkspaces.ownerUserId })
        .from(identityWorkspaces)
        .where(eq(identityWorkspaces.id, context.workspaceId))
        .limit(1);
      if (workspace?.owner !== authority.configuredBy) return null;
    }
    if (!policy.supports(API_VERSION)) return null;
    const [row] = await tx
      .select({
        accountId: advertisingAccounts.id,
        externalAccountId: advertisingAccounts.externalAccountId,
        accountRevision: advertisingAccounts.revision,
        accountState: advertisingAccounts.state,
        accountVerifiedAt: advertisingAccounts.verifiedAt,
        timezone: advertisingAccounts.providerTimezone,
        connectionId: advertisingConnections.id,
        providerSubject: advertisingConnections.providerSubject,
        connectionRevision: advertisingConnections.revision,
        connectionState: advertisingConnections.state,
        connectionVerifiedAt: advertisingConnections.verifiedAt,
        revokedAt: advertisingConnections.revokedAt,
        credentialRef: advertisingConnections.secretRef,
      })
      .from(advertisingAccounts)
      .innerJoin(
        advertisingConnections,
        and(
          eq(
            advertisingAccounts.workspaceId,
            advertisingConnections.workspaceId,
          ),
          eq(advertisingAccounts.connectionId, advertisingConnections.id),
        ),
      )
      .where(
        and(
          eq(advertisingAccounts.workspaceId, context.workspaceId),
          eq(advertisingAccounts.id, accountId),
        ),
      )
      .limit(1)
      .for("share");
    if (
      !row ||
      !["connected", "error"].includes(row.accountState) ||
      row.connectionState !== "connected" ||
      row.revokedAt ||
      !row.credentialRef ||
      !/^(?:act_)?\d+$/.test(row.externalAccountId) ||
      !row.connectionVerifiedAt
    )
      return null;
    const binding = {
      credentialRef: row.credentialRef,
      provider: "meta",
      purpose: "advertising",
    } as const;
    const metadata =
      authority.kind === "owner"
        ? await inspectCredentialMetadataForOwner({
            tx,
            actor: authority.actor,
            workspaceId: context.workspaceId,
            binding,
          })
        : authority.kind === "member"
          ? await inspectCredentialMetadataForMember({
              tx,
              actor: authority.actor,
              workspaceId: context.workspaceId,
              binding,
            })
          : await inspectCredentialMetadataForService({
              tx,
              context: authority.context,
              binding,
            });
    if (metadata?.state !== "current") return null;
    const principal =
      authority.kind === "service"
        ? authority.context.initiatorUserId
        : authority.kind === "member"
          ? authority.configuredBy
          : authority.actor.userId;
    const [evidence] = await tx
      .select()
      .from(advertisingMetricsMetadataEvidence)
      .where(
        and(
          eq(
            advertisingMetricsMetadataEvidence.workspaceId,
            context.workspaceId,
          ),
          eq(advertisingMetricsMetadataEvidence.accountId, row.accountId),
          eq(
            advertisingMetricsMetadataEvidence.accountRevision,
            row.accountRevision,
          ),
          eq(advertisingMetricsMetadataEvidence.connectionId, row.connectionId),
          eq(
            advertisingMetricsMetadataEvidence.connectionRevision,
            row.connectionRevision,
          ),
          eq(advertisingMetricsMetadataEvidence.initiatorUserId, principal),
          eq(
            advertisingMetricsMetadataEvidence.connectionSubjectHash,
            createHash("sha256").update(row.providerSubject).digest("hex"),
          ),
          eq(
            advertisingMetricsMetadataEvidence.credentialFingerprint,
            metadata.fingerprint,
          ),
          eq(
            advertisingMetricsMetadataEvidence.externalAccountId,
            row.externalAccountId,
          ),
        ),
      )
      .limit(1)
      .for("share");
    if (
      evidence?.availability !== "available" ||
      evidence.apiVersion !== API_VERSION ||
      evidence.httpStatus !== 200 ||
      evidence.providerStatus !== 1 ||
      !evidence.reportingTimeZone ||
      !evidence.currency
    )
      return null;
    if (
      !/^[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)*$/.test(
        evidence.reportingTimeZone,
      )
    )
      return null;
    try {
      new Intl.DateTimeFormat("en", {
        timeZone: evidence.reportingTimeZone,
      }).format(0);
    } catch {
      return null;
    }
    const [clock] = await tx.execute(
      sql`select clock_timestamp()::text as observed_at`,
    );
    const now = Date.parse(String(clock?.observed_at));
    if (
      !Number.isFinite(now) ||
      evidence.verifiedAt.getTime() > now ||
      now - evidence.verifiedAt.getTime() > metadataMaxAgeMs
    )
      return null;
    const facts = [
      REVIEWED_POLICY,
      context.workspaceId,
      principal,
      row.accountId,
      row.externalAccountId,
      row.accountRevision,
      row.connectionId,
      row.providerSubject,
      row.connectionRevision,
      metadata.fingerprint,
      evidence.id,
      evidence.responseHash,
      evidence.verifiedAt.toISOString(),
      evidence.reportingTimeZone,
      evidence.currency,
    ];
    const hash = (prefix: string) =>
      createHash("sha256")
        .update(JSON.stringify([prefix, ...facts]))
        .digest("hex");
    const setup: Setup = {
      provider: "meta",
      upstreamKind: "advertising",
      protocol: "meta_ads_insights",
      upstreamAccountId: row.accountId,
      externalAccountId: row.externalAccountId,
      upstreamBindingRevision: hash("advertising-metrics-owner-v1"),
      definitionVersion: "meta-marketing-insights-account-day-v1",
      apiVersion: API_VERSION,
      reportingTimeZone: evidence.reportingTimeZone,
      metadata: {
        authority: "meta_ad_account",
        verifiedAt: evidence.verifiedAt.toISOString(),
        evidenceRevision: hash("meta-account-metadata-v1"),
      },
    };
    return {
      setup,
      credentialRef: row.credentialRef,
      workspaceId: context.workspaceId,
    };
  }

  return {
    async verifyBindingForMember({
      tx,
      actor,
      workspaceId,
      binding,
      configuredBy,
    }) {
      if (
        binding.provider !== "meta" ||
        binding.upstreamKind !== "advertising" ||
        binding.workspaceId !== workspaceId
      )
        return false;
      const value = await current(
        tx,
        { kind: "member", actor, workspaceId, configuredBy },
        binding.upstreamAccountId,
      );
      return (
        !!value &&
        sameMetricsSourceBinding(
          {
            ...value.setup,
            workspaceId: value.workspaceId,
            sourceId: binding.sourceId,
            configurationRevision: binding.configurationRevision,
          },
          binding,
        )
      );
    },
    async listSetupOptionsForOwner(options) {
      const { tx, actor, workspaceId, cursor } = options;
      if (
        (cursor &&
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            cursor,
          )) ||
        !Number.isSafeInteger(options.limit ?? 20)
      )
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Account options page is invalid.",
        );
      const limit = Math.min(100, Math.max(1, options.limit ?? 20));
      const context = await requireWorkspaceInTransaction(
        tx,
        actor,
        workspaceId,
        "owner",
      );
      const rows = await tx
        .select({
          id: advertisingAccounts.id,
          name: advertisingAccounts.name,
          accountState: advertisingAccounts.state,
          connectionState: advertisingConnections.state,
          revokedAt: advertisingConnections.revokedAt,
        })
        .from(advertisingAccounts)
        .innerJoin(
          advertisingConnections,
          and(
            eq(
              advertisingAccounts.workspaceId,
              advertisingConnections.workspaceId,
            ),
            eq(advertisingAccounts.connectionId, advertisingConnections.id),
          ),
        )
        .where(
          and(
            eq(advertisingAccounts.workspaceId, context.workspaceId),
            eq(advertisingAccounts.provider, "meta"),
            cursor ? gt(advertisingAccounts.id, cursor) : undefined,
          ),
        )
        .orderBy(asc(advertisingAccounts.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        items: page.map((row) => ({
          accountId: row.id,
          provider: "meta" as const,
          label: row.name,
          state:
            row.accountState === "connected" &&
            row.connectionState === "connected" &&
            !row.revokedAt
              ? ("connected" as const)
              : ("unavailable" as const),
        })),
        nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
      };
    },
    async inspectSetupForOwner({ tx, actor, workspaceId, accountId }) {
      const value = await current(
        tx,
        { kind: "owner", actor, workspaceId },
        accountId,
      );
      if (!value) return null;
      if (
        !(await credentials.readForOwner({
          tx,
          actor,
          workspaceId,
          credentialRef: value.credentialRef,
          requiredScope: "ads_read",
        }))
      )
        return null;
      const refreshed = await current(
        tx,
        { kind: "owner", actor, workspaceId },
        accountId,
      );
      return refreshed?.setup ?? null;
    },
    async verifyBinding(tx, context, binding) {
      if (
        binding.provider !== "meta" ||
        binding.upstreamKind !== "advertising" ||
        binding.workspaceId !== context.workspaceId
      )
        return false;
      const value = await current(
        tx,
        { kind: "service", context },
        binding.upstreamAccountId,
      );
      return (
        !!value &&
        sameMetricsSourceBinding(
          {
            ...value.setup,
            workspaceId: value.workspaceId,
            sourceId: binding.sourceId,
            configurationRevision: binding.configurationRevision,
          },
          binding,
        )
      );
    },
    async resolve(tx, context, binding) {
      if (
        binding.provider !== "meta" ||
        binding.upstreamKind !== "advertising" ||
        binding.workspaceId !== context.workspaceId
      )
        return null;
      const value = await current(
        tx,
        { kind: "service", context },
        binding.upstreamAccountId,
      );
      if (!value) return null;
      const expected = {
        ...value.setup,
        workspaceId: value.workspaceId,
        sourceId: binding.sourceId,
        configurationRevision: binding.configurationRevision,
      };
      if (!sameMetricsSourceBinding(expected, binding)) return null;
      const loaded = await credentials.readForService({
        tx,
        context,
        credentialRef: value.credentialRef,
      });
      if (!loaded) return null;
      const refreshed = await current(
        tx,
        { kind: "service", context },
        binding.upstreamAccountId,
      );
      if (
        !refreshed ||
        refreshed.setup.upstreamBindingRevision !==
          binding.upstreamBindingRevision
      )
        return null;
      return {
        ...expected,
        accessToken: loaded.accessToken,
        credentialExpiresAt: loaded.expiresAt,
      };
    },
  };
}
