import { sql } from "drizzle-orm";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import {
  type AccountListQuery,
  encodeAccountListCursor,
} from "./application/account-list";
import {
  createCaptionDraft,
  createLinkedDraft,
  editLinkedDraft,
} from "./application/linked-drafts";
import type { CreativePort } from "./application/ports";
import {
  YOUTUBE_READ_SCOPE_ALTERNATIVES,
  YOUTUBE_UPLOAD_SCOPE_ALTERNATIVES,
} from "./domain/youtube-scopes";
import "server-only";
import { createHash } from "node:crypto";
import { requireActor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  withWorkspaceMutation,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { readActorTimeZonePreference } from "@/modules/identity/application/actor-timezone";
import {
  encodePublishingCalendarCursor,
  normalizePublishingCalendarTimeZone,
  type PublishingCalendarQuery,
  projectPublishingCalendarItem,
} from "./application/calendar";
import {
  type DraftEditIntent,
  editUnscheduledDraft,
} from "./application/draft-edit";
import {
  type DraftListQuery,
  makeDraftListPage,
} from "./application/draft-list";
import {
  type PlatformRequestInput,
  recentPlatformRequests,
  savePlatformRequest,
} from "./application/platform-request";
import { gateInboxCapability } from "./application/publication-mode-policy";
import type {
  AccountSummary,
  Capability,
  DraftDetail,
  DraftEditRequest,
  DraftEditResult,
  PublishingCalendarPage,
  PublishingMode,
} from "./contracts";
import { publishingModes } from "./contracts";
import { PublishingError } from "./domain/errors";
import { validateDailyLimit } from "./domain/policy";
import { makeFeedCursor } from "./domain/time";
import {
  appendPublishingAudit,
  ensurePublishingAuditActionsRegistered,
} from "./infrastructure/audit";
import { createDefaultPilotOAuthConnections } from "./infrastructure/pilot-oauth-runtime";
import { PublishingRepository } from "./infrastructure/repository";
import {
  type ConfiguredPublishingKeyring,
  publishingKeyringFromEnvironment,
} from "./infrastructure/secrets";

const providerByMode: Readonly<Record<PublishingMode, string>> = {
  tiktok_direct: "tiktok",
  tiktok_inbox: "tiktok",
  instagram_reels: "instagram",
  youtube_shorts: "youtube",
  linkedin_video: "linkedin",
};
const configKeys: Readonly<Record<string, readonly string[]>> = {
  tiktok: [
    "TIKTOK_CLIENT_KEY",
    "TIKTOK_CLIENT_SECRET",
    "PUBLISHING_KEYRING_ACTIVE_ID",
    "PUBLISHING_KEYRING_KEYS",
    "APP_ORIGIN",
  ],
  instagram: [
    "META_APP_ID",
    "META_APP_SECRET",
    "META_GRAPH_VERSION",
    "PUBLISHING_KEYRING_ACTIVE_ID",
    "PUBLISHING_KEYRING_KEYS",
    "APP_ORIGIN",
  ],
  youtube: [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "PUBLISHING_KEYRING_ACTIVE_ID",
    "PUBLISHING_KEYRING_KEYS",
    "APP_ORIGIN",
  ],
  linkedin: [
    "LINKEDIN_CLIENT_ID",
    "LINKEDIN_CLIENT_SECRET",
    "LINKEDIN_VERSION",
    "PUBLISHING_KEYRING_ACTIVE_ID",
    "PUBLISHING_KEYRING_KEYS",
    "APP_ORIGIN",
  ],
};

const modeScopeGroups: Readonly<
  Record<PublishingMode, readonly (readonly string[])[]>
> = {
  tiktok_direct: [["video.publish"]],
  tiktok_inbox: [["video.upload"]],
  instagram_reels: [["instagram_basic"], ["instagram_content_publish"]],
  youtube_shorts: [
    YOUTUBE_UPLOAD_SCOPE_ALTERNATIVES,
    YOUTUBE_READ_SCOPE_ALTERNATIVES,
  ],
  linkedin_video: [["w_member_social", "w_organization_social"]],
};

function providerConfigured(
  provider: string,
  keyring: ConfiguredPublishingKeyring | null,
): boolean {
  const keys = configKeys[provider];
  return Boolean(
    keys?.length && keys.every((key) => Boolean(process.env[key])) && keyring,
  );
}

function capabilities(
  provider: string,
  status: string,
  grantedScopes: readonly string[],
  modeCapabilities: Record<string, unknown>,
  credential: {
    keyId: string | null;
    expiresAt: Date | null;
    revokedAt: Date | null;
  },
  keyring: ConfiguredPublishingKeyring | null = publishingKeyringFromEnvironment(),
): Capability[] {
  const configuredProvider = providerConfigured(provider, keyring);
  const credentialReady = Boolean(
    credential.keyId &&
      credential.revokedAt === null &&
      credential.expiresAt &&
      credential.expiresAt.getTime() > Date.now() &&
      keyring?.hasKey(credential.keyId),
  );
  const modes = Object.entries(providerByMode)
    .filter(([, modeProvider]) => modeProvider === provider)
    .map(([mode]) => mode as PublishingMode);
  const projected: Capability[] = modes.map((mode) => ({
    mode,
    available:
      status === "connected" &&
      credentialReady &&
      configuredProvider &&
      modeCapabilities[mode] === true &&
      modeScopeGroups[mode].every((group) =>
        group.some((scope) => grantedScopes.includes(scope)),
      ),
    reason:
      status !== "connected"
        ? status === "disabled"
          ? "disabled"
          : "reconnect_required"
        : !credentialReady
          ? "reconnect_required"
          : !configuredProvider
            ? "provider_unconfigured"
            : modeCapabilities[mode] !== true
              ? "unsupported"
              : !modeScopeGroups[mode].every((group) =>
                    group.some((scope) => grantedScopes.includes(scope)),
                  )
                ? "insufficient_grant"
                : "ready",
  }));
  return projected.map(gateInboxCapability);
}

function repositoryInWorkspace<T>(
  workspaceId: string,
  run: (
    repository: PublishingRepository,
    actor: Awaited<ReturnType<typeof requireActor>>,
    tx: AppTx,
  ) => Promise<T>,
) {
  return async () => {
    const actor = await requireActor();
    return withWorkspaceMutation(
      actor,
      workspaceId,
      "member",
      async (tx, context) =>
        run(new PublishingRepository(tx, context.workspaceId), actor, tx),
    );
  };
}

const oauthConnections = createDefaultPilotOAuthConnections;

export async function startOAuthConnection(
  workspaceId: string,
  provider: string,
  input: unknown,
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().start(actor, workspaceId, provider, input);
}

export async function finishOAuthConnection(
  provider: string,
  input: { state: string; code: string },
  signal?: AbortSignal,
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().callback(
    actor,
    provider,
    input,
    signal ? { signal } : {},
  );
}

export async function denyOAuthConnection(provider: string, state: string) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().deny(actor, provider, state);
}

export async function selectOAuthConnection(
  workspaceId: string,
  flowId: string,
  input: unknown,
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().select(actor, workspaceId, flowId, input);
}

export async function listOAuthCandidates(workspaceId: string, flowId: string) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().candidates(actor, workspaceId, flowId);
}
export async function cancelOAuthConnection(
  workspaceId: string,
  flowId: string,
  input: unknown,
) {
  ensurePublishingAuditActionsRegistered();
  return oauthConnections().cancel(
    await requireActor(),
    workspaceId,
    flowId,
    input,
  );
}

export async function disconnectOAuthConnection(
  workspaceId: string,
  accountId: string,
  input: unknown,
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return oauthConnections().disconnect(actor, workspaceId, accountId, input);
}

export async function listAccounts(
  workspaceId: string,
  query: AccountListQuery,
): Promise<import("./contracts").AccountListPage> {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace(workspaceId, async (repository) => {
    const rows = await repository.listAccountPage(query);
    const keyring = publishingKeyringFromEnvironment();
    const accounts = rows.slice(0, query.limit);
    const last = accounts.at(-1);
    return {
      items: accounts.map((account) => ({
        id: account.id,
        revision: account.revision,
        provider: account.provider as AccountSummary["provider"],
        displayName: account.displayName,
        handle: account.handle,
        status: account.status as AccountSummary["status"],
        grantedScopes: account.grantedScopes,
        capabilities: capabilities(
          account.provider,
          account.status,
          account.grantedScopes,
          account.modeCapabilities as Record<string, unknown>,
          {
            keyId: account.credentialKeyId,
            expiresAt: account.credentialExpiresAt,
            revokedAt: account.credentialRevokedAt,
          },
          keyring,
        ),
      })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeAccountListCursor(query.workspaceId, {
              provider: last.provider,
              createdAt: last.createdAtExact,
              id: last.id,
            })
          : null,
    };
  })();
}

export function projectAccountCapabilities(
  account: Awaited<ReturnType<PublishingRepository["listAccounts"]>>[number],
) {
  return capabilities(
    account.provider,
    account.status,
    account.grantedScopes,
    account.modeCapabilities as Record<string, unknown>,
    {
      keyId: account.credentialKeyId,
      expiresAt: account.credentialExpiresAt,
      revokedAt: account.credentialRevokedAt,
    },
  );
}

export async function listPlanningOrganicAccountsInTransaction(
  tx: AppTx,
  actor: Awaited<ReturnType<typeof requireActor>>,
  workspaceId: string,
): Promise<{
  available: true;
  items: Array<{
    id: string;
    label: string;
    connected: boolean;
    usable: boolean;
    version: string;
  }>;
}> {
  const context = await requireWorkspaceInTransaction(
    tx,
    actor,
    workspaceId,
    "member",
  );
  const repository = new PublishingRepository(tx, context.workspaceId);
  const rows = await repository.listPlanningAccountOptions();
  return projectPlanningOrganicAccounts(rows);
}

function projectPlanningOrganicAccounts(
  rows: Awaited<ReturnType<PublishingRepository["listPlanningAccountOptions"]>>,
) {
  const keyring = publishingKeyringFromEnvironment();
  return {
    available: true as const,
    items: rows.map(
      (account) => projectPlanningAccount(account, keyring).option,
    ),
  };
}
function projectPlanningAccount(
  account: Awaited<
    ReturnType<PublishingRepository["listPlanningAccountOptions"]>
  >[number],
  keyring: ConfiguredPublishingKeyring | null,
) {
  const accountCapabilities = capabilities(
    account.provider,
    account.status,
    account.grantedScopes,
    account.modeCapabilities as Record<string, unknown>,
    {
      keyId: account.credentialKeyId,
      expiresAt: account.credentialExpiresAt,
      revokedAt: account.credentialRevokedAt,
    },
    keyring,
  );
  const version = createHash("sha256")
    .update(
      stableAccountFingerprint({
        account: {
          id: account.id,
          provider: account.provider,
          displayName: account.displayName,
          handle: account.handle,
          status: account.status,
          grantedScopes: account.grantedScopes,
          modeCapabilities: account.modeCapabilities,
          updatedAt: account.accountUpdatedAt,
          credentialId: account.accountCredentialId,
        },
        credential: {
          id: account.credentialVaultId,
          provider: account.credentialProvider,
          purpose: account.credentialPurpose,
          subjectRef: account.credentialSubjectRef,
          keyId: account.credentialKeyId,
          revision: account.credentialRevision,
          expiresAt: account.credentialExpiresAtExact,
          revokedAt: account.credentialRevokedAtExact,
        },
        providerConfigured: providerConfigured(account.provider, keyring),
        credentialExpired:
          account.credentialExpiresAtExact === null ||
          Date.parse(account.credentialExpiresAtExact) <= Date.now(),
        capabilities: accountCapabilities,
      }),
    )
    .digest("hex");
  return {
    modes: accountCapabilities,
    option: {
      id: account.id,
      label: account.displayName,
      connected: account.status === "connected",
      usable: accountCapabilities.some((capability) => capability.available),
      version,
    },
  };
}

// Planning checks a current account only to enable a place preference. Nothing
// here changes Publishing policy or assigns the account to future work.
const policyPlaces = [
  ["youtube", "youtube_shorts"],
  ["instagram", "instagram_reels"],
  ["tiktok_direct", "tiktok_direct"],
] as const;
export async function listPlanningRelayAccountsInTransaction(
  tx: AppTx,
  actor: Awaited<ReturnType<typeof requireActor>>,
  workspaceId: string,
  selectedId?: string,
) {
  const context = await requireWorkspaceInTransaction(
    tx,
    actor,
    workspaceId,
    "owner",
  );
  const keyring = publishingKeyringFromEnvironment();
  const unavailablePlaces: string[] = [
    "tiktok_inbox",
    "warmed_tiktok",
    "warmed_instagram",
    "linkedin",
  ];
  for (const [place, mode] of policyPlaces) {
    if (!providerConfigured(providerByMode[mode], keyring))
      unavailablePlaces.push(place);
  }
  const repository = new PublishingRepository(tx, context.workspaceId);
  if (selectedId) await repository.lockPolicyAccount(selectedId);
  const accounts = await repository.listPlanningAccountOptions();
  const items = accounts.flatMap((account) => {
    if (selectedId && account.id !== selectedId) return [];
    const { option, modes } = projectPlanningAccount(account, keyring);
    const match = policyPlaces.find(([, mode]) =>
      modes.some((c) => c.mode === mode && c.available),
    );
    return match
      ? [
          {
            id: option.id,
            label: option.label,
            version: option.version,
            place: match[0],
          },
        ]
      : [];
  });
  return { items, unavailablePlaces };
}

function stableAccountFingerprint(value: unknown): string {
  const canonicalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonicalize);
    if (!item || typeof item !== "object") return item;
    const object = item as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, canonicalize(object[key])]),
    );
  };
  return JSON.stringify(canonicalize(value));
}

export async function listDrafts(query: DraftListQuery) {
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Draft list query is invalid.",
    );
  }
  return repositoryInWorkspace(query.workspaceId, async (repository) => {
    const rows = await repository.listDrafts(query);
    return makeDraftListPage(query, rows);
  })();
}

export async function getDraftDetail(
  workspaceId: string,
  draftId: string,
): Promise<DraftDetail> {
  return repositoryInWorkspace(workspaceId, (repository) =>
    repository.getDraftDetail(draftId),
  )();
}

export async function listPublishingCalendar(
  input: PublishingCalendarQuery,
): Promise<PublishingCalendarPage> {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace<PublishingCalendarPage>(
    input.workspaceId,
    async (repository, actor, tx) => {
      if (input.preferenceVersion !== undefined) {
        const preference = await readActorTimeZonePreference(tx, actor.userId);
        let preferredZone: string;
        try {
          preferredZone = normalizePublishingCalendarTimeZone(
            preference.timezone,
          );
        } catch {
          throw new PublishingError(
            "CONFLICT",
            "Calendar timezone is unavailable.",
            { timezone: "unavailable" },
          );
        }
        if (
          preference.preferenceVersion !== input.preferenceVersion ||
          preferredZone !== input.timeZone
        ) {
          throw new PublishingError(
            "CONFLICT",
            "Calendar timezone preference changed. Refresh and try again.",
            { preferenceVersion: "stale" },
          );
        }
      }
      const rows = await repository.listCalendar(input);
      const hasMore = rows.length > input.limit;
      const items = rows
        .slice(0, input.limit)
        .map((row) => projectPublishingCalendarItem(row, input.timeZone));
      const last = items.at(-1);
      return {
        workspaceId: input.workspaceId,
        from: input.from,
        to: input.to,
        displayTimeZone: input.timeZone,
        ...(input.preferenceVersion === undefined
          ? {}
          : { preferenceVersion: input.preferenceVersion }),
        coverage: {
          dateBasis: "current_snapshot_scheduled_at",
          plannedDrafts: "dated_current_snapshots",
        },
        items,
        nextCursor:
          hasMore && last ? encodePublishingCalendarCursor(input, last) : null,
      };
    },
  )();
}

export async function listPublishingFeed(
  workspaceId: string,
  after: bigint,
  limit: number,
) {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace(workspaceId, async (repository) => {
    const page = await repository.listFeed({ after, limit });
    const resumeSequence = page.resyncRequired
      ? page.watermark
      : (page.events.at(-1)?.sequence ?? after);
    return {
      ...page,
      watermark: page.watermark.toString(),
      cursor: makeFeedCursor(workspaceId, resumeSequence),
      events: page.events.map((event) => ({
        ...event,
        sequence: event.sequence.toString(),
      })),
    };
  })();
}

export async function listPolicies(workspaceId: string) {
  ensurePublishingAuditActionsRegistered();
  return repositoryInWorkspace(workspaceId, async (repository) =>
    repository.listPolicies(),
  )();
}

export async function savePolicy(
  workspaceId: string,
  actorInput: {
    accountId: string;
    mode: PublishingMode;
    expectedRevision: number;
    automationEnabled: boolean;
    dailyLimit: number;
    timeZone: string;
  },
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  const limit = validateDailyLimit(actorInput.dailyLimit);
  try {
    new Intl.DateTimeFormat("en", { timeZone: actorInput.timeZone });
  } catch {
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Enter a valid IANA timezone.",
    );
  }
  if (!publishingModes.includes(actorInput.mode))
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Publishing mode is invalid.",
    );
  return withWorkspaceMutation(
    actor,
    workspaceId,
    "owner",
    async (tx, context) => {
      const repository = new PublishingRepository(tx, context.workspaceId);
      const { expectedRevision, ...policy } = actorInput;
      // A disable must remain possible even after a disconnect or key loss.
      if (
        !(await repository.lockPolicyAccount(
          policy.accountId,
          policy.automationEnabled,
        ))
      )
        throw new PublishingError("NOT_FOUND", "Account not found.");
      if (policy.automationEnabled) {
        const account = await repository.getPolicyAccount(policy.accountId);
        if (
          !account ||
          !projectAccountCapabilities(account).some(
            (capability) =>
              capability.mode === policy.mode && capability.available,
          )
        )
          throw new PublishingError(
            "CONFLICT",
            "This publishing mode is unavailable for the selected account. Refresh connections before enabling it.",
          );
      }
      const result = await repository.savePolicy({
        ...policy,
        expectedRevision,
        dailyLimit: limit,
      });
      await appendPublishingAudit(tx, {
        workspaceId: context.workspaceId,
        actorUserId: actor.userId,
        actorKind: "user",
        action: "publishing.policy.changed",
        targetType: "policy",
        targetId: `${actorInput.accountId}:${actorInput.mode}`,
        metadata: { enabled: actorInput.automationEnabled },
      });
      return { ...policy, dailyLimit: limit, revision: result.revision };
    },
  );
}

const linkedDraftCreative: Pick<CreativePort, "loadReadyVersion"> = {
  async loadReadyVersion(...args) {
    const { createPublishingMediaPort } = await import(
      "@/modules/creative/infrastructure/publishing-media"
    );
    const port = createPublishingMediaPort();
    if (!port)
      throw new PublishingError(
        "PROVIDER_UNAVAILABLE",
        "Private Creative media storage is not configured for linked drafts.",
      );
    return port.loadReadyVersion(...args);
  },
};

export async function createDraft(
  workspaceId: string,
  input: {
    requestKey: string;
    caption: string;
    creativeVersionId: string | null;
    mediaId: string | null;
    assetVersion?: string;
    distributionRevisionId?: string;
  },
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return withWorkspaceMutation(
    actor,
    workspaceId,
    "member",
    async (tx, context) => {
      if (
        input.creativeVersionId !== null ||
        input.mediaId !== null ||
        input.assetVersion !== undefined ||
        input.distributionRevisionId !== undefined
      ) {
        if (!input.creativeVersionId || !input.mediaId || !input.assetVersion)
          throw new PublishingError(
            "VALIDATION_ERROR",
            "A linked draft requires its exact generated source and asset version.",
          );
        return createLinkedDraft(
          tx,
          context,
          {
            requestKey: input.requestKey,
            caption: input.caption,
            creativeVersionId: input.creativeVersionId,
            mediaId: input.mediaId,
            assetVersion: input.assetVersion,
            ...(input.distributionRevisionId
              ? { distributionRevisionId: input.distributionRevisionId }
              : {}),
          },
          linkedDraftCreative,
        );
      }
      return createCaptionDraft(tx, context, input);
    },
  );
}

export async function editDraft(
  workspaceId: string,
  draftId: string,
  input: DraftEditRequest,
): Promise<DraftEditResult> {
  const actor = await requireActor();
  const intent: DraftEditIntent = {
    requestKey: input.requestKey,
    draftId,
    expectedRevision: input.expectedRevision,
    caption: input.caption,
  };
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) => {
    if (
      input.creativeVersionId !== null ||
      input.mediaId !== null ||
      input.assetVersion !== undefined ||
      input.distributionRevisionId !== undefined
    ) {
      if (!input.creativeVersionId || !input.mediaId || !input.assetVersion)
        throw new PublishingError(
          "VALIDATION_ERROR",
          "A linked draft requires its exact generated source and asset version.",
        );
      return editLinkedDraft(
        tx,
        context,
        draftId,
        input.expectedRevision,
        {
          requestKey: input.requestKey,
          caption: input.caption,
          creativeVersionId: input.creativeVersionId,
          mediaId: input.mediaId,
          assetVersion: input.assetVersion,
          ...(input.distributionRevisionId
            ? { distributionRevisionId: input.distributionRevisionId }
            : {}),
        },
        linkedDraftCreative,
      );
    }
    return editUnscheduledDraft(tx, context, intent);
  });
}

export async function createPlatformRequest(
  workspaceId: string,
  input: PlatformRequestInput,
) {
  ensurePublishingAuditActionsRegistered();
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
    savePlatformRequest(tx, context, input),
  );
}
export async function listPlatformRequests(workspaceId: string) {
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, ctx) =>
    recentPlatformRequests(tx, ctx.workspaceId, actor.userId),
  );
}

export async function readPilotConnectionOpening(workspaceId: string) {
  return oauthConnections().opening(await requireActor(), workspaceId);
}
export async function recoverPilotConnectionOpening(
  workspaceId: string,
  input: {
    operationId: string;
    expectedSnapshotSequence: string;
    disclosureVersion: "current-publishing-connections-v1";
  },
) {
  return oauthConnections().recoverOpening(
    await requireActor(),
    workspaceId,
    input,
  );
}

/** A genuine claimed original Publishing job may read its own account version;
 * this does not construct an Actor or expose a token/other account inventory. */
export async function readClaimedInstagramAccountVersionInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  context: ServiceWorkspaceContext,
  input: {
    operationId: string;
    jobId: string;
    fence: number;
    intent: "content" | "read";
  },
) {
  assertServiceCapability(capability, "publishing.jobs.run");
  if (
    context.service !== capability ||
    !Number.isSafeInteger(input.fence) ||
    input.fence < 1
  )
    throw new PublishingError(
      "FORBIDDEN",
      "A genuine original publication account read is required.",
    );
  const current = await requireServiceWorkspaceInTransaction(
    tx,
    capability,
    {
      workspaceId: context.workspaceId,
      initiatorUserId: context.initiatorUserId,
    },
    context.role === "owner" ? "owner" : "member",
  );
  const [bound] =
    await tx.execute(sql`SELECT o.account_id FROM publishing_pilot_post_operations o JOIN publishing_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id JOIN identity_workspaces w ON w.id=o.workspace_id
 WHERE o.workspace_id=${current.workspaceId}::uuid AND o.id=${input.operationId}::uuid AND o.protocol='pilot_publishing_post_v3' AND o.provider='instagram' AND o.final_outcome_id IS NULL
 AND j.id=${input.jobId}::uuid AND j.status='leased' AND j.fence=${input.fence} AND j.lease_until>clock_timestamp()
 AND ((o.initiator_user_id=${current.initiatorUserId}::uuid AND (${input.intent}='read' OR o.observer_user_id IS NULL)) OR (${input.intent}='read' AND o.observer_user_id=${current.initiatorUserId}::uuid AND w.owner_user_id=${current.initiatorUserId}::uuid))`);
  if (!bound)
    throw new PublishingError(
      "FORBIDDEN",
      "The current original publication job is unavailable.",
    );
  const rows = await new PublishingRepository(
    tx,
    current.workspaceId,
  ).listPlanningAccountOptions();
  const item = projectPlanningOrganicAccounts(
    rows.filter((row) => row.id === bound.account_id),
  ).items[0];
  if (!item)
    throw new PublishingError(
      "NOT_FOUND",
      "The original account is unavailable.",
    );
  return Object.freeze({ accountId: item.id, sourceVersion: item.version });
}
