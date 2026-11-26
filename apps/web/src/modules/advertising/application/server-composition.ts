import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, lte, or } from "drizzle-orm";
import { conflict, notFound } from "@/lib/api/errors";
import type { AppDb, AppTx } from "@/lib/db";
import { getDb } from "@/lib/db";
import {
  requireServiceCapability,
  type ServiceCapability,
  type ServiceWorkspaceContext,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import {
  type CreativeAssetPort,
  type CreativeReadyAsset,
  createCreativeAssetPort,
} from "@/modules/creative/infrastructure/creative-asset";
import { workspaceId as toWorkspaceId } from "@/modules/identity/domain/ids";
import type { CampaignSnapshot } from "../domain/advertising";
import type {
  AdvertisingProvider,
  ExpectedHierarchyStatuses,
  ExpectedRemoteHierarchy,
  ProviderDispatchContext,
  ProviderDispatchStep,
  ProviderStepResult,
} from "../domain/provider";
import {
  type OriginalAdvertisingDispatch,
  retainOriginalDispatchResultInTransaction,
  retainOriginalOperationDispatchInTransaction,
} from "../infrastructure/dispatch-terminal-repository";
import {
  buildExpectedRemoteHierarchy,
  createMetaProvider,
} from "../infrastructure/meta-provider";
import {
  type ClaimedOperation,
  claimAdvertisingOperation,
  claimAdvertisingReconciliationOperation,
  finishAdvertisingOperation,
  quarantineExpiredAdvertisingOperations,
  recordAdvertisingStepResult,
  renewAdvertisingLease,
  reserveAdvertisingStep,
} from "../infrastructure/operations-repository";
import {
  advertisingAccounts,
  advertisingCampaigns,
  advertisingConnections,
  advertisingOperations,
} from "../infrastructure/schema";
import {
  type RunnerAuthorization,
  type RunnerInput,
  type RunnerOperation,
  type RunnerRepository,
  type RunnerStep,
  runAdvertisingOperations,
} from "./runner";

const PAID_IMAGE_CONSTRAINTS = {
  allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
  maxBytes: 10_485_760,
  maxWidth: 4096,
  maxHeight: 4096,
  maxPixels: 40_000_000,
} as const;

export type AdvertisingJobCandidate = {
  operationId: string;
  workspaceId: string;
  initiatorUserId: string;
  state: string;
  leaseExpiresAt: Date | null;
  nextReconcileAt: Date | null;
};

export type ProviderCredentialResolver = {
  getCredential(input: {
    workspaceId: string;
    actorId: string;
    accountId: string;
    secretRef: string;
  }): Promise<string | null>;
};

export type AdvertisingDependencyPolicy = {
  check(input: {
    workspaceId: string;
    actorId: string;
    campaignId: string;
    operationId: string;
    snapshot: CampaignSnapshot | Record<string, unknown>;
    dependencyVersions: Record<string, unknown>;
    reference?: string;
    version?: string;
  }): Promise<{ allowed: boolean; version?: string; safeReason?: string }>;
};

export type AdvertisingServerDependencies = {
  db?: AppDb;
  provider: AdvertisingProvider;
  creativeAssets: CreativeAssetPort;
  credentials: ProviderCredentialResolver;
  planning: AdvertisingDependencyPolicy;
  billing: AdvertisingDependencyPolicy;
  /** True only when the provider is composed with a workspace-safe private image reader. */
  imageUploadReady?: boolean;
  listCandidates?: (
    limit: number,
    now: Date,
  ) => Promise<AdvertisingJobCandidate[]>;
  withServiceMutation?: typeof withServiceWorkspaceMutation;
  now?: () => Date;
  workerId?: () => string;
  onUnauthorizedJob?: (candidate: AdvertisingJobCandidate) => void;
};

export type AdvertisingRunResult = {
  candidates: number;
  claimed: number;
  accepted: number;
  rejected: number;
  unresolved: number;
  manualResolutionRequired: number;
  quarantined: number;
  blocked: number;
  remaining: boolean;
};

function toRunnerOperation(
  claim: ClaimedOperation,
  reconciliationOnly = false,
): RunnerOperation {
  const operation = claim.operation;
  const steps: RunnerStep[] = claim.steps.map((step) => ({
    ordinal: step.ordinal,
    kind: step.kind,
    state: step.state as RunnerStep["state"],
    request: step.request as unknown as ProviderDispatchStep,
    providerId: step.providerId,
    parentProviderId: step.parentProviderId,
    fence: step.fence,
  }));
  return {
    id: operation.id,
    workspaceId: operation.workspaceId,
    campaignId: operation.campaignId,
    actorId: operation.actorId,
    intentGeneration: operation.intentGeneration,
    kind: operation.kind as RunnerOperation["kind"],
    state: operation.state as RunnerOperation["state"],
    fence: operation.fence,
    snapshot: operation.snapshot as CampaignSnapshot | Record<string, unknown>,
    snapshotHash: operation.snapshotHash,
    dependencyVersions: claim.review.dependencyVersions,
    accountRevision: operation.accountRevision,
    connectionRevision: operation.connectionRevision,
    leaseOwner: operation.leaseOwner,
    leaseExpiresAt: operation.leaseExpiresAt,
    dispatchStartedAt: operation.dispatchStartedAt,
    outcome: operation.outcome,
    steps,
    reconciliationOnly,
  };
}

function campaignSnapshotFor(
  operation: RunnerOperation,
): CampaignSnapshot | null {
  if (operation.kind === "create_paused") {
    const value = operation.snapshot as CampaignSnapshot;
    return value?.schemaVersion === 1 && value.campaign ? value : null;
  }
  const evidence = operation.snapshot as { expected?: unknown };
  return null;
}

function expectedHierarchyFor(
  operation: RunnerOperation,
): ExpectedRemoteHierarchy | null {
  if (operation.kind === "activate") {
    const expected = (
      operation.snapshot as { expected?: ExpectedRemoteHierarchy }
    ).expected;
    return expected && typeof expected.campaignId === "string"
      ? expected
      : null;
  }
  return null;
}

function dependencyStrings(
  value: Record<string, unknown> | undefined,
): Record<string, string> {
  if (!value) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function providerImageSnapshot(
  snapshot: CampaignSnapshot,
  providerIds: ReadonlyMap<string, string>,
): CampaignSnapshot {
  return {
    ...snapshot,
    adSets: snapshot.adSets.map((set) => ({
      ...set,
      ads: set.ads.map((ad) => {
        const hash = providerIds.get(`image:${ad.id}`);
        return hash ? { ...ad, providerImageHash: hash } : ad;
      }),
    })),
  };
}

function activationStatuses(
  expected: ExpectedRemoteHierarchy,
  completedOrdinals: number[],
  operation: RunnerOperation,
): ExpectedHierarchyStatuses {
  const done = new Set(completedOrdinals);
  const completed = (kind: string, id: string) =>
    operation.steps.some(
      (step) =>
        step.ordinal >= 0 &&
        done.has(step.ordinal) &&
        step.request.kind === kind &&
        step.request.path === id,
    );
  const ads: Record<string, "PAUSED" | "ACTIVE"> = {};
  const adSets: Record<string, "PAUSED" | "ACTIVE"> = {};
  for (const set of expected.adSets) {
    adSets[set.id] = completed("activate_ad_set", set.id) ? "ACTIVE" : "PAUSED";
    for (const ad of set.ads)
      ads[ad.id] = completed("activate_ad", ad.id) ? "ACTIVE" : "PAUSED";
  }
  return { campaign: "PAUSED", adSets, ads };
}

function assetRequests(operation: RunnerOperation) {
  const workspace = toWorkspaceId(operation.workspaceId);
  if (operation.kind === "create_paused") {
    const snapshot = operation.snapshot as CampaignSnapshot;
    const rows = snapshot.adSets.flatMap((set) => set.ads);
    if (rows.some((ad) => !ad.creativeReference || !ad.creativeVersion))
      return null;
    return rows.map((ad) => ({
      workspaceId: workspace,
      assetId: ad.creativeReference as string,
      usage: "advertising" as const,
      expectedVersion: ad.creativeVersion as string,
      constraints: PAID_IMAGE_CONSTRAINTS,
    }));
  }
  const expected = expectedHierarchyFor(operation);
  if (!expected) return null;
  const ads = expected.adSets.flatMap((set) => set.ads);
  if (
    ads.some(
      (ad) => !ad.creative.creativeReference || !ad.creative.creativeVersion,
    )
  )
    return null;
  return ads.map((ad) => ({
    workspaceId: workspace,
    assetId: ad.creative.creativeReference as string,
    usage: "advertising" as const,
    expectedVersion: ad.creative.creativeVersion as string,
    constraints: PAID_IMAGE_CONSTRAINTS,
  }));
}

async function assetsReadyInTransaction(
  tx: AppTx,
  assets: CreativeAssetPort,
  operation: RunnerOperation,
): Promise<boolean> {
  const requests = assetRequests(operation);
  if (!requests) return false;
  try {
    return await assets.withReadyAssets(tx, requests, async (ready) => {
      if (operation.kind !== "create_paused") return true;
      const snapshot = operation.snapshot as CampaignSnapshot;
      const expected = new Map(
        snapshot.adSets.flatMap((set) =>
          set.ads.map((ad) => [ad.creativeReference ?? "", ad] as const),
        ),
      );
      return ready.every((asset) => {
        const ad = expected.get(asset.assetId) as
          | (typeof snapshot.adSets)[number]["ads"][number]
          | undefined;
        const manifest = (
          ad as unknown as
            | {
                creativeAsset?: {
                  checksumSha256: string;
                  mimeType: string;
                  measuredBytes: number;
                };
              }
            | undefined
        )?.creativeAsset;
        return Boolean(
          manifest &&
            manifest.checksumSha256 === asset.checksumSha256 &&
            manifest.mimeType === asset.mimeType &&
            manifest.measuredBytes === asset.measuredBytes &&
            asset.version === ad?.creativeVersion,
        );
      });
    });
  } catch {
    return false;
  }
}

export function createAdvertisingRunnerRepository(
  deps: AdvertisingServerDependencies,
  capability: ServiceCapability,
  job: { workspaceId: string; initiatorUserId: string; operationId: string },
): RunnerRepository {
  const withMutation = deps.withServiceMutation ?? withServiceWorkspaceMutation;
  const originals = new Map<string, OriginalAdvertisingDispatch>();
  const service = <T>(
    work: (tx: AppTx, ctx: ServiceWorkspaceContext) => Promise<T>,
  ) =>
    withMutation(
      capability,
      { workspaceId: job.workspaceId, initiatorUserId: job.initiatorUserId },
      "owner",
      work,
    );
  return {
    async claim({ workerId, now: claimTime, leaseMs }) {
      return service(async (tx) => {
        const dispatch = await claimAdvertisingOperation(tx, {
          workspaceId: job.workspaceId,
          operationId: job.operationId,
          workerId,
          now: claimTime,
          leaseMs,
        });
        if (dispatch) return toRunnerOperation(dispatch, false);
        const reconciliation = await claimAdvertisingReconciliationOperation(
          tx,
          {
            workspaceId: job.workspaceId,
            operationId: job.operationId,
            workerId,
            now: claimTime,
            leaseMs,
          },
        );
        return reconciliation ? toRunnerOperation(reconciliation, true) : null;
      });
    },
    async heartbeat({ operation, workerId, now: heartbeatAt, leaseMs }) {
      return service((tx) =>
        renewAdvertisingLease(tx, {
          workspaceId: job.workspaceId,
          operationId: operation.id,
          workerId,
          fence: operation.fence,
          now: heartbeatAt,
          leaseMs,
        }),
      );
    },
    async reserve({ operation, step, workerId, now: reserveAt }) {
      try {
        const original = await service(async (tx, ctx) => {
          if (
            !(await assetsReadyInTransaction(
              tx,
              deps.creativeAssets,
              operation,
            ))
          )
            return null;
          await reserveAdvertisingStep(tx, {
            workspaceId: job.workspaceId,
            operationId: operation.id,
            actorId: operation.actorId,
            ordinal: step.ordinal,
            workerId,
            fence: operation.fence,
            now: reserveAt,
          });
          return retainOriginalOperationDispatchInTransaction(tx, ctx.service, {
            workspaceId: job.workspaceId,
            operationId: operation.id,
            ordinal: step.ordinal,
            workerId,
            fence: operation.fence,
          });
        });
        if (!original) return false;
        // Installed only AFTER the actual transaction commits. A rollback never
        // exposes original completion authority or permits the transport.
        originals.set(
          `${operation.id}:${step.ordinal}:${operation.fence}`,
          original,
        );
        return true;
      } catch {
        return false;
      }
    },
    async record({ operation, step, workerId, result, now: recordAt }) {
      const original = originals.get(
        `${operation.id}:${step.ordinal}:${operation.fence}`,
      );
      if (!original)
        throw conflict("The original dispatcher reservation is unavailable.");
      await (deps.db ?? getDb()).transaction((tx) =>
        retainOriginalDispatchResultInTransaction(
          tx,
          capability,
          original,
          result,
        ),
      );
      try {
        return await service(async (tx) => {
          const persisted = await recordAdvertisingStepResult(tx, {
            workspaceId: job.workspaceId,
            operationId: operation.id,
            ordinal: step.ordinal,
            workerId,
            fence: operation.fence,
            result,
            now: recordAt,
          });
          return persisted.acceptedByFence;
        });
      } catch (error) {
        // Current authority can disappear while the original transport is in
        // flight. Its immutable receipt above survives; no acceptance is made.
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          ["NOT_FOUND", "FORBIDDEN", "CONFLICT"].includes(String(error.code))
        )
          return false;
        throw error;
      }
    },
    async finish({
      operation,
      workerId,
      state,
      outcome,
      safeError,
      reconcileDelayMs,
      now: finishAt,
    }) {
      return service((tx) =>
        finishAdvertisingOperation(tx, {
          workspaceId: job.workspaceId,
          operationId: operation.id,
          workerId,
          fence: operation.fence,
          state,
          outcome,
          safeError,
          reconcileDelayMs,
          now: finishAt,
        }),
      );
    },
  };
}

function makeAuthorizer(
  deps: AdvertisingServerDependencies,
  capability: ServiceCapability,
  job: { workspaceId: string; initiatorUserId: string; operationId: string },
): RunnerAuthorization {
  const withMutation = deps.withServiceMutation ?? withServiceWorkspaceMutation;
  return async (input) => {
    if (deps.provider.availability().status !== "available")
      return {
        allowed: false,
        safeReason: "Meta provider configuration is unavailable.",
      };
    const local = await withMutation(
      capability,
      { workspaceId: input.workspaceId, initiatorUserId: input.actorId },
      "owner",
      async (tx) => {
        const [campaign] = await tx
          .select()
          .from(advertisingCampaigns)
          .where(
            and(
              eq(advertisingCampaigns.workspaceId, input.workspaceId),
              eq(advertisingCampaigns.id, input.campaignId),
            ),
          )
          .limit(1);
        if (!campaign || campaign.accountId === null) return null;
        const [account] = await tx
          .select()
          .from(advertisingAccounts)
          .where(
            and(
              eq(advertisingAccounts.workspaceId, input.workspaceId),
              eq(advertisingAccounts.id, campaign.accountId),
            ),
          )
          .limit(1);
        if (!account) return null;
        const [connection] = await tx
          .select()
          .from(advertisingConnections)
          .where(
            and(
              eq(advertisingConnections.workspaceId, input.workspaceId),
              eq(advertisingConnections.id, account.connectionId),
            ),
          )
          .limit(1);
        const [operation] = await tx
          .select()
          .from(advertisingOperations)
          .where(
            and(
              eq(advertisingOperations.workspaceId, input.workspaceId),
              eq(advertisingOperations.id, input.operationId),
              eq(advertisingOperations.actorId, input.actorId),
            ),
          )
          .limit(1);
        if (
          !connection ||
          !operation ||
          account.state !== "connected" ||
          connection.state !== "connected" ||
          account.revision !== input.accountRevision ||
          connection.revision !== input.connectionRevision
        )
          return null;
        if (
          !(await assetsReadyInTransaction(tx, deps.creativeAssets, {
            ...operation,
            snapshot: input.snapshot,
            kind: operation.kind,
            steps: [],
          } as unknown as RunnerOperation))
        )
          return null;
        const caps = account.capabilities;
        const trafficOptimizationGoal =
          typeof caps.trafficOptimizationGoal === "string"
            ? caps.trafficOptimizationGoal
            : null;
        const trafficBillingEvent =
          typeof caps.trafficBillingEvent === "string"
            ? caps.trafficBillingEvent
            : null;
        const minimumDailyMinor =
          typeof caps.minimumDailyMinor === "string"
            ? caps.minimumDailyMinor
            : null;
        const minimumLifetimeMinor =
          typeof caps.minimumLifetimeMinor === "string"
            ? caps.minimumLifetimeMinor
            : null;
        const maximumBudgetMinor =
          typeof caps.maximumBudgetMinor === "string"
            ? caps.maximumBudgetMinor
            : null;
        const amountMinor = campaign.amountMinor?.toString() ?? null;
        const minimum =
          campaign.budgetMode === "daily"
            ? minimumDailyMinor
            : campaign.budgetMode === "lifetime"
              ? minimumLifetimeMinor
              : null;
        if (
          !amountMinor ||
          !minimum ||
          !maximumBudgetMinor ||
          !/^\d+$/.test(amountMinor) ||
          !/^\d+$/.test(minimum) ||
          !/^\d+$/.test(maximumBudgetMinor)
        )
          return null;
        try {
          const amount = BigInt(amountMinor);
          if (amount < BigInt(minimum) || amount > BigInt(maximumBudgetMinor))
            return null;
        } catch {
          return null;
        }
        if (
          !trafficOptimizationGoal ||
          !trafficBillingEvent ||
          campaign.currency !== account.currency ||
          campaign.displayTimezone !== account.providerTimezone
        )
          return null;
        const campaignStart = campaign.startsAt?.toISOString() ?? null;
        const campaignEnd = campaign.endsAt?.toISOString() ?? null;
        const nowMs = (deps.now ?? (() => new Date()))().getTime();
        if (
          !campaignStart ||
          !campaignEnd ||
          Date.parse(campaignStart) <= nowMs ||
          Date.parse(campaignEnd) <= nowMs
        )
          return null;
        let validationSnapshot: CampaignSnapshot | null = null;
        if (operation.kind === "create_paused") {
          const snapshot = input.snapshot as CampaignSnapshot;
          if (
            campaign.lifecycle !== "submitting" ||
            snapshot.campaign.revision !== campaign.revision ||
            snapshot.campaign.accountId !== account.id ||
            snapshot.campaign.name !== campaign.name ||
            snapshot.campaign.objective !== campaign.objective ||
            snapshot.campaign.budgetMode !== campaign.budgetMode ||
            snapshot.campaign.amountMinor !== amountMinor ||
            snapshot.campaign.currency !== campaign.currency ||
            snapshot.campaign.startsAt !== campaignStart ||
            snapshot.campaign.endsAt !== campaignEnd ||
            snapshot.campaign.timezone !== campaign.displayTimezone ||
            snapshot.account.currency !== account.currency ||
            snapshot.account.timezone !== account.providerTimezone ||
            snapshot.account.trafficOptimizationGoal !==
              trafficOptimizationGoal ||
            snapshot.account.trafficBillingEvent !== trafficBillingEvent
          )
            return null;
          validationSnapshot = {
            ...snapshot,
            account: {
              ...snapshot.account,
              minimumDailyMinor,
              minimumLifetimeMinor,
              maximumBudgetMinor,
            },
          } as CampaignSnapshot;
        } else {
          const expected = expectedHierarchyFor({
            ...operation,
            snapshot: input.snapshot,
          } as unknown as RunnerOperation);
          if (
            !expected ||
            campaign.lifecycle !== "accepted" ||
            expected.accountLocalId !== account.id ||
            expected.accountId !== account.externalAccountId ||
            expected.campaignObjective !== campaign.objective ||
            expected.currency !== campaign.currency ||
            expected.timezone !== campaign.displayTimezone ||
            expected.budgetMode !== campaign.budgetMode ||
            expected.amountMinor !== amountMinor ||
            expected.startsAt !== campaignStart ||
            expected.endsAt !== campaignEnd ||
            expected.adSets.some(
              (set) =>
                set.optimizationGoal !== trafficOptimizationGoal ||
                set.billingEvent !== trafficBillingEvent,
            )
          )
            return null;
        }
        return {
          accountId: account.id,
          secretRef: connection.secretRef,
          planningReference: campaign.planningReference,
          planningVersion: campaign.planningVersion,
          validationSnapshot,
        };
      },
    );
    if (!local?.secretRef)
      return {
        allowed: false,
        safeReason: "Secure Meta credential access is unavailable.",
      };
    if (
      input.snapshot &&
      (input.snapshot as CampaignSnapshot).schemaVersion === 1
    ) {
      const snapshot = input.snapshot as CampaignSnapshot;
      if (
        snapshot.adSets.some((set) => set.ads.some((ad) => ad.creativeAsset)) &&
        deps.imageUploadReady !== true
      )
        return {
          allowed: false,
          safeReason:
            "Private Creative image delivery is unavailable; no provider object was created.",
        };
      const issues = await deps.provider.preflight(
        local.validationSnapshot ?? snapshot,
      );
      if (issues.length)
        return {
          allowed: false,
          safeReason:
            issues[0]?.message ??
            "Fresh Meta schedule or account limits failed.",
        };
    }
    const dependencyVersions = input.dependencyVersions ?? {};
    if (local.planningReference !== null) {
      const reviewed = dependencyVersions.planning;
      if (
        !local.planningVersion ||
        !reviewed ||
        typeof reviewed !== "object" ||
        Array.isArray(reviewed) ||
        (reviewed as Record<string, unknown>).reference !==
          local.planningReference ||
        (reviewed as Record<string, unknown>).version !== local.planningVersion
      )
        return {
          allowed: false,
          safeReason:
            "The attached planning reference is missing or changed from the immutable review.",
        };
      const planning = await deps.planning.check({
        ...input,
        dependencyVersions,
        reference: local.planningReference,
        version: local.planningVersion,
      });
      if (!planning.allowed)
        return {
          allowed: false,
          safeReason:
            planning.safeReason ??
            "Planning dependency validation is unavailable.",
        };
      if (
        planning.version !== undefined &&
        planning.version !== local.planningVersion
      )
        return {
          allowed: false,
          safeReason: "The attached planning version changed after review.",
        };
    }
    const billing = await deps.billing.check({ ...input, dependencyVersions });
    if (!billing.allowed)
      return {
        allowed: false,
        safeReason:
          billing.safeReason ?? "Billing launch eligibility is unavailable.",
      };
    const token = await deps.credentials.getCredential({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      accountId: local.accountId,
      secretRef: local.secretRef,
    });
    return token
      ? { allowed: true, token }
      : {
          allowed: false,
          safeReason: "Secure Meta credential access is unavailable.",
        };
  };
}

function makeRunnerInput(
  deps: AdvertisingServerDependencies,
  capability: ServiceCapability,
  candidate: AdvertisingJobCandidate,
): RunnerInput {
  const job = {
    workspaceId: candidate.workspaceId,
    initiatorUserId: candidate.initiatorUserId,
    operationId: candidate.operationId,
  };
  return {
    repository: createAdvertisingRunnerRepository(deps, capability, job),
    provider: deps.provider,
    dispatchContext: (operation, signal) =>
      ({
        workspaceId: operation.workspaceId,
        initiatorUserId: operation.actorId,
        operationId: operation.id,
        serviceCapability: capability,
        signal,
      }) satisfies ProviderDispatchContext,
    authorize: makeAuthorizer(deps, capability, job),
    workerId: deps.workerId?.() ?? randomUUID(),
    now: deps.now,
    verifyPaused: async ({
      provider,
      token,
      snapshot,
      dependencyVersions,
      providerIds,
      signal,
    }) => {
      try {
        const resolved = providerImageSnapshot(snapshot, providerIds);
        const expected = buildExpectedRemoteHierarchy(
          resolved,
          providerIds,
          dependencyStrings(dependencyVersions),
        );
        const inspected = await provider.inspectHierarchy(
          token,
          expected,
          undefined,
          signal,
        );
        const expectedSets = expected.adSets.map((set) => set.id).sort();
        const expectedAds = expected.adSets
          .flatMap((set) => set.ads.map((ad) => ad.id))
          .sort();
        const matches =
          inspected.complete &&
          inspected.blockers.length === 0 &&
          inspected.campaignStatus === "PAUSED" &&
          inspected.fingerprint !== null &&
          inspected.membership !== null &&
          JSON.stringify([...inspected.membership.adSetIds].sort()) ===
            JSON.stringify(expectedSets) &&
          JSON.stringify([...inspected.membership.adIds].sort()) ===
            JSON.stringify(expectedAds);
        return {
          confirmedPaused: matches,
          safeReason: matches
            ? undefined
            : "Meta has not verified the complete exact paused hierarchy.",
          evidence: {
            observedAt: inspected.observedAt,
            fingerprint: inspected.fingerprint,
            blockers: inspected.blockers,
          },
        };
      } catch {
        return {
          confirmedPaused: false,
          safeReason: "Exact paused hierarchy verification is unavailable.",
        };
      }
    },
    verifyActivation: async ({
      operation,
      provider,
      token,
      completedStepOrdinals,
      nextStep,
      signal,
    }) => {
      try {
        const expected = expectedHierarchyFor(operation);
        if (!expected)
          return {
            eligible: false,
            safeReason: "Activation review hierarchy is unavailable.",
          };
        const statuses = activationStatuses(
          expected,
          completedStepOrdinals,
          operation,
        );
        const inspected = await provider.inspectHierarchy(
          token,
          expected,
          statuses,
          signal,
        );
        const exact =
          inspected.complete &&
          inspected.blockers.length === 0 &&
          inspected.campaignStatus === "PAUSED" &&
          inspected.membership !== null;
        const campaignLastReady =
          nextStep.kind !== "activate_campaign" ||
          completedStepOrdinals.length === operation.steps.length - 1;
        return {
          eligible: exact && campaignLastReady,
          safeReason:
            "Fresh complete hierarchy, child status and campaign paused checks did not pass.",
          evidence: {
            observedAt: inspected.observedAt,
            fingerprint: inspected.fingerprint,
            blockers: inspected.blockers,
            beforeOrdinal: nextStep.ordinal,
          },
        };
      } catch {
        return {
          eligible: false,
          safeReason:
            "Fresh complete hierarchy verification did not finish within the worker deadline.",
        };
      }
    },
    verifyActivated: async ({ operation, provider, token, signal }) => {
      try {
        const expected = expectedHierarchyFor(operation);
        if (!expected)
          return {
            confirmedActive: false,
            safeReason: "Activation review hierarchy is unavailable.",
          };
        const statuses: ExpectedHierarchyStatuses = {
          campaign: "ACTIVE",
          adSets: Object.fromEntries(
            expected.adSets.map((set) => [set.id, "ACTIVE"]),
          ),
          ads: Object.fromEntries(
            expected.adSets.flatMap((set) =>
              set.ads.map((ad) => [ad.id, "ACTIVE"]),
            ),
          ),
        };
        const inspected = await provider.inspectHierarchy(
          token,
          expected,
          statuses,
          signal,
        );
        const complete =
          inspected.complete &&
          inspected.blockers.length === 0 &&
          inspected.campaignStatus === "ACTIVE" &&
          inspected.membership !== null;
        return {
          confirmedActive: complete,
          safeReason: complete
            ? undefined
            : "Complete exact ACTIVE hierarchy readback is unavailable.",
          evidence: {
            observedAt: inspected.observedAt,
            fingerprint: inspected.fingerprint,
            blockers: inspected.blockers,
          },
        };
      } catch {
        return {
          confirmedActive: false,
          safeReason:
            "Complete exact ACTIVE hierarchy readback did not finish within the worker deadline.",
        };
      }
    },
    reconcile: async ({ operation, provider, token, signal }) => {
      if (operation.kind === "activate") {
        const expected = expectedHierarchyFor(operation);
        if (!expected)
          return {
            state: "unresolved",
            safeReason: "Activation expected hierarchy is unavailable.",
          };
        const statuses: ExpectedHierarchyStatuses = {
          campaign: "ACTIVE",
          adSets: Object.fromEntries(
            expected.adSets.map((set) => [set.id, "ACTIVE"]),
          ),
          ads: Object.fromEntries(
            expected.adSets.flatMap((set) =>
              set.ads.map((ad) => [ad.id, "ACTIVE"]),
            ),
          ),
        };
        let inspected: Awaited<
          ReturnType<AdvertisingProvider["inspectHierarchy"]>
        >;
        try {
          inspected = await provider.inspectHierarchy(
            token,
            expected,
            statuses,
            signal,
          );
        } catch {
          return {
            state: "unresolved",
            safeReason:
              "Activation reconciliation did not finish within the worker deadline.",
          };
        }
        if (
          inspected.complete &&
          inspected.blockers.length === 0 &&
          inspected.campaignStatus === "ACTIVE" &&
          inspected.membership
        )
          return {
            state: "accepted",
            evidence: {
              observedAt: inspected.observedAt,
              fingerprint: inspected.fingerprint,
            },
          };
        return {
          state: "unresolved",
          safeReason:
            "Activation remains uncertain; provider status does not prove the delayed write is quiescent.",
          evidence: { blockers: inspected.blockers },
        };
      }
      const ids = new Map(
        operation.steps
          .filter((step) => step.providerId)
          .map((step) => [step.request.providerKey, step.providerId as string]),
      );
      const snapshot = campaignSnapshotFor(operation);
      if (
        !snapshot ||
        operation.steps.some((step) => !ids.has(step.request.providerKey))
      )
        return {
          state: "unresolved",
          safeReason:
            "A provider write lacks a durable ID; no safe retry or complete hierarchy lookup is available.",
        };
      try {
        const expected = buildExpectedRemoteHierarchy(
          providerImageSnapshot(snapshot, ids),
          ids,
          dependencyStrings(operation.dependencyVersions),
        );
        const inspected = await provider.inspectHierarchy(
          token,
          expected,
          undefined,
          signal,
        );
        const exact =
          inspected.complete &&
          inspected.blockers.length === 0 &&
          inspected.campaignStatus === "PAUSED" &&
          inspected.membership !== null;
        if (exact)
          return {
            state: "accepted",
            evidence: {
              observedAt: inspected.observedAt,
              fingerprint: inspected.fingerprint,
            },
          };
        return {
          state: "unresolved",
          safeReason:
            "Paused creation remains uncertain; provider absence is not dispatcher quiescence.",
          evidence: { blockers: inspected.blockers },
        };
      } catch {
        return {
          state: "unresolved",
          safeReason: "Read-only provider reconciliation is unavailable.",
        };
      }
    },
  };
}

export function createAdvertisingServerComposition(
  dependencies: AdvertisingServerDependencies,
) {
  const now = dependencies.now ?? (() => new Date());
  const listCandidates =
    dependencies.listCandidates ??
    (async (limit: number, at: Date) => {
      const db = dependencies.db ?? getDb();
      return db
        .select({
          operationId: advertisingOperations.id,
          workspaceId: advertisingOperations.workspaceId,
          initiatorUserId: advertisingOperations.actorId,
          state: advertisingOperations.state,
          leaseExpiresAt: advertisingOperations.leaseExpiresAt,
          nextReconcileAt: advertisingOperations.nextReconcileAt,
        })
        .from(advertisingOperations)
        .where(
          or(
            eq(advertisingOperations.state, "queued"),
            and(
              eq(advertisingOperations.state, "reconciliation_required"),
              lte(advertisingOperations.nextReconcileAt, at),
            ),
            and(
              eq(advertisingOperations.state, "running"),
              lte(advertisingOperations.leaseExpiresAt, at),
            ),
          ),
        )
        .orderBy(
          asc(advertisingOperations.createdAt),
          asc(advertisingOperations.id),
        )
        .limit(limit);
    });
  const withMutation =
    dependencies.withServiceMutation ?? withServiceWorkspaceMutation;

  async function runWorkspaceOperation(
    capability: ServiceCapability,
    candidate: AdvertisingJobCandidate,
    options: { budgetMs?: number } = {},
  ) {
    const workerId = dependencies.workerId?.() ?? randomUUID();
    if (candidate.state === "running") {
      await withMutation(
        capability,
        {
          workspaceId: candidate.workspaceId,
          initiatorUserId: candidate.initiatorUserId,
        },
        "owner",
        (tx) =>
          quarantineExpiredAdvertisingOperations(tx, {
            workspaceId: candidate.workspaceId,
            now: now(),
            limit: 1,
          }).then(() => undefined),
      );
      return {
        claimed: 0,
        results: [
          {
            operationId: candidate.operationId,
            state: "reconciliation_required",
          },
        ],
      };
    }
    const runnerInput = makeRunnerInput(dependencies, capability, candidate);
    const result = await runAdvertisingOperations({
      ...runnerInput,
      workerId,
      maxOperations: 1,
      maxDurationMs: Math.min(options.budgetMs ?? 25_000, 30_000),
    });
    return { claimed: result.results.length, results: result.results };
  }

  async function runBatch(
    capability: ServiceCapability,
    options: { limit?: number; budgetMs?: number } = {},
  ): Promise<AdvertisingRunResult> {
    const limit = Math.max(1, Math.min(25, Math.floor(options.limit ?? 10)));
    const budgetMs = Math.max(
      1_000,
      Math.min(30_000, options.budgetMs ?? 25_000),
    );
    const started = now().getTime();
    const candidates = await listCandidates(limit, now());
    const result: AdvertisingRunResult = {
      candidates: candidates.length,
      claimed: 0,
      accepted: 0,
      rejected: 0,
      unresolved: 0,
      manualResolutionRequired: 0,
      quarantined: 0,
      blocked: 0,
      remaining: false,
    };
    for (const candidate of candidates) {
      if (now().getTime() - started >= budgetMs) break;
      try {
        const one = await runWorkspaceOperation(capability, candidate, {
          budgetMs: budgetMs - (now().getTime() - started),
        });
        result.claimed += one.claimed;
        for (const item of one.results) {
          if (item.state === "accepted") result.accepted += 1;
          else if (item.state === "rejected") result.rejected += 1;
          else if (item.state === "manual_resolution_required")
            result.manualResolutionRequired += 1;
          else if (item.state === "reconciliation_required")
            result.unresolved += 1;
          if (candidate.state === "running") result.quarantined += 1;
        }
      } catch {
        dependencies.onUnauthorizedJob?.(candidate);
        result.blocked += 1;
      }
    }
    const db = dependencies.db ?? getDb();
    result.remaining = Boolean(
      (
        await db
          .select({ id: advertisingOperations.id })
          .from(advertisingOperations)
          .where(
            or(
              eq(advertisingOperations.state, "queued"),
              eq(advertisingOperations.state, "reconciliation_required"),
              and(
                eq(advertisingOperations.state, "running"),
                lte(advertisingOperations.leaseExpiresAt, now()),
              ),
            ),
          )
          .limit(1)
      )[0],
    );
    return result;
  }

  return { runBatch, runWorkspaceOperation };
}

const unavailableCredentials: ProviderCredentialResolver = {
  async getCredential() {
    return null;
  },
};
const unavailablePolicy: AdvertisingDependencyPolicy = {
  async check() {
    return {
      allowed: false,
      safeReason: "The required workspace dependency policy is unavailable.",
    };
  },
};

function createProductionComposition() {
  return createAdvertisingServerComposition({
    provider: createMetaProvider({
      appId: process.env.META_ADS_APP_ID,
      appSecret: process.env.META_ADS_APP_SECRET,
      apiVersion: process.env.META_ADS_API_VERSION,
    }),
    creativeAssets: createCreativeAssetPort(),
    credentials: unavailableCredentials,
    planning: unavailablePolicy,
    billing: unavailablePolicy,
  });
}

let productionComposition:
  | ReturnType<typeof createProductionComposition>
  | undefined;
function getProductionComposition() {
  if (!productionComposition)
    productionComposition = createProductionComposition();
  return productionComposition;
}

export function runAdvertisingJobBatch(
  capability: ServiceCapability,
  options: { limit?: number; budgetMs?: number } = {},
) {
  return getProductionComposition().runBatch(capability, options);
}

export function runAdvertisingJobFromPersistedCandidate(
  capability: ServiceCapability,
  candidate: AdvertisingJobCandidate,
  options: { budgetMs?: number } = {},
) {
  return getProductionComposition().runWorkspaceOperation(
    capability,
    candidate,
    options,
  );
}
