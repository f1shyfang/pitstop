import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import {
  type ContextInput,
  contextInputSchema,
  type SocialHold,
  type SocialRequestKey,
  type SocialScope,
  type SocialSettlement,
} from "@/modules/creative/social-posts/domain/contracts";
import type { WorkspaceContext } from "../domain/contracts";
import { BillingError } from "../domain/contracts";
import {
  type BillingAuthorizationPort,
  type BillingTransaction,
  createTransactionCreditLedger,
  lockSettlementScopeInTransaction,
} from "./credit-ledger";

const MAX_UNITS = BigInt("9000000000000000");
const QUOTE_TTL_MS = 5 * 60 * 1000;
/** Server-owned action registry: catalog data can price only these shipped consumers. */
export const CONFIGURED_BILLING_ACTIONS = [
  "creative.static",
  "creative.video",
  "intelligence.research",
  "planning.relay",
] as const;
export type ConfiguredBillingAction =
  (typeof CONFIGURED_BILLING_ACTIONS)[number];
const ALLOWED_ACTIONS = new Set<string>(CONFIGURED_BILLING_ACTIONS);
type ConsumerAuthorization = Pick<
  BillingAuthorizationPort,
  "lockAuthorizedBillingScope" | "authorizeOperation"
>;
export type WorkspaceOperationLookupAuthorization = {
  /** Membership-only fence; must work for the original workspace after a funding link is closed. */
  authorizeWorkspaceMemberForOperationLookup(
    tx: BillingTransaction,
    context: WorkspaceContext,
  ): Promise<void>;
};
type Snapshot = {
  features?: Record<string, unknown>;
  generationActions?: Record<string, unknown>;
  pricedActions?: Record<string, unknown>;
};

type SafeInputField =
  | { type: "string"; minLength: number; maxLength: number; enum?: string[] }
  | { type: "integer"; minimum: number; maximum: number }
  | { type: "boolean" };
const RESERVED_PROPERTY_NAMES = new Set([
  "__proto__",
  "constructor",
  "toString",
  "toLocaleString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

function plainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (Object.getPrototypeOf(value) === Object.prototype ||
        Object.getPrototypeOf(value) === null),
  );
}

function validateConfiguredInputSchema(
  input: Record<string, unknown>,
  rawSchema: unknown,
  rawOutputPolicy: unknown,
): Record<string, unknown> {
  if (
    !plainRecord(rawSchema) ||
    Object.keys(rawSchema).some(
      (key) =>
        !["type", "properties", "required", "additionalProperties"].includes(
          key,
        ),
    ) ||
    rawSchema.type !== "object" ||
    rawSchema.additionalProperties !== false ||
    !plainRecord(rawSchema.properties) ||
    !Array.isArray(rawSchema.required) ||
    !plainRecord(rawOutputPolicy) ||
    rawOutputPolicy.mode !== "fixed" ||
    rawOutputPolicy.outputCount !== 1 ||
    Object.keys(rawOutputPolicy).some(
      (key) => key !== "mode" && key !== "outputCount",
    )
  )
    unavailable(
      "The approved action input or fixed-output policy is unavailable",
    );

  const propertyNames = Object.keys(rawSchema.properties);
  if (
    propertyNames.length > 128 ||
    rawSchema.required.some(
      (key) => typeof key !== "string" || !propertyNames.includes(key),
    ) ||
    new Set(rawSchema.required).size !== rawSchema.required.length
  )
    unavailable("The approved action input schema is invalid");

  const schema = Object.create(null) as Record<string, SafeInputField>;
  for (const [key, rawField] of Object.entries(rawSchema.properties)) {
    if (
      !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key) ||
      RESERVED_PROPERTY_NAMES.has(key) ||
      !plainRecord(rawField)
    )
      unavailable("The approved action input schema is invalid");
    if (
      rawField.type === "string" &&
      Object.keys(rawField).every((fieldKey) =>
        ["type", "minLength", "maxLength", "enum"].includes(fieldKey),
      ) &&
      Number.isSafeInteger(rawField.minLength) &&
      Number.isSafeInteger(rawField.maxLength) &&
      (rawField.minLength as number) >= 0 &&
      (rawField.maxLength as number) <= 32 * 1024 &&
      (rawField.minLength as number) <= (rawField.maxLength as number) &&
      (rawField.enum === undefined ||
        (Array.isArray(rawField.enum) &&
          rawField.enum.every(
            (item) =>
              typeof item === "string" &&
              item.length >= (rawField.minLength as number) &&
              item.length <= (rawField.maxLength as number),
          )))
    ) {
      schema[key] = rawField as SafeInputField;
    } else if (
      rawField.type === "integer" &&
      Object.keys(rawField).every((fieldKey) =>
        ["type", "minimum", "maximum"].includes(fieldKey),
      ) &&
      Number.isSafeInteger(rawField.minimum) &&
      Number.isSafeInteger(rawField.maximum) &&
      (rawField.minimum as number) <= (rawField.maximum as number)
    ) {
      schema[key] = rawField as SafeInputField;
    } else if (
      rawField.type === "boolean" &&
      Object.keys(rawField).length === 1
    ) {
      schema[key] = rawField as SafeInputField;
    } else {
      unavailable(
        "The approved action input schema uses unsupported validation rules",
      );
    }
  }

  for (const key of rawSchema.required as string[]) {
    if (!Object.hasOwn(input, key))
      throw new BillingError(
        "INVALID_INPUT",
        `Required action input is missing: ${key}`,
      );
  }
  for (const [key, value] of Object.entries(input)) {
    const field = Object.hasOwn(schema, key) ? schema[key] : undefined;
    if (!field)
      throw new BillingError(
        "INVALID_INPUT",
        `Action input is not approved: ${key}`,
      );
    if (field.type === "string") {
      if (
        typeof value !== "string" ||
        value.length < field.minLength ||
        value.length > field.maxLength ||
        (field.enum && !field.enum.includes(value))
      )
        throw new BillingError(
          "INVALID_INPUT",
          `Action input is invalid: ${key}`,
        );
    } else if (field.type === "integer") {
      if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < field.minimum ||
        value > field.maximum
      )
        throw new BillingError(
          "INVALID_INPUT",
          `Action input is invalid: ${key}`,
        );
    } else if (typeof value !== "boolean") {
      throw new BillingError(
        "INVALID_INPUT",
        `Action input is invalid: ${key}`,
      );
    }
  }
  return input;
}

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

function canonicalize(value: unknown, depth = 0): string {
  if (depth > 32)
    throw new BillingError(
      "INVALID_INPUT",
      "Generation inputs are too deeply nested",
    );
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isSafeInteger(value))
      throw new BillingError(
        "INVALID_INPUT",
        "Generation inputs must use exact integers",
      );
    return JSON.stringify(value);
  }
  if (Array.isArray(value))
    return `[${value.map((item) => canonicalize(item, depth + 1)).join(",")}]`;
  if (value && typeof value === "object") {
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    )
      throw new BillingError(
        "INVALID_INPUT",
        "Generation inputs must be plain JSON objects",
      );
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalize(record[key], depth + 1)}`,
      )
      .join(",")}}`;
  }
  throw new BillingError(
    "INVALID_INPUT",
    "Generation inputs must be JSON values",
  );
}

/** Canonical JSON for idempotent retries before current catalog repricing. */
export function canonicalizeConfiguredBillingInput(value: unknown): string {
  return canonicalize(value);
}

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function unavailable(message: string): never {
  throw new BillingError("CONFIGURATION_UNAVAILABLE", message, true);
}

async function currentSubscription(
  tx: BillingTransaction,
  accountId: string,
  lock = true,
) {
  return rows<{
    account_state: string;
    financial_hold: boolean;
    status: string;
    paid_period_start: Date | string | null;
    paid_period_end: Date | string | null;
    catalog_version: string;
    snapshot: Snapshot;
    source_hash: string;
    approved_by: string | null;
    approved_at: Date | string | null;
    enabled_at: Date | string | null;
  }>(
    await tx.execute(sql`
      select a.state as account_state,a.financial_hold,s.status,s.paid_period_start,
        s.paid_period_end,c.version as catalog_version,c.snapshot,c.source_hash,c.approved_by,
        c.approved_at,c.enabled_at
      from billing_accounts a
      -- Choose the latest subscription before joining its catalog. An absent
      -- catalog must never resurrect an earlier paid subscription.
      join billing_subscriptions s on s.id=(
        select latest.id from billing_subscriptions latest where latest.account_id=a.id
        order by latest.updated_at desc,latest.id desc limit 1
      )
      join billing_catalog_versions c on c.version=s.catalog_version
      where a.id=${accountId} ${lock ? sql`for update of a,s,c` : sql``}
    `),
  )[0];
}

function isCurrentPaidSubscription(
  subscription: Awaited<ReturnType<typeof currentSubscription>>,
  now = Date.now(),
): boolean {
  return Boolean(
    subscription &&
      subscription.account_state === "active" &&
      !subscription.financial_hold &&
      subscription.paid_period_start &&
      subscription.paid_period_end &&
      subscription.approved_by &&
      subscription.approved_at &&
      subscription.enabled_at &&
      new Date(subscription.paid_period_start).getTime() <= now &&
      new Date(subscription.paid_period_end).getTime() > now &&
      new Date(subscription.enabled_at).getTime() <= now &&
      ["active", "cancel_at_end"].includes(subscription.status),
  );
}

export type GenerationQuoteInput = {
  action: "creative.static" | "creative.video";
  inputs: Record<string, unknown>;
};

export type ConfiguredActionQuoteInput = {
  action: ConfiguredBillingAction;
  inputs: Record<string, unknown>;
};

export type GenerationQuote = {
  quoteId: string;
  action: GenerationQuoteInput["action"];
  canonicalInputs: string;
  /** Pass this value to the existing credit reservation API as canonicalPayload. */
  canonicalPayload: string;
  inputHash: string;
  units: string;
  catalogVersion: string;
  expiresAt: string;
};

export type ConfiguredActionQuote<
  A extends ConfiguredBillingAction = ConfiguredBillingAction,
> = Omit<GenerationQuote, "action"> & {
  action: A;
};

/**
 * Issue a server-priced generation quote inside the caller's Identity workspace transaction.
 * The approved snapshot schema is `generationActions[action] = { feature, units }`; the named
 * feature must be explicitly enabled. This helper only creates quote evidence, never credits.
 */
export async function issueGenerationQuoteInTransaction(
  tx: BillingTransaction,
  authorization: ConsumerAuthorization,
  context: WorkspaceContext,
  input: GenerationQuoteInput,
): Promise<GenerationQuote> {
  return issueConfiguredActionQuoteInTransaction(
    tx,
    authorization,
    context,
    input,
  );
}

export async function issueConfiguredActionQuoteInTransaction<
  A extends ConfiguredBillingAction,
>(
  tx: BillingTransaction,
  authorization: ConsumerAuthorization,
  context: WorkspaceContext,
  input: ConfiguredActionQuoteInput & { action: A },
): Promise<ConfiguredActionQuote<A>> {
  if (!ALLOWED_ACTIONS.has(input.action))
    throw new BillingError("INVALID_INPUT", "Priced action is not registered");
  if (!plainRecord(input.inputs))
    throw new BillingError(
      "INVALID_INPUT",
      "Generation inputs must be an object",
    );

  const earlyCanonicalInputs = canonicalize(input.inputs);
  if (Buffer.byteLength(earlyCanonicalInputs, "utf8") > 32 * 1024)
    throw new BillingError(
      "INVALID_INPUT",
      "Generation inputs exceed the supported size",
    );

  const scope = await authorization.lockAuthorizedBillingScope(tx, context);
  await authorization.authorizeOperation(tx, context, scope.accountId);
  const subscription = await currentSubscription(tx, scope.accountId);
  if (!isCurrentPaidSubscription(subscription))
    unavailable(
      "A current approved paid subscription is required to quote generation",
    );

  const { price, units } = approvedAction(subscription.snapshot, input.action);
  validateConfiguredInputSchema(
    input.inputs,
    price.inputSchema,
    price.outputPolicy,
  );
  const canonicalInputs = canonicalize(input.inputs);
  if (Buffer.byteLength(canonicalInputs, "utf8") > 32 * 1024)
    throw new BillingError(
      "INVALID_INPUT",
      "Generation inputs exceed the supported size",
    );
  const inputHash = hash(canonicalInputs);
  return {
    ...(await persistQuote(
      tx,
      context,
      scope,
      input.action,
      subscription.catalog_version,
      units,
      inputHash,
    )),
    action: input.action,
    canonicalInputs,
    canonicalPayload: canonicalInputs,
    inputHash,
    units: units.toString(),
    catalogVersion: subscription.catalog_version,
  };
}

function approvedAction(snapshot: Snapshot, actionName: string) {
  const action =
    snapshot.pricedActions?.[actionName] ??
    (actionName === "creative.static" || actionName === "creative.video"
      ? snapshot.generationActions?.[actionName]
      : undefined);
  if (!action || typeof action !== "object" || Array.isArray(action))
    unavailable("No approved generation price is configured for this action");
  const price = action as Record<string, unknown>;
  const feature = price.feature;
  const rawUnits = price.units;
  if (
    Object.keys(price).some(
      (key) =>
        !["feature", "units", "inputSchema", "outputPolicy"].includes(key),
    ) ||
    typeof feature !== "string" ||
    !/^[a-zA-Z0-9:_-]{1,80}$/.test(feature) ||
    typeof rawUnits !== "string" ||
    !/^[1-9]\d{0,15}$/.test(rawUnits)
  )
    unavailable("The approved generation price mapping is invalid");
  const units = BigInt(rawUnits as string);
  if (units <= BigInt(0) || units > MAX_UNITS)
    unavailable("The approved generation price is outside the supported range");
  const featureEnabled = snapshot.features?.[feature];
  if (typeof featureEnabled !== "boolean")
    unavailable("The approved generation feature mapping is unavailable");
  if (!featureEnabled)
    throw new BillingError(
      "ENTITLEMENT_DENIED",
      "The configured action is not included in the approved plan",
    );

  return { price, units };
}

async function persistQuote(
  tx: BillingTransaction,
  context: WorkspaceContext,
  scope: { accountId: string; linkId: string },
  action: string,
  catalogVersion: string,
  units: bigint,
  inputHash: string,
) {
  const expiresAt = new Date(Date.now() + QUOTE_TTL_MS);
  const inserted = rows<{ id: string }>(
    await tx.execute(sql`
      insert into billing_quotes(account_id,workspace_id,link_id,actor_id,action,input_hash,catalog_version,units,expires_at)
      values(${scope.accountId},${context.workspaceId},${scope.linkId},${context.actorId},${action},${inputHash},
        ${catalogVersion},${units.toString()},${expiresAt.toISOString()}::timestamptz)
      returning id
    `),
  )[0];
  if (!inserted) unavailable("Generation quote could not be persisted");
  return { quoteId: inserted.id, expiresAt: expiresAt.toISOString() };
}

export type ResearchUsageRequest = {
  jobId: string;
  workspaceId: string;
  actorId: string;
  provider: string;
  purpose: ResearchPurpose;
};

export type ResearchPurpose =
  | "competitor_ads"
  | "customer_sources"
  | "trend_sources"
  | "customer_analysis"
  | "trends";
const RESEARCH_PURPOSES = new Set<ResearchPurpose>([
  "competitor_ads",
  "customer_sources",
  "trend_sources",
  "customer_analysis",
  "trends",
]);

export type ResearchReservationCommand = ResearchUsageRequest & {
  context: WorkspaceContext;
  action: "intelligence.research";
  quoteId: string;
  canonicalPayload: string;
  inputHash: string;
  catalogVersion: string;
  units: string;
};

export type ResearchReservationResult = {
  reservationId: string;
  billable: boolean;
};

export type VerifiedResearchUsageEvidence = {
  reservationId: string;
  operationId: string;
  jobId: string;
  workspaceId: string;
  actorId: string;
  provider: string;
  purpose: ResearchPurpose;
  usageReference: string;
  evidenceId: string;
  authority: string;
  outcome: "usage" | "zero_capture" | "ambiguous";
  zeroCaptureReason?: "stale" | "cancelled" | "no_billable_usage";
  actualUsage: string | null;
  /** Opaque verifier-issued proof; public callers cannot supply this value. */
  proof: object;
};

export type VerifiedResearchNonDispatchEvidence = {
  reservationId: string;
  operationId: string;
  jobId: string;
  workspaceId: string;
  actorId: string;
  provider: string;
  purpose: ResearchPurpose;
  evidenceId: string;
  authority: string;
  outcome: "verified_not_dispatched";
  proof: object;
};

function assertVerifiedResearchEvidence(
  evidence:
    | VerifiedResearchUsageEvidence
    | VerifiedResearchNonDispatchEvidence
    | null,
  reservationId: string,
): asserts evidence is
  | VerifiedResearchUsageEvidence
  | VerifiedResearchNonDispatchEvidence {
  if (
    !evidence ||
    evidence.reservationId !== reservationId ||
    !evidence.operationId ||
    !evidence.jobId ||
    !evidence.workspaceId ||
    !evidence.actorId ||
    !evidence.provider ||
    !evidence.purpose ||
    !evidence.evidenceId ||
    !evidence.authority ||
    !evidence.proof ||
    typeof evidence.proof !== "object" ||
    Array.isArray(evidence.proof)
  )
    throw new BillingError(
      "RECONCILIATION_PENDING",
      "Trusted research evidence is unavailable or does not match this reservation",
      true,
    );
  if (
    "usageReference" in evidence &&
    !["usage", "zero_capture", "ambiguous"].includes(evidence.outcome)
  )
    throw new BillingError(
      "RECONCILIATION_PENDING",
      "Trusted research usage outcome is invalid",
      true,
    );
  if (
    !("usageReference" in evidence) &&
    evidence.outcome !== "verified_not_dispatched"
  )
    throw new BillingError(
      "RECONCILIATION_PENDING",
      "Trusted research release outcome is invalid",
      true,
    );
}

/**
 * Inject the service's real Identity and ledger/evidence bindings. The context resolver must
 * return the current authorized transaction context, and the reserve writer must debit/hold
 * credits atomically in this same tx. Settlement must resolve persisted, purpose-scoped provider
 * evidence; it must not treat a caller string as proof by itself.
 */
export type ResearchUsageBillingDependencies<Tx extends BillingTransaction> = {
  resolveAuthorizedContext(
    tx: Tx,
    identity: Pick<ResearchUsageRequest, "workspaceId" | "actorId">,
  ): Promise<WorkspaceContext>;
  authorization: ConsumerAuthorization;
  reserveCredits(
    tx: Tx,
    command: ResearchReservationCommand,
  ): Promise<ResearchReservationResult>;
  settlement: {
    resolveUsageEvidence(
      tx: Tx,
      reservationId: string,
      usageReference: string,
    ): Promise<VerifiedResearchUsageEvidence | null>;
    capture(tx: Tx, evidence: VerifiedResearchUsageEvidence): Promise<void>;
    resolveNonDispatchEvidence(
      tx: Tx,
      reservationId: string,
    ): Promise<VerifiedResearchNonDispatchEvidence | null>;
    release(
      tx: Tx,
      evidence: VerifiedResearchNonDispatchEvidence,
      outcome: "verified_not_dispatched",
    ): Promise<void>;
    reconcile(
      tx: Tx,
      reservationId: string,
    ): Promise<"settled" | "release_safe" | "unknown">;
  };
};

/** Exact transaction-aware port expected by Intelligence Research. */
export type ResearchUsageBillingPort<Tx extends BillingTransaction> = {
  reserve(
    tx: Tx,
    input: ResearchUsageRequest,
  ): Promise<ResearchReservationResult>;
  capture(tx: Tx, reservationId: string, usageReference: string): Promise<void>;
  release(
    tx: Tx,
    reservationId: string,
    outcome: "verified_not_dispatched",
  ): Promise<void>;
  reconcile(
    tx: Tx,
    reservationId: string,
  ): Promise<"settled" | "release_safe" | "unknown">;
};

/**
 * Bind Research jobs to the approved `intelligence.research` action price. The provider,
 * purpose, job, actor, and workspace are hashed into the quote intent before the caller's
 * same-transaction ledger writer reserves it. No Performance consent or synthetic cost applies.
 */
export function createResearchUsageBillingPort<Tx extends BillingTransaction>(
  dependencies: ResearchUsageBillingDependencies<Tx>,
): ResearchUsageBillingPort<Tx> {
  return {
    async reserve(tx, input) {
      if (
        !input ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          input.jobId,
        ) ||
        !/^[a-zA-Z0-9:_-]{1,80}$/.test(input.provider) ||
        !RESEARCH_PURPOSES.has(input.purpose) ||
        typeof input.workspaceId !== "string" ||
        typeof input.actorId !== "string"
      )
        throw new BillingError(
          "INVALID_INPUT",
          "Research reservation identity is invalid",
        );
      const context = await dependencies.resolveAuthorizedContext(tx, {
        workspaceId: input.workspaceId,
        actorId: input.actorId,
      });
      if (
        context.workspaceId !== input.workspaceId ||
        context.actorId !== input.actorId
      )
        throw new BillingError(
          "FORBIDDEN",
          "Research identity does not match the authorized workspace context",
        );
      const scope = await dependencies.authorization.lockAuthorizedBillingScope(
        tx,
        context,
      );
      await dependencies.authorization.authorizeOperation(
        tx,
        context,
        scope.accountId,
      );
      const canonicalPayload = canonicalize({
        actorId: input.actorId,
        jobId: input.jobId,
        provider: input.provider,
        purpose: input.purpose,
        workspaceId: input.workspaceId,
      });
      const prior = rows<{
        id: string;
        workspace_id: string;
        actor_id: string;
        payload_hash: string;
        state: string;
        units: string;
      }>(
        await tx.execute(sql`
          select id,workspace_id,actor_id,payload_hash,state,units::text
          from billing_operations
          where account_id=${scope.accountId} and action='intelligence.research'
            and idempotency_key=${input.jobId}
          for update
        `),
      )[0];
      if (prior) {
        if (
          prior.workspace_id !== input.workspaceId ||
          prior.actor_id !== input.actorId ||
          prior.payload_hash !== hash(canonicalPayload)
        )
          throw new BillingError(
            "IDEMPOTENCY_CONFLICT",
            "Research job ID is bound to another request or workspace",
          );
        return {
          reservationId: prior.id,
          billable: BigInt(prior.units) > BigInt(0),
        };
      }
      const quote = await issueConfiguredActionQuoteInTransaction(
        tx,
        dependencies.authorization,
        context,
        {
          action: "intelligence.research",
          inputs: JSON.parse(canonicalPayload) as Record<string, unknown>,
        },
      );
      return dependencies.reserveCredits(tx, {
        ...input,
        context,
        action: "intelligence.research",
        quoteId: quote.quoteId,
        canonicalPayload: quote.canonicalPayload,
        inputHash: quote.inputHash,
        catalogVersion: quote.catalogVersion,
        units: quote.units,
      });
    },
    async capture(tx, reservationId, usageReference) {
      const evidence = await dependencies.settlement.resolveUsageEvidence(
        tx,
        reservationId,
        usageReference,
      );
      assertVerifiedResearchEvidence(evidence, reservationId);
      if (
        !("usageReference" in evidence) ||
        evidence.usageReference !== usageReference
      )
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Verified research usage evidence does not match the requested reference",
          true,
        );
      if (
        evidence.outcome === "zero_capture" &&
        !["stale", "cancelled", "no_billable_usage"].includes(
          evidence.zeroCaptureReason ?? "",
        )
      )
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Zero-capture research evidence requires a verified reason",
          true,
        );
      if (evidence.outcome === "ambiguous") {
        await dependencies.settlement.reconcile(tx, reservationId);
        return;
      }
      await dependencies.settlement.capture(tx, evidence);
    },
    async release(tx, reservationId, outcome) {
      const evidence = await dependencies.settlement.resolveNonDispatchEvidence(
        tx,
        reservationId,
      );
      assertVerifiedResearchEvidence(evidence, reservationId);
      if (evidence.outcome !== "verified_not_dispatched")
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Research reservation was not verified as undispatched",
          true,
        );
      await dependencies.settlement.release(tx, evidence, outcome);
    },
    reconcile: (tx, reservationId) =>
      dependencies.settlement.reconcile(tx, reservationId),
  };
}

export type GenerationReservationLookup = {
  operationId: string;
  action: string;
  state: string;
  units: string;
  evidenceVersion: number;
  reconciliationReason: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Workspace-scoped, member-authorized projection of an existing generation reservation. */
export async function lookupGenerationReservationInTransaction(
  tx: BillingTransaction,
  authorization: WorkspaceOperationLookupAuthorization,
  context: WorkspaceContext,
  operationId: string,
): Promise<GenerationReservationLookup | null> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      operationId,
    )
  )
    throw new BillingError(
      "INVALID_INPUT",
      "Reservation identifier is invalid",
    );
  await authorization.authorizeWorkspaceMemberForOperationLookup(tx, context);
  const operation = rows<{
    id: string;
    action: string;
    state: string;
    units: string;
    evidence_version: number;
    reconciliation_reason: string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    await tx.execute(sql`
      select id,action,state,units::text,evidence_version,reconciliation_reason,created_at,updated_at
      from billing_operations
      where id=${operationId} and workspace_id=${context.workspaceId}
        and action in ('creative.static','creative.video')
      limit 1
    `),
  )[0];
  if (!operation) return null;
  return {
    operationId: operation.id,
    action: operation.action,
    state: operation.state,
    units: operation.units,
    evidenceVersion: operation.evidence_version,
    reconciliationReason: operation.reconciliation_reason,
    createdAt: new Date(operation.created_at).toISOString(),
    updatedAt: new Date(operation.updated_at).toISOString(),
  };
}

export type AnalyticsEntitlement = {
  decision: "allowed" | "denied" | "unavailable";
  reason: string;
  /** The immutable approved catalog version that supplied `features.analytics`. */
  policyVersion: string | null;
  effectiveAt: string | null;
};

/** Resolve analytics from current paid state and the exact approved catalog version. */
export async function resolveAnalyticsEntitlementInTransaction(
  tx: BillingTransaction,
  authorization: ConsumerAuthorization,
  context: WorkspaceContext,
): Promise<AnalyticsEntitlement> {
  const scope = await authorization.lockAuthorizedBillingScope(tx, context);
  await authorization.authorizeOperation(tx, context, scope.accountId);
  const subscription = await currentSubscription(tx, scope.accountId);
  if (!isCurrentPaidSubscription(subscription))
    return {
      decision: "unavailable",
      reason: "subscription_not_verified",
      policyVersion: null,
      effectiveAt: null,
    };
  const feature = subscription.snapshot.features?.analytics;
  if (typeof feature !== "boolean")
    return {
      decision: "unavailable",
      reason: "approved_analytics_mapping_missing",
      policyVersion: policyVersion(subscription),
      effectiveAt: new Date(
        subscription.paid_period_end as Date | string,
      ).toISOString(),
    };
  return {
    decision: feature ? "allowed" : "denied",
    reason: feature ? "approved" : "not_in_approved_plan",
    policyVersion: policyVersion(subscription),
    effectiveAt: new Date(
      subscription.paid_period_end as Date | string,
    ).toISOString(),
  };
}

function policyVersion(
  subscription: NonNullable<Awaited<ReturnType<typeof currentSubscription>>>,
): string {
  return `${subscription.catalog_version}@${new Date(subscription.paid_period_start as Date | string).toISOString()}/${new Date(subscription.paid_period_end as Date | string).toISOString()}`;
}

// Social actions are server-only. Registering these in the generic HTTP quote
// registry would let a caller choose the envelope and the idempotency key.
const socialActions = {
  prepare: "creative.social.prepare",
  recovery_prepare: "creative.social.prepare",
  full: "creative.social.generate",
  refine: "creative.social.refine",
  validate: "creative.social.validate",
} as const satisfies Record<SocialRequestKey["purpose"], string>;

// The probe, quote and reserve must accept the same server-generated payload.
// Testing a sample hash would let an enum restrict quotes to just that sample.
const socialInputSchema = z.strictObject({
  type: z.literal("object"),
  additionalProperties: z.literal(false),
  required: z.tuple([z.literal("requestHash")]),
  properties: z.strictObject({
    requestHash: z.strictObject({
      type: z.literal("string"),
      minLength: z.literal(64),
      maxLength: z.literal(64),
    }),
  }),
});
const socialOutputPolicy = z.strictObject({
  mode: z.literal("fixed"),
  outputCount: z.union([z.literal(1), z.literal(3)]),
});

function currentSocialCatalog(
  subscription: Awaited<ReturnType<typeof currentSubscription>>,
) {
  const now = Date.now();
  return (
    isCurrentPaidSubscription(subscription, now) &&
    !!subscription.approved_by?.trim() &&
    !!subscription.source_hash?.trim() &&
    !!subscription.approved_at &&
    new Date(subscription.approved_at).getTime() <= now &&
    plainRecord(subscription.snapshot)
  );
}

function socialPrice(
  snapshot: Snapshot,
  action: (typeof socialActions)[keyof typeof socialActions],
) {
  const { price, units } = approvedAction(snapshot, action);
  const output = socialOutputPolicy.safeParse(price.outputPolicy);
  if (
    !socialInputSchema.safeParse(price.inputSchema).success ||
    !output.success ||
    output.data.outputCount !== (action === socialActions.full ? 3 : 1)
  )
    unavailable("The social request or output policy is invalid");
  return units;
}

export interface SocialBilling {
  billing_social_actions(
    tx: AppTx,
    scope: SocialScope,
  ): Promise<readonly ContextInput["mode"][]>;
  reserve(
    tx: AppTx,
    key: SocialRequestKey,
    quoteId: string,
  ): Promise<SocialHold>;
  finish(
    tx: AppTx,
    key: SocialRequestKey,
    hold: SocialHold,
    evidenceId: string,
  ): Promise<SocialSettlement>;
  lookup(
    tx: AppTx,
    key: SocialRequestKey,
  ): Promise<(SocialHold & { state: SocialSettlement }) | null>;
}

export type SocialBillingEvidence = {
  evidenceId: string;
  reservationId: string;
  requestHash: string;
  outcome: "delivered" | "confirmed_failure" | "unknown";
};

export type SocialBillingDependencies = {
  authorization: BillingAuthorizationPort;
  /** Recheck current membership without changing state or requiring a funding link. */
  resolveLookupContext(
    tx: AppTx,
    identity: { workspaceId: string; actorId: string },
  ): Promise<WorkspaceContext>;
  /** Reload and verify durable Creative receipts under owner guards in this tx.
   * The binding must come from the stored job, never the caller's evidence ID. */
  resolveEvidence(
    tx: AppTx,
    evidenceId: string,
  ): Promise<SocialBillingEvidence | null>;
};

function socialIntent(key: SocialRequestKey) {
  const recovery = key.use === "revision_recovery";
  if (
    !Object.hasOwn(socialActions, key.purpose) ||
    !contextInputSchema.shape.id.safeParse(key.operationId).success ||
    !contextInputSchema.shape.id.safeParse(key.contextId).success ||
    !/^[a-f0-9]{64}$/.test(key.inputHash) ||
    !contextInputSchema.shape.use.safeParse(key.use).success ||
    !contextInputSchema.shape.target.safeParse(key.target).success ||
    recovery !== (key.target !== null) ||
    (recovery
      ? key.purpose !== "recovery_prepare" && key.purpose !== "validate"
      : key.purpose === "recovery_prepare")
  )
    throw new BillingError("INVALID_INPUT", "Invalid social request binding");
  const scope = {
    actorId: key.actor.userId,
    workspaceId: key.workspaceId,
    operationId: key.operationId,
  };
  const requestHash = hash(
    canonicalize({
      ...scope,
      purpose: key.purpose,
      contextId: key.contextId,
      inputHash: key.inputHash,
      use: key.use,
      target: key.target,
    }),
  );
  return {
    action: socialActions[key.purpose],
    idempotencyKey: `social:${hash(canonicalize(scope))}`,
    inputs: { requestHash },
    canonicalPayload: canonicalize({ requestHash }),
  };
}

async function socialOperation(
  tx: AppTx,
  key: SocialRequestKey,
  intent: ReturnType<typeof socialIntent>,
) {
  const [op] = rows<{
    id: string;
    action: string;
    payload_hash: string;
    state: string;
    quote_id: string;
    reconciliation_reason: string | null;
  }>(
    await tx.execute(sql`
    select id,action,payload_hash,state,quote_id,reconciliation_reason
    from billing_operations
    where workspace_id=${key.workspaceId} and actor_id=${key.actor.userId}
      and idempotency_key=${intent.idempotencyKey} and action like 'creative.social.%'
  `),
  );
  if (!op) return null;
  if (
    op.action !== intent.action ||
    op.payload_hash !== hash(intent.canonicalPayload)
  )
    throw new BillingError(
      "IDEMPOTENCY_CONFLICT",
      "Social operation is bound to another request",
    );
  let state: SocialSettlement = "reconciliation_pending";
  if (op.state === "captured") state = "settled";
  if (op.state === "released") state = "released";
  if (op.state === "reserved" && !op.reconciliation_reason) state = "held";
  return { reservationId: op.id, quoteId: op.quote_id, state };
}

// The frozen pilot policy has no social generation meter. Only an approved
// paid action can fund a hold; never borrow static/video or publishing quota.
export function createSocialBillingPort(
  deps: SocialBillingDependencies,
): SocialBilling & {
  quote(
    tx: AppTx,
    key: SocialRequestKey,
    expectedQuoteId?: string,
  ): Promise<{
    quoteId: string;
    expiresAt: string;
    units: string;
    requestHash: string;
  }>;
} {
  const ledger = createTransactionCreditLedger(deps.authorization);
  const uuid = z.uuid();

  async function contextFor(tx: AppTx, scope: SocialScope) {
    const context = await deps.resolveLookupContext(tx, {
      actorId: scope.actor.userId,
      workspaceId: scope.workspaceId,
    });
    if (
      context.actorId !== scope.actor.userId ||
      context.workspaceId !== scope.workspaceId
    )
      throw new BillingError("FORBIDDEN", "Social billing scope changed");
    return context;
  }

  async function funding(tx: AppTx, key: SocialRequestKey) {
    const context = await contextFor(tx, key);
    const scope = await deps.authorization.lockAuthorizedBillingScope(
      tx,
      context,
    );
    await deps.authorization.authorizeOperation(tx, context, scope.accountId);
    const [link] = rows(
      await tx.execute(sql`
      select id from billing_workspace_links
      where id=${scope.linkId} and workspace_id=${context.workspaceId}
        and account_id=${scope.accountId} and state='active'
        and ownership_version=${context.ownershipVersion}
      for share`),
    );
    if (!link) unavailable("Social funding link is unavailable");
    return { scope, context };
  }

  return {
    async billing_social_actions(tx, scope) {
      if (typeof deps.resolveEvidence !== "function") return [];
      const context = await contextFor(tx, scope);
      const [account] = rows<{ account_id: string; available: string }>(
        await tx.execute(sql`
        select link.account_id, coalesce(sum(l.available),0)::text as available
        from billing_workspace_links link
        left join billing_credit_lots l on l.account_id=link.account_id
          and (l.expires_at is null or l.expires_at > clock_timestamp())
        where link.workspace_id=${context.workspaceId} and link.state='active'
          and link.ownership_version=${context.ownershipVersion}
        group by link.account_id
      `),
      );
      if (!account) return [];
      const sub = await currentSubscription(tx, account.account_id, false);
      if (!currentSocialCatalog(sub)) return [];
      try {
        for (const action of new Set(Object.values(socialActions))) {
          const units = socialPrice(sub.snapshot, action);
          if (units > BigInt(account.available)) return [];
        }
      } catch (error) {
        if (error instanceof BillingError) return [];
        throw error;
      }
      return ["brand_only", "rag"];
    },

    async quote(tx, key, expectedQuoteId) {
      const intent = socialIntent(key);
      const { scope, context } = await funding(tx, key);
      const sub = await currentSubscription(tx, scope.accountId);
      if (!currentSocialCatalog(sub))
        unavailable("Social pricing is unavailable");
      const units = socialPrice(sub.snapshot, intent.action);
      // Quotes do not reserve funds. Check this action at issue time, then
      // recheck under the ledger locks before creating a new reservation.
      const [lot] = rows<{ available: string }>(
        await tx.execute(sql`
        select coalesce(sum(available),0)::text as available
        from billing_credit_lots where account_id=${scope.accountId}
          and (expires_at is null or expires_at > clock_timestamp())`),
      );
      if (!lot || BigInt(lot.available) < units)
        throw new BillingError(
          "INSUFFICIENT_CREDITS",
          "Not enough available credits",
        );
      const inputHash = hash(intent.canonicalPayload);
      // currentSubscription locks the funding account, serializing competing
      // issuers. Reuse only an exact, unused quote without renewing its TTL.
      const [existing] = rows<{ id: string; expires_at: string | Date }>(
        await tx.execute(sql`
        select id,expires_at from billing_quotes
        where account_id=${scope.accountId} and workspace_id=${context.workspaceId}
          and link_id=${scope.linkId} and actor_id=${context.actorId}
          and action=${intent.action} and input_hash=${inputHash}
          and catalog_version=${sub.catalog_version} and units=${units.toString()}
          and accepted_operation_id is null and expires_at > clock_timestamp()
        ${
          expectedQuoteId === undefined
            ? sql`order by created_at,id limit 1`
            : sql`and id=${expectedQuoteId} for share`
        }`),
      );
      if (expectedQuoteId !== undefined && !existing)
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "The original quote expired or no longer matches the approved offer",
        );
      const quote = existing
        ? {
            quoteId: existing.id,
            expiresAt: new Date(existing.expires_at).toISOString(),
          }
        : await persistQuote(
            tx,
            context,
            scope,
            intent.action,
            sub.catalog_version,
            units,
            inputHash,
          );
      return {
        ...quote,
        units: units.toString(),
        requestHash: intent.inputs.requestHash,
      };
    },

    async reserve(tx, key, quoteId) {
      if (!uuid.safeParse(quoteId).success)
        throw new BillingError(
          "INVALID_INPUT",
          "Social quote identifier is invalid",
        );
      const intent = socialIntent(key);
      const { scope, context } = await funding(tx, key);
      // Serialize across purposes before the ledger's action-scoped replay check.
      await tx.execute(
        sql`select id from billing_accounts where id=${scope.accountId} for update`,
      );
      const prior = await socialOperation(tx, key, intent);
      if (prior) {
        if (prior.quoteId !== quoteId)
          throw new BillingError(
            "IDEMPOTENCY_CONFLICT",
            "Social operation already has a quote",
          );
        return { reservationId: prior.reservationId };
      }
      const sub = await currentSubscription(tx, scope.accountId);
      if (!currentSocialCatalog(sub))
        unavailable("Social pricing is unavailable");
      const cost = socialPrice(sub.snapshot, intent.action);
      const reservation = await ledger.reserveInTransaction(tx, context, {
        action: intent.action,
        idempotencyKey: intent.idempotencyKey,
        canonicalPayload: intent.canonicalPayload,
        catalogVersion: sub.catalog_version,
        quoteId,
        cost,
      });
      return { reservationId: reservation.operationId };
    },

    async lookup(tx, key) {
      await contextFor(tx, key);
      const op = await socialOperation(tx, key, socialIntent(key));
      return op && { reservationId: op.reservationId, state: op.state };
    },

    async finish(tx, key, hold, evidenceId) {
      if (!uuid.safeParse(hold.reservationId).success)
        throw new BillingError(
          "INVALID_INPUT",
          "Social reservation identifier is invalid",
        );
      const context = await contextFor(tx, key);
      const intent = socialIntent(key);
      const locked = await lockSettlementScopeInTransaction(
        tx,
        hold.reservationId,
        context,
      );
      const op = await socialOperation(tx, key, intent);
      if (!op || op.reservationId !== hold.reservationId)
        throw new BillingError(
          "FORBIDDEN",
          "Social hold does not match the request",
        );
      if (op.state === "settled" || op.state === "released") return op.state;

      const proof = evidenceId
        ? await deps.resolveEvidence(tx, evidenceId)
        : null;
      if (
        !proof ||
        proof.evidenceId !== evidenceId ||
        proof.reservationId !== hold.reservationId ||
        proof.requestHash !== intent.inputs.requestHash ||
        (proof.outcome !== "delivered" && proof.outcome !== "confirmed_failure")
      ) {
        await tx.execute(sql`
          update billing_operations set reconciliation_reason='social_evidence_pending',updated_at=now()
          where id=${op.reservationId} and state='reserved' and reconciliation_reason is null
        `);
        return "reconciliation_pending";
      }
      const delivered = proof.outcome === "delivered";
      await ledger.settleInTransaction(
        tx,
        op.reservationId,
        delivered ? "captured" : "released",
        {
          authority: "creative.social",
          evidenceId: `social:${op.reservationId}:${hash(evidenceId)}`,
        },
        locked,
      );
      return delivered ? "settled" : "released";
    },
  };
}
