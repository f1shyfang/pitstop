import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, lte, or } from "drizzle-orm";
import { conflict } from "@/lib/api/errors";
import type { AppDb, AppTx } from "@/lib/db";
import { getDb } from "@/lib/db";
import {
  type ServiceCapability,
  type ServiceWorkspaceContext,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import {
  type CreativeAssetPort,
  createCreativeAssetPort,
} from "@/modules/creative/infrastructure/creative-asset";
import { workspaceId as toWorkspaceId } from "@/modules/identity/domain/ids";
import type { CampaignSnapshot } from "../domain/advertising";
import type {
  AdvertisingProvider,
  ProviderDispatchContext,
  ProviderDispatchStep,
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
  reviewSnapshotHash,
  sha256,
  stableJson,
  validatePausedProviderPlan,
} from "./operations";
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
    // Reconciliation skips reservation, so it must also verify the review binding.
    dependencyVersions:
      claim.review.snapshotHash === operation.snapshotHash
        ? claim.review.dependencyVersions
        : undefined,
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
  return null;
}

function reviewedPausedPlan(operation: RunnerOperation) {
  const snapshot = campaignSnapshotFor(operation);
  const versions = operation.dependencyVersions;
  const execution = versions?.advertisingExecution as
    | { providerPlanHash?: string }
    | undefined;
  if (
    !snapshot ||
    !versions ||
    !execution?.providerPlanHash ||
    snapshot.campaign.workspaceId !== operation.workspaceId ||
    snapshot.campaign.id !== operation.campaignId ||
    operation.steps.some(
      (step) =>
        step.kind !== step.request?.kind ||
        step.ordinal !== step.request?.ordinal,
    )
  )
    return false;
  try {
    const steps = validatePausedProviderPlan(
      snapshot,
      operation.steps.map((step) => step.request),
    );
    return (
      sha256(stableJson(steps)) === execution.providerPlanHash &&
      reviewSnapshotHash({ ...operation, dependencyVersions: versions }) ===
        operation.snapshotHash
    );
  } catch {
    return false;
  }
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

function assetRequests(operation: RunnerOperation) {
  if (operation.kind !== "create_paused") return null;
  const workspace = toWorkspaceId(operation.workspaceId);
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

async function assetsReadyInTransaction(
  tx: AppTx,
  assets: CreativeAssetPort,
  operation: RunnerOperation,
): Promise<boolean> {
  const requests = assetRequests(operation);
  if (!requests) return false;
  try {
    return await assets.withReadyAssets(tx, requests, async (ready) => {
      if (ready.length !== requests.length) return false;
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
      if (operation.kind !== "create_paused" || operation.reconciliationOnly)
        return false;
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
  claim: RunnerOperation,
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
          operation.kind !== "create_paused" ||
          operation.campaignId !== input.campaignId ||
          operation.snapshotHash !== claim.snapshotHash ||
          account.state !== "connected" ||
          connection.state !== "connected" ||
          account.revision !== input.accountRevision ||
          connection.revision !== input.connectionRevision
        )
          return null;
        if (!(await assetsReadyInTransaction(tx, deps.creativeAssets, claim)))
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
        const snapshot = input.snapshot as CampaignSnapshot;
        if (
          campaign.lifecycle !==
            (claim.reconciliationOnly
              ? "reconciliation_required"
              : "submitting") ||
          snapshot.account.id !== account.id ||
          snapshot.account.externalAccountId !== account.externalAccountId ||
          snapshot.account.revision !== account.revision ||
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
        const validationSnapshot = {
          ...snapshot,
          account: {
            ...snapshot.account,
            minimumDailyMinor,
            minimumLifetimeMinor,
            maximumBudgetMinor,
          },
        } as CampaignSnapshot;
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
    const snapshot = local.validationSnapshot;
    if (
      snapshot.adSets.some((set) => set.ads.some((ad) => ad.creativeAsset)) &&
      deps.imageUploadReady !== true
    )
      return {
        allowed: false,
        safeReason:
          "Private Creative image delivery is unavailable; no provider object was created.",
      };
    const issues = await deps.provider.preflight(snapshot);
    if (issues.length)
      return {
        allowed: false,
        safeReason:
          issues[0]?.message ?? "Fresh Meta schedule or account limits failed.",
      };
    const dependencyVersions = input.dependencyVersions ?? {};
    const reviewed = dependencyVersions.planning;
    if (
      local.planningReference !== null ||
      local.planningVersion !== null ||
      reviewed !== undefined
    ) {
      if (
        !local.planningReference?.trim() ||
        !local.planningVersion?.trim() ||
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
      const planning = await deps.planning
        .check({
          ...input,
          dependencyVersions,
          reference: local.planningReference ?? undefined,
          version: local.planningVersion ?? undefined,
        })
        .catch(() => null);
      if (planning?.allowed !== true)
        return {
          allowed: false,
          safeReason:
            planning?.safeReason ??
            "Planning dependency validation is unavailable.",
        };
      if (planning.version !== local.planningVersion)
        return {
          allowed: false,
          safeReason: "The attached planning version changed after review.",
        };
    }
    const version = dependencyVersions.billing;
    if (typeof version !== "string" || !version.trim())
      return {
        allowed: false,
        safeReason: "Reviewed Billing launch policy is unavailable.",
      };
    const billing = await deps.billing
      .check({
        ...input,
        dependencyVersions,
        version,
      })
      .catch(() => null);
    if (billing?.allowed !== true || billing.version !== version)
      return {
        allowed: false,
        safeReason:
          billing?.safeReason ?? "Billing launch eligibility is unavailable.",
      };
    const token = await deps.credentials
      .getCredential({
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        accountId: local.accountId,
        secretRef: local.secretRef,
      })
      .catch(() => null);
    return token?.trim()
      ? { allowed: true, token }
      : {
          allowed: false,
          safeReason: "Secure Meta credential access is unavailable.",
        };
  };
}

const verifyPaused: RunnerInput["verifyPaused"] = async ({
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
      inspected.complete === true &&
      inspected.blockers.length === 0 &&
      inspected.campaignStatus === "PAUSED" &&
      Boolean(inspected.fingerprint?.trim()) &&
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
};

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
  const repository = createAdvertisingRunnerRepository(deps, capability, job);
  let authorize: RunnerAuthorization | undefined;
  return {
    repository: {
      ...repository,
      async claim(input) {
        const operation = await repository.claim(input);
        authorize =
          operation &&
          operation.workspaceId === job.workspaceId &&
          operation.actorId === job.initiatorUserId &&
          operation.id === job.operationId &&
          reviewedPausedPlan(operation)
            ? makeAuthorizer(deps, capability, operation)
            : undefined;
        return operation;
      },
    },
    provider: deps.provider,
    dispatchContext: (operation, signal) =>
      ({
        workspaceId: operation.workspaceId,
        initiatorUserId: operation.actorId,
        operationId: operation.id,
        serviceCapability: capability,
        signal,
      }) satisfies ProviderDispatchContext,
    authorize: async (input) =>
      authorize
        ? authorize(input)
        : {
            allowed: false,
            safeReason: "An exact reviewed paused creation plan is required.",
          },
    workerId: deps.workerId?.() ?? randomUUID(),
    now: deps.now,
    // #119: omit both activation callbacks. The runner stops before authorization.
    verifyPaused,
    reconcile: async ({ operation, provider, token, signal }) => {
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
      const result = await verifyPaused({
        provider,
        token,
        snapshot,
        providerIds: ids,
        dependencyVersions: operation.dependencyVersions,
        signal,
      });
      return {
        state: result.confirmedPaused ? "accepted" : "unresolved",
        evidence: result.evidence,
        safeReason: result.safeReason,
      };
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
