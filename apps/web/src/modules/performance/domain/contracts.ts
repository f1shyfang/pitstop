import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import type {
  PlanningRecommendationAcknowledgment,
  PlanningRecommendationCommand,
} from "@/modules/planning/application/accept-recommendation";

/** Server-resolved receipt destination; null preserves unmatched legacy decisions. */
export type PerformancePlanningDestination = Readonly<{
  planningCampaignId: string | null;
}>;

export type PerformanceConsentPurgeStatus =
  | "none"
  | "pending"
  | "blocked"
  | "complete";
export type PerformanceConsentState = Readonly<{
  enabled: boolean;
  generation: string;
  changedAt: string | null;
  purgeStatus: PerformanceConsentPurgeStatus;
}>;

export type PerformancePermission =
  | "performance:read"
  | "performance:write"
  | "performance:ingest";

/** Supplied by Identity. The browser never establishes workspace authority. */
export type PerformanceActorContext = {
  actorId: string;
  workspaceId: string;
  permissions: ReadonlySet<PerformancePermission>;
  analyticsEntitled: boolean;
  entitlementVersion: string | null;
  membershipVersion: number;
  /** Shared Identity AppTx. Present only inside a guarded workspace callback. */
  transaction?: AppTx;
  /** Genuine Identity context from the same guarded AppTx. */
  workspaceContext?: WorkspaceContext;
  importPrincipal?: ServiceWorkspaceContext;
};

/** Verified server-source grant propagated only inside the import handler scope. */
export type PerformanceSourceImportScope = Readonly<{
  sourceId: string;
  tokenNamespaceId: string | null;
  operation: "conversions" | "touchpoints" | "adjustments";
  nonce: string;
  requestHash: string;
  idempotencyKey: string;
}>;

export interface PerformanceIdentityPort {
  resolve(
    request: Request,
    permission: PerformancePermission,
    access?: "analytics" | "consent-recovery",
  ): Promise<PerformanceActorContext>;
}

export type ProviderCapability = {
  provider: string;
  configured: boolean;
  metrics: readonly string[];
  filters: readonly string[];
  reason?: "not_configured" | "contract_pending" | "unsupported";
};

export interface PerformanceProviderPort {
  capabilities(
    context: PerformanceActorContext,
  ): Promise<readonly ProviderCapability[]>;
  requestSync(input: {
    context: PerformanceActorContext;
    from: Date;
    to: Date;
    idempotencyKey: string;
  }): Promise<{
    status: "queued" | "unavailable";
    runId?: string;
    reason?: string;
  }>;
}

/**
 * Import callers must have owner-level ingest permission. Source and consent
 * data are looked up inside the authenticated workspace transaction.
 */
export interface PerformanceImportAuthorityPort {
  authorize(
    request: Request,
    operation: "conversions" | "touchpoints" | "adjustments",
    sourceId: string,
  ): Promise<{
    context: PerformanceActorContext;
    sourceId: string;
    tokenNamespaceId: string | null;
    consentGeneration: number;
    attributionAllowed: boolean;
  }>;
}

export interface PerformancePlacementPort {
  assertPlacements(
    context: PerformanceActorContext,
    sourceId: string,
    clicks: readonly { placementId: string; clickedAt: Date }[],
  ): Promise<void>;
}

export const unavailableImportAuthority: PerformanceImportAuthorityPort = {
  async authorize() {
    throw new PerformanceError(
      "UPSTREAM_FAILED",
      "Verified server import authority is not configured",
      503,
    );
  },
};

export interface PlanningHandoffPort {
  acceptRecommendation(input: {
    transaction: AppTx;
    context: WorkspaceContext;
    command: PlanningRecommendationCommand;
  }): Promise<PlanningRecommendationAcknowledgment>;
}

export class PerformanceError extends Error {
  constructor(
    readonly code:
      | "VALIDATION"
      | "CONFLICT"
      | "NOT_FOUND"
      | "FORBIDDEN"
      | "PLAN_REQUIRED"
      | "RATE_LIMITED"
      | "PROVIDER_UNAVAILABLE"
      | "UPSTREAM_FAILED"
      | "IDENTITY_UNAVAILABLE",
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "PerformanceError";
  }
}

export const unavailableIdentity: PerformanceIdentityPort = {
  async resolve() {
    throw new PerformanceError(
      "IDENTITY_UNAVAILABLE",
      "Workspace identity integration is unavailable",
      503,
    );
  },
};
