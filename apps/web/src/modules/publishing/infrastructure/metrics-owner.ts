import "server-only";

import { createHash } from "node:crypto";
import { and, asc, eq, gt } from "drizzle-orm";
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
  type MetricsSourceBinding,
  type OwnerMetricsSetupPort,
  sameMetricsSourceBinding,
} from "@/modules/performance/infrastructure/source-configuration";
import type { KeyringPort } from "../application/ports";
import { hasYouTubeReadGrant } from "../domain/youtube-scopes";
import {
  inspectCredentialMetadataForMember,
  inspectCredentialMetadataForOwner,
  inspectCredentialMetadataForService,
} from "./credential-metadata-reference";
import {
  createCredentialVault,
  type ScopedCredentialVault,
} from "./credential-vault";
import { publishingAccounts, publishingCredentialVault } from "./schema";

const ANALYTICS_SCOPE = "https://www.googleapis.com/auth/yt-analytics.readonly";
type Setup = Omit<
  Extract<MetricsSourceBinding, { provider: "youtube" }>,
  "workspaceId" | "sourceId" | "configurationRevision"
>;
type Authority =
  | { kind: "owner"; actor: Actor; workspaceId: string }
  | { kind: "member"; actor: Actor; workspaceId: string; configuredBy: string }
  | { kind: "service"; context: ServiceWorkspaceContext };

function hasMetricsScopes(scopes: readonly string[]): boolean {
  return scopes.includes(ANALYTICS_SCOPE) && hasYouTubeReadGrant(scopes);
}

export function createPublishingMetricsOwner(input: {
  keyring: KeyringPort;
}): OwnerMetricsSetupPort {
  const vault = createCredentialVault(input.keyring);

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
    if (authority.kind === "service") {
      assertServiceCapability(
        authority.context.service,
        "performance.jobs.run",
      );
      if (context.role !== authority.context.role) return null;
    }
    if (authority.kind === "member") {
      const [workspace] = await tx
        .select({ owner: identityWorkspaces.ownerUserId })
        .from(identityWorkspaces)
        .where(eq(identityWorkspaces.id, context.workspaceId))
        .limit(1);
      if (workspace?.owner !== authority.configuredBy) return null;
    }
    const [account] = await tx
      .select({
        id: publishingAccounts.id,
        provider: publishingAccounts.provider,
        providerSubject: publishingAccounts.providerSubject,
        status: publishingAccounts.status,
        credentialId: publishingAccounts.credentialId,
        grantedScopes: publishingAccounts.grantedScopes,
        revision: publishingAccounts.revision,
      })
      .from(publishingAccounts)
      .where(
        and(
          eq(publishingAccounts.workspaceId, context.workspaceId),
          eq(publishingAccounts.id, accountId),
        ),
      )
      .limit(1)
      .for("share");
    if (
      account?.provider !== "youtube" ||
      account.status !== "connected" ||
      !account.credentialId ||
      !hasMetricsScopes(account.grantedScopes)
    )
      return null;
    const binding = {
      credentialRef: account.credentialId,
      provider: "youtube",
      purpose: "publishing",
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
    const setup: Setup = {
      provider: "youtube",
      upstreamKind: "publishing_social",
      protocol: "youtube_analytics_v2",
      upstreamAccountId: account.id,
      externalAccountId: account.providerSubject,
      upstreamBindingRevision: createHash("sha256")
        .update(
          JSON.stringify([
            "publishing-metrics-owner-v1",
            context.workspaceId,
            authority.kind === "service"
              ? authority.context.initiatorUserId
              : authority.kind === "member"
                ? authority.configuredBy
                : authority.actor.userId,
            account.id,
            account.revision,
            account.providerSubject,
            [...account.grantedScopes].sort(),
            metadata.fingerprint,
          ]),
        )
        .digest("hex"),
      definitionVersion: "youtube-analytics-v2-channel-day-v1",
      metadata: {
        authority: "protocol",
        evidenceRevision: "youtube-analytics-v2",
      },
    };
    return { account, setup, workspaceId: context.workspaceId };
  }

  async function load(tx: AppTx, authority: Authority, credentialRef: string) {
    const run = async (scoped: {
      vault: Pick<ScopedCredentialVault, "load">;
      context: { workspaceId: string };
    }) => {
      const [row] = await tx
        .select({ subjectRef: publishingCredentialVault.subjectRef })
        .from(publishingCredentialVault)
        .where(
          and(
            eq(
              publishingCredentialVault.workspaceId,
              scoped.context.workspaceId,
            ),
            eq(publishingCredentialVault.id, credentialRef),
            eq(publishingCredentialVault.provider, "youtube"),
            eq(publishingCredentialVault.purpose, "publishing"),
          ),
        )
        .limit(1)
        .for("share");
      if (!row) return null;
      const loaded = await scoped.vault.load(
        {
          provider: "youtube",
          purpose: "publishing",
          subjectRef: row.subjectRef,
        },
        credentialRef,
      );
      if (
        !loaded ||
        !hasMetricsScopes(loaded.payload.scopes) ||
        !/^[\x21-\x7e]{1,8192}$/.test(loaded.payload.accessToken) ||
        (loaded.payload.expiresAt !== null &&
          (!Number.isFinite(Date.parse(loaded.payload.expiresAt)) ||
            Date.parse(loaded.payload.expiresAt) <= Date.now()))
      )
        return null;
      return {
        accessToken: loaded.payload.accessToken,
        credentialExpiresAt: loaded.payload.expiresAt,
      };
    };
    if (authority.kind === "service")
      return vault.withReadOnlyServiceTransaction(tx, authority.context, run);
    if (authority.kind === "member") return null;
    return vault.withAuthorizedTransaction(
      tx,
      authority.actor,
      authority.workspaceId,
      "owner",
      run,
    );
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
        binding.provider !== "youtube" ||
        binding.upstreamKind !== "publishing_social" ||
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
          id: publishingAccounts.id,
          name: publishingAccounts.displayName,
          status: publishingAccounts.status,
        })
        .from(publishingAccounts)
        .where(
          and(
            eq(publishingAccounts.workspaceId, context.workspaceId),
            eq(publishingAccounts.provider, "youtube"),
            cursor ? gt(publishingAccounts.id, cursor) : undefined,
          ),
        )
        .orderBy(asc(publishingAccounts.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        items: page.map((row) => ({
          accountId: row.id,
          provider: "youtube" as const,
          label: row.name,
          state:
            row.status === "connected"
              ? ("connected" as const)
              : ("unavailable" as const),
        })),
        nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
      };
    },
    async inspectSetupForOwner({ tx, actor, workspaceId, accountId }) {
      const authority = { kind: "owner", actor, workspaceId } as const;
      const value = await current(tx, authority, accountId);
      if (!value?.account.credentialId) return null;
      if (!(await load(tx, authority, value.account.credentialId))) return null;
      const refreshed = await current(tx, authority, accountId);
      return refreshed?.setup ?? null;
    },
    async verifyBinding(tx, context, binding) {
      if (
        binding.provider !== "youtube" ||
        binding.upstreamKind !== "publishing_social" ||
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
        binding.provider !== "youtube" ||
        binding.upstreamKind !== "publishing_social" ||
        binding.workspaceId !== context.workspaceId
      )
        return null;
      const authority = { kind: "service", context } as const;
      const value = await current(tx, authority, binding.upstreamAccountId);
      if (!value?.account.credentialId) return null;
      const expected = {
        ...value.setup,
        workspaceId: value.workspaceId,
        sourceId: binding.sourceId,
        configurationRevision: binding.configurationRevision,
      };
      if (!sameMetricsSourceBinding(expected, binding)) return null;
      const loaded = await load(tx, authority, value.account.credentialId);
      if (!loaded) return null;
      const refreshed = await current(tx, authority, binding.upstreamAccountId);
      if (
        !refreshed ||
        refreshed.setup.upstreamBindingRevision !==
          binding.upstreamBindingRevision
      )
        return null;
      return { ...expected, ...loaded };
    },
  };
}
