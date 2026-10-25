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
  entitlementVersion: number;
  membershipVersion: number;
  /** Shared Identity AppTx. Present only inside a guarded workspace callback. */
  transaction?: unknown;
};

export interface PerformanceIdentityPort {
  resolve(
    request: Request,
    permission: PerformancePermission,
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
 * Import callers must be owner-domain server integrations. Identity supplies an
 * authenticated grant and verified source identity; request JSON is never that grant.
 */
export interface PerformanceImportAuthorityPort {
  authorize(
    request: Request,
    operation: "conversions" | "touchpoints" | "adjustments",
  ): Promise<{
    context: PerformanceActorContext;
    sourceId: string;
    tokenNamespaceId: string | null;
    consentGeneration: number;
    attributionAllowed: boolean;
  }>;
}

export interface PerformancePlacementPort {
  assertPlacement(
    context: PerformanceActorContext,
    placementId: string,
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
    transaction: unknown;
    workspaceId: string;
    requestKey: string;
    actorId: string;
    payload: unknown;
    evidenceHash: string;
    authorizationVersion: number;
  }): Promise<{ acknowledgmentId: string; replayed: boolean }>;
}

export class PerformanceError extends Error {
  constructor(
    readonly code:
      | "VALIDATION"
      | "CONFLICT"
      | "NOT_FOUND"
      | "FORBIDDEN"
      | "PLAN_REQUIRED"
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
