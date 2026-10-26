/** Server-only contracts shared with Identity, Creative and Provisioning. */
export type BillingRole = "owner" | "member";
export type WorkspaceContext = {
  actorId: string;
  workspaceId: string;
  role: BillingRole;
  membershipVersion: string;
  ownershipVersion: string;
};

export type BillingErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "INVALID_INPUT"
  | "IDEMPOTENCY_CONFLICT"
  | "INSUFFICIENT_CREDITS"
  | "ENTITLEMENT_DENIED"
  | "CONFIGURATION_UNAVAILABLE"
  | "RECONCILIATION_PENDING";

export class BillingError extends Error {
  constructor(
    readonly code: BillingErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "BillingError";
  }
}

export type BillingCapability =
  | "creative.dispatch"
  | "creative.static"
  | "creative.video"
  | "storage.write"
  | "api.access";

export type EntitlementDecision = {
  capability: BillingCapability;
  decision: "allowed" | "denied" | "unavailable";
  reason: string;
  effectiveAt: string | null;
  cap: string | null;
  used: string | null;
};

export type ConfiguredBillingSummaryReadResult = {
  availability: { state: "configured" };
  scope: "account" | "workspace";
  plan: {
    name: string;
    status: string;
    paidPeriodEnd: string | null;
  } | null;
  credits: {
    available: string;
    expiredAvailable: string;
    reserved: string;
  } | null;
  capabilities: Array<
    Pick<EntitlementDecision, "capability" | "decision" | "reason">
  >;
  financialHold?: boolean;
  asOf: string;
};

export type UnconfiguredBillingSummaryReadResult = {
  availability: {
    state: "unconfigured";
    reason: "workspace_billing_unconfigured";
  };
  scope: "workspace";
  plan: null;
  credits: null;
  capabilities: Array<{
    capability: BillingCapability;
    decision: "unavailable";
    reason: "workspace_billing_unconfigured";
  }>;
  asOf: string;
};

export type BillingSummaryReadResult =
  | ConfiguredBillingSummaryReadResult
  | UnconfiguredBillingSummaryReadResult;

/** Creative owns the generation job/outbox; this is called within its transaction. */
export interface CreativeAdmissionPort<Tx> {
  authorizeReservedDispatch(
    tx: Tx,
    context: WorkspaceContext,
    command: { operationId: string; jobId: string; idempotencyKey: string },
  ): Promise<{ authorized: true; billingOperationId: string }>;
}

export type ServiceContext = {
  readonly principal: "provisioning";
  readonly operationId: string;
  readonly workspaceId: string;
  readonly initiatorUserId: string;
  readonly capability: "purchase-payment";
  /** Opaque module-issued token; plain caller-provided strings are never accepted. */
  readonly authorization: object;
};
