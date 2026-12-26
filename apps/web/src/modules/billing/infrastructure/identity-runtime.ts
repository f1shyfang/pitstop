import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation } from "@/lib/api/route";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import { type Actor, requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import {
  assertServiceCapability,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import {
  assertSocialReconciliation,
  type SocialReconciliation,
} from "@/lib/jobs/social-reconciliation";
import type {
  SocialOperationId,
  SocialSettlementLocator,
} from "@/modules/creative/social-posts/application/ports";
import { socialIdentity } from "@/modules/identity/application/social-access";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import { createSubscriptionCheckoutService } from "../application/checkout";
import type { WorkspaceOperationLookupAuthorization } from "../application/consumer-contracts";
import {
  type ConfiguredBillingAction,
  canonicalizeConfiguredBillingInput,
  issueConfiguredActionQuoteInTransaction,
} from "../application/consumer-contracts";
import {
  type BillingAuthorizationPort,
  type BillingDatabase,
  createCreditLedger,
} from "../application/credit-ledger";
import {
  type BillingQueryTx,
  readBillingCatalog,
  readBillingLedger,
  readBillingSummary,
  readBillingUsage,
  readReferralSummary,
} from "../application/queries";
import {
  type BillingCapability,
  BillingError,
  type BillingRole,
  type UnconfiguredBillingSummaryReadResult,
  type WorkspaceContext,
} from "../domain/contracts";
import type { BillingHttpBindings } from "../presentation/http";
import { createDefaultBillingEffects } from "./effect-runtime";
import { StripeAdapter } from "./stripe-adapter";
import { stripeConfigFromEnvironment } from "./stripe-environment";

registerAuditActions("billing", {
  "account.created": {
    targetType: "billing_account",
    metadata: { source: { kind: "enum", values: ["owner_bootstrap"] } },
  },
  "workspace.linked": {
    targetType: "billing_link",
    metadata: { source: { kind: "enum", values: ["owner_bootstrap"] } },
  },
  "feedback.created": {
    targetType: "billing_feedback",
    metadata: {
      category: {
        kind: "enum",
        values: ["too_expensive", "not_ready", "missing_feature", "other"],
      },
    },
  },
});

type IdentityWorkspaceContext = {
  workspaceId: string;
  actor: Actor;
  role: BillingRole;
};

class UnconfiguredBillingScopeError extends BillingError {
  constructor(message: string) {
    super("CONFIGURATION_UNAVAILABLE", message, true);
    this.name = "UnconfiguredBillingScopeError";
  }
}

const BILLING_CAPABILITIES: BillingCapability[] = [
  "creative.dispatch",
  "creative.static",
  "creative.video",
  "storage.write",
  "api.access",
];

function unconfiguredBillingSummary(): UnconfiguredBillingSummaryReadResult {
  return {
    availability: {
      state: "unconfigured",
      reason: "workspace_billing_unconfigured",
    },
    scope: "workspace",
    plan: null,
    credits: null,
    capabilities: BILLING_CAPABILITIES.map((capability) => ({
      capability,
      decision: "unavailable" as const,
      reason: "workspace_billing_unconfigured" as const,
    })),
    asOf: new Date().toISOString(),
  };
}
type RuntimeServices = {
  database?: () => AppDb;
  actor?: () => Promise<Actor>;
  withWorkspaceMutation?: <T>(
    actor: Actor,
    workspaceId: string,
    required: BillingRole,
    run: (tx: AppTx, context: IdentityWorkspaceContext) => Promise<T>,
  ) => Promise<T>;
  guardMutation?: (request: Request) => void | Promise<void>;
  commercial?: Pick<
    BillingHttpBindings,
    "quotes" | "reservations" | "checkout"
  >;
  effects?: {
    runOnce(batchSize: number): Promise<{
      claimed: number;
      completed: number;
      retried: number;
    }>;
  };
  referrals?: {
    enabled: boolean;
    assertReferralPrincipal(tx: AppTx, actorId: string): Promise<void>;
  };
};

export type BillingRuntimeBindings = BillingHttpBindings & {
  runEffects(batchSize: number): Promise<{
    claimed: number;
    completed: number;
    retried: number;
  }>;
  consumer: BillingIdentityConsumerBoundary;
};

export type BillingIdentityConsumerBoundary = {
  authorization: BillingAuthorizationPort;
  resolveAuthorizedContext(
    tx: BillingQueryTx,
    identity: { workspaceId: string; actorId: string },
  ): Promise<WorkspaceContext>;
  resolveLookupContext(
    tx: BillingQueryTx,
    identity: { workspaceId: string; actorId: string },
  ): Promise<WorkspaceContext>;
  resolveServiceContext(
    tx: BillingQueryTx,
    identity: ServiceWorkspaceContext,
  ): Promise<WorkspaceContext>;
  operationLookupAuthorization: WorkspaceOperationLookupAuthorization;
};

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

function fromIdentityError(error: unknown): never {
  if (!(error instanceof IdentityError)) throw error;
  if (error.code === "UNAUTHENTICATED")
    throw new BillingError("UNAUTHENTICATED", "Sign in to continue.");
  if (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")
    throw new BillingError("FORBIDDEN", "Workspace access is unavailable.");
  if (error.code === "VALIDATION_ERROR")
    throw new BillingError("INVALID_INPUT", "Request validation failed.");
  throw new BillingError(
    "CONFIGURATION_UNAVAILABLE",
    "Identity service is unavailable.",
    true,
  );
}

/**
 * Production composition for Billing's HTTP port. It resolves shared Identity and database
 * exports lazily at request time; callers do not install mutable process-wide bindings.
 */
export function createBillingIdentityRuntime(
  services: RuntimeServices = {},
): BillingRuntimeBindings {
  const database = services.database ?? getDb;
  const currentActor = services.actor ?? requireActor;
  const mutateWithWorkspace =
    services.withWorkspaceMutation ?? withWorkspaceMutation;
  const mutationGuard = services.guardMutation ?? guardMutation;
  const configuredEffects =
    services.effects ??
    createDefaultBillingEffects(database() as unknown as BillingDatabase) ??
    undefined;

  async function identityFence<T>(
    actor: Actor,
    workspaceId: string,
    required: BillingRole,
    run: (tx: AppTx, identity: IdentityWorkspaceContext) => Promise<T>,
  ): Promise<T> {
    try {
      return await mutateWithWorkspace(actor, workspaceId, required, run);
    } catch (error) {
      return fromIdentityError(error);
    }
  }

  async function resolveScope(
    tx: AppTx,
    context: WorkspaceContext,
    mayBootstrap: boolean,
  ): Promise<{
    accountId: string;
    linkId: string;
    accountOwnerId: string;
  }> {
    const [workspace] = rows<{ id: string; owner_user_id: string }>(
      await tx.execute(sql`
        select id, owner_user_id from identity_workspaces where id=${context.workspaceId}
      `),
    );
    if (!workspace || workspace.owner_user_id !== context.ownershipVersion)
      throw new BillingError("FORBIDDEN", "Workspace ownership changed.");

    const [membership] = rows<{ id: string }>(
      await tx.execute(sql`
        select id from identity_memberships
        where workspace_id=${context.workspaceId}::uuid and user_id=${context.actorId}::uuid
      `),
    );
    if (!membership || membership.id !== context.membershipVersion)
      throw new BillingError("FORBIDDEN", "Workspace membership changed.");

    const [link] = rows<{
      id: string;
      account_id: string;
      ownership_version: string;
      account_owner_id: string | null;
    }>(
      await tx.execute(sql`
        select l.id, l.account_id, l.ownership_version, a.owner_actor_id as account_owner_id
        from billing_workspace_links l
        left join billing_accounts a on a.id=l.account_id
        where l.workspace_id=${context.workspaceId} and l.state='active'
        order by l.created_at desc,l.id desc limit 1
      `),
    );
    if (link) {
      if (!link.account_owner_id)
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Billing account link requires reconciliation.",
          true,
        );
      if (link.ownership_version !== context.ownershipVersion)
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Billing funding link requires owner reconciliation.",
          true,
        );
      return {
        accountId: link.account_id,
        linkId: link.id,
        accountOwnerId: link.account_owner_id,
      };
    }
    if (!mayBootstrap || context.role !== "owner")
      throw new UnconfiguredBillingScopeError(
        "Workspace billing is not configured.",
      );

    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${context.actorId}))`,
    );
    const [priorAccount] = rows<{ id: string }>(
      await tx.execute(sql`
        select id from billing_accounts where owner_actor_id=${context.actorId}
        order by created_at,id limit 1 for update
      `),
    );
    if (priorAccount)
      throw new UnconfiguredBillingScopeError(
        "An existing owner billing account needs an explicit workspace link.",
      );
    const [account] = rows<{ id: string }>(
      await tx.execute(sql`
        insert into billing_accounts(owner_actor_id,state,financial_hold)
        values(${context.actorId},'active',false) returning id
      `),
    );
    if (!account)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Billing account could not be created.",
        true,
      );
    await appendAudit(tx, {
      workspaceId: workspaceId(context.workspaceId),
      actorUserId: userId(context.actorId),
      actorKind: "user",
      action: "billing.account.created",
      targetType: "billing_account",
      targetId: account.id,
      metadata: { source: "owner_bootstrap" },
    });
    const linkedElsewhere = rows<{ id: string }>(
      await tx.execute(sql`
        select id from billing_workspace_links where account_id=${account.id} and state='active'
        limit 1
      `),
    )[0];
    const historicalScope = rows<{ id: string }>(
      await tx.execute(sql`
        select id from billing_workspace_links where account_id=${account.id}
          and workspace_id=${context.workspaceId} limit 1
      `),
    )[0];
    if (linkedElsewhere || historicalScope)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Billing account link requires explicit reconciliation.",
        true,
      );
    const [inserted] = rows<{ id: string }>(
      await tx.execute(sql`
        insert into billing_workspace_links(account_id,workspace_id,ownership_version,state)
        values(${account.id},${context.workspaceId},${context.ownershipVersion},'active')
        returning id
      `),
    );
    if (!inserted)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Billing funding link could not be created.",
        true,
      );
    await appendAudit(tx, {
      workspaceId: workspaceId(context.workspaceId),
      actorUserId: userId(context.actorId),
      actorKind: "user",
      action: "billing.workspace.linked",
      targetType: "billing_link",
      targetId: inserted.id,
      metadata: { source: "owner_bootstrap" },
    });
    return {
      accountId: account.id,
      linkId: inserted.id,
      accountOwnerId: context.actorId,
    };
  }

  async function withCurrentScope<T>(
    context: WorkspaceContext,
    required: BillingRole,
    run: (
      tx: AppTx,
      scope: {
        accountId: string;
        linkId: string;
        accountOwnerId: string;
      },
    ) => Promise<T>,
    mayBootstrap = false,
  ): Promise<T> {
    const actor = await currentActor();
    if (actor.userId !== context.actorId)
      throw new BillingError(
        "UNAUTHENTICATED",
        "The authenticated actor changed.",
      );
    return identityFence(
      actor,
      context.workspaceId,
      required,
      async (tx, identity) => {
        if (identity.role !== context.role)
          throw new BillingError("FORBIDDEN", "Workspace role changed.");
        const scopedContext = await contextFromIdentity(tx, identity);
        if (
          scopedContext.membershipVersion !== context.membershipVersion ||
          scopedContext.ownershipVersion !== context.ownershipVersion
        )
          throw new BillingError("FORBIDDEN", "Workspace access changed.");
        const scope = await resolveScope(tx, scopedContext, mayBootstrap);
        return run(tx, scope);
      },
    );
  }

  async function contextFromIdentity(
    tx: BillingQueryTx,
    identity: IdentityWorkspaceContext,
  ): Promise<WorkspaceContext> {
    const [workspace] = rows<{ owner_user_id: string }>(
      await tx.execute(
        sql`select owner_user_id from identity_workspaces where id=${identity.workspaceId}`,
      ),
    );
    const [membership] = rows<{ id: string }>(
      await tx.execute(sql`
        select id from identity_memberships where workspace_id=${identity.workspaceId}::uuid
          and user_id=${identity.actor.userId}::uuid
      `),
    );
    if (!workspace || !membership)
      throw new BillingError("FORBIDDEN", "Workspace access is unavailable.");
    return {
      actorId: identity.actor.userId,
      workspaceId: identity.workspaceId,
      role: identity.role,
      membershipVersion: membership.id,
      ownershipVersion: workspace.owner_user_id,
    };
  }

  const billingAuthorization: BillingAuthorizationPort = {
    lockAuthorizedBillingScope: async (tx, context) => {
      const scope = await resolveScope(tx as AppTx, context, false);
      return {
        accountId: scope.accountId,
        linkId: scope.linkId,
        linkVersion: context.ownershipVersion,
      };
    },
    authorizeOperation: async (tx, context, accountId) => {
      const scope = await resolveScope(tx as AppTx, context, false);
      if (scope.accountId !== accountId)
        throw new BillingError("FORBIDDEN", "Billing account scope changed.");
    },
    assertEntitled: async (tx, context, action, catalogVersion) => {
      const scope = await resolveScope(tx as AppTx, context, false);
      const row = rows<{
        financial_hold: boolean;
        status: string;
        paid_period_start: Date | string | null;
        paid_period_end: Date | string | null;
        catalog_version: string;
        snapshot: {
          features?: Record<string, unknown>;
          pricedActions?: Record<string, unknown>;
          generationActions?: Record<string, unknown>;
        } | null;
        approved_by: string | null;
        approved_at: Date | string | null;
        enabled_at: Date | string | null;
      }>(
        await tx.execute(sql`
        select a.financial_hold,s.status,s.paid_period_start,s.paid_period_end,
          s.catalog_version,c.snapshot,c.approved_by,c.approved_at,c.enabled_at
        from billing_accounts a
        join billing_subscriptions s on s.account_id=a.id
        join billing_catalog_versions c on c.version=s.catalog_version
        where a.id=${scope.accountId}
        order by s.updated_at desc,s.id desc limit 1 for update of a,s`),
      )[0];
      const now = Date.now();
      if (
        !row?.snapshot ||
        row.financial_hold ||
        row.catalog_version !== catalogVersion ||
        !["active", "cancel_at_end"].includes(row.status) ||
        !row.paid_period_start ||
        !row.paid_period_end ||
        new Date(row.paid_period_start).getTime() > now ||
        new Date(row.paid_period_end).getTime() <= now ||
        !row.approved_by ||
        !row.approved_at ||
        !row.enabled_at ||
        new Date(row.enabled_at).getTime() > now
      )
        throw new BillingError(
          "ENTITLEMENT_DENIED",
          "A current approved paid plan is required.",
        );
      const mapping =
        row.snapshot.pricedActions?.[action] ??
        row.snapshot.generationActions?.[action];
      const feature =
        typeof mapping === "object" &&
        mapping !== null &&
        !Array.isArray(mapping)
          ? (mapping as { feature?: unknown }).feature
          : null;
      if (
        typeof feature !== "string" ||
        typeof row.snapshot.features?.[feature] !== "boolean"
      )
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "The approved action entitlement is unavailable.",
          true,
        );
      if (!row.snapshot.features[feature])
        throw new BillingError(
          "ENTITLEMENT_DENIED",
          "The action is not included in the approved plan.",
        );
    },
    authorizeSettlement: async () => {
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Verified usage settlement is not configured.",
        true,
      );
    },
  };
  const creditLedger = createCreditLedger(
    database() as unknown as BillingDatabase,
    billingAuthorization,
  );
  const stripeConfig = stripeConfigFromEnvironment();
  const subscriptionCheckout = createSubscriptionCheckoutService(
    database() as unknown as BillingDatabase,
    {
      ...billingAuthorization,
      assertBillingAdministrator: async (tx, context, accountId) => {
        const scope = await resolveScope(tx as AppTx, context, false);
        if (
          scope.accountId !== accountId ||
          scope.accountOwnerId !== context.actorId
        )
          throw new BillingError(
            "FORBIDDEN",
            "Billing account administrator access is required.",
          );
      },
    },
    stripeConfig ? new StripeAdapter(stripeConfig) : null,
  );
  const consumerBoundary: BillingIdentityConsumerBoundary = {
    authorization: billingAuthorization,
    resolveAuthorizedContext: async (tx, identity) => {
      const actor = await currentActor();
      if (actor.userId !== identity.actorId)
        throw new BillingError(
          "UNAUTHENTICATED",
          "The authenticated actor changed.",
        );
      const [workspace] = rows<{ owner_user_id: string }>(
        await tx.execute(sql`
          select owner_user_id from identity_workspaces
          where id=${identity.workspaceId}::uuid for update`),
      );
      const [membership] = rows<{ id: string }>(
        await tx.execute(sql`
          select id from identity_memberships
          where workspace_id=${identity.workspaceId}::uuid
            and user_id=${identity.actorId}::uuid`),
      );
      if (!workspace || !membership)
        throw new BillingError("FORBIDDEN", "Workspace access is unavailable.");
      const context: WorkspaceContext = {
        actorId: identity.actorId,
        workspaceId: identity.workspaceId,
        role: workspace.owner_user_id === identity.actorId ? "owner" : "member",
        membershipVersion: membership.id,
        ownershipVersion: workspace.owner_user_id,
      };
      await resolveScope(tx as AppTx, context, false);
      return context;
    },
    resolveServiceContext: async (tx, identity) => {
      assertServiceCapability(identity.service, identity.service.purpose);
      const [workspace] = rows<{ owner_user_id: string }>(
        await tx.execute(sql`
          select owner_user_id from identity_workspaces
          where id=${identity.workspaceId}::uuid for update`),
      );
      const [membership] = rows<{ id: string }>(
        await tx.execute(sql`
          select id from identity_memberships
          where workspace_id=${identity.workspaceId}::uuid
            and user_id=${identity.initiatorUserId}::uuid`),
      );
      if (!workspace || !membership)
        throw new BillingError("FORBIDDEN", "Workspace access is unavailable.");
      const role =
        workspace.owner_user_id === identity.initiatorUserId
          ? "owner"
          : "member";
      if (role !== identity.role)
        throw new BillingError("FORBIDDEN", "Service workspace role changed.");
      const context: WorkspaceContext = {
        actorId: identity.initiatorUserId,
        workspaceId: identity.workspaceId,
        role,
        membershipVersion: membership.id,
        ownershipVersion: workspace.owner_user_id,
      };
      await resolveScope(tx as AppTx, context, false);
      return context;
    },
    resolveLookupContext: async (tx, identity) => {
      const actor = await currentActor();
      if (actor.userId !== identity.actorId)
        throw new BillingError(
          "UNAUTHENTICATED",
          "The authenticated actor changed.",
        );
      const [workspace] = rows<{ owner_user_id: string }>(
        await tx.execute(sql`
          select owner_user_id from identity_workspaces
          where id=${identity.workspaceId}::uuid for update`),
      );
      const [membership] = rows<{ id: string }>(
        await tx.execute(sql`
          select id from identity_memberships
          where workspace_id=${identity.workspaceId}::uuid
            and user_id=${identity.actorId}::uuid`),
      );
      if (!workspace || !membership)
        throw new BillingError("FORBIDDEN", "Workspace access is unavailable.");
      return {
        actorId: identity.actorId,
        workspaceId: identity.workspaceId,
        role: workspace.owner_user_id === identity.actorId ? "owner" : "member",
        membershipVersion: membership.id,
        ownershipVersion: workspace.owner_user_id,
      };
    },
    operationLookupAuthorization: {
      authorizeWorkspaceMemberForOperationLookup: async (tx, context) => {
        const actor = await currentActor();
        if (actor.userId !== context.actorId)
          throw new BillingError(
            "UNAUTHENTICATED",
            "The authenticated actor changed.",
          );
        const [workspace] = rows<{ owner_user_id: string }>(
          await tx.execute(sql`
            select owner_user_id from identity_workspaces
            where id=${context.workspaceId}::uuid for update`),
        );
        const [membership] = rows<{ id: string }>(
          await tx.execute(sql`
            select id from identity_memberships
            where workspace_id=${context.workspaceId}::uuid
              and user_id=${context.actorId}::uuid`),
        );
        if (
          !workspace ||
          !membership ||
          membership.id !== context.membershipVersion ||
          workspace.owner_user_id !== context.ownershipVersion
        )
          throw new BillingError("FORBIDDEN", "Workspace access changed.");
      },
    },
  };

  return {
    consumer: consumerBoundary,
    requireActor: async (_request) => {
      try {
        const actor = await currentActor();
        return { userId: actor.userId };
      } catch (error) {
        return fromIdentityError(error);
      }
    },
    resolveWorkspace: async (_request, workspaceId, role = "member") => {
      const actor = await currentActor().catch(fromIdentityError);
      return identityFence(actor, workspaceId, role, async (tx, identity) => {
        const context = await contextFromIdentity(tx, identity);
        await resolveScope(tx, context, identity.role === "owner");
        return context;
      });
    },
    workspaceSummary: async (_request, requestedWorkspaceId) => {
      const actor = await currentActor().catch(fromIdentityError);
      return identityFence(
        actor,
        requestedWorkspaceId,
        "member",
        async (tx, identity) => {
          const context = await contextFromIdentity(tx, identity);
          let scope: Awaited<ReturnType<typeof resolveScope>>;
          try {
            scope = await resolveScope(tx, context, identity.role === "owner");
          } catch (error) {
            if (error instanceof UnconfiguredBillingScopeError)
              return unconfiguredBillingSummary();
            throw error;
          }
          return readBillingSummary(tx, context, scope);
        },
      );
    },
    guardMutation: async (request) => {
      try {
        await mutationGuard(request);
      } catch (error) {
        return fromIdentityError(error);
      }
    },
    summary: (context) =>
      withCurrentScope(
        context,
        "member",
        (tx, scope) => readBillingSummary(tx, context, scope),
        true,
      ),
    catalog: (context) =>
      withCurrentScope(context, "member", (tx) => readBillingCatalog(tx)),
    usage: (context) =>
      withCurrentScope(context, "member", (tx) =>
        readBillingUsage(tx, context),
      ),
    ledger: (context, cursor, limit) =>
      withCurrentScope(context, "member", (tx, scope) =>
        readBillingLedger(tx, context, scope, cursor, limit),
      ),
    quotes: async (context, input) => {
      if (services.commercial)
        return services.commercial.quotes(context, input);
      const value = input as { action?: unknown; input?: unknown };
      if (
        typeof value.action !== "string" ||
        typeof value.input !== "object" ||
        value.input === null ||
        Array.isArray(value.input)
      )
        throw new BillingError("INVALID_INPUT", "Quote request is invalid.");
      return withCurrentScope(context, "member", async (tx) =>
        issueConfiguredActionQuoteInTransaction(
          tx,
          billingAuthorization,
          context,
          {
            action: value.action as ConfiguredBillingAction,
            inputs: value.input as Record<string, unknown>,
          },
        ),
      );
    },
    reservations: async (context, input, idempotencyKey) => {
      if (services.commercial)
        return services.commercial.reservations(context, input, idempotencyKey);
      const value = input as {
        quoteId?: unknown;
        action?: unknown;
        input?: unknown;
      };
      if (
        typeof value.quoteId !== "string" ||
        typeof value.action !== "string" ||
        typeof value.input !== "object" ||
        value.input === null ||
        Array.isArray(value.input)
      )
        throw new BillingError(
          "INVALID_INPUT",
          "Reservation request is invalid.",
        );
      return withCurrentScope(context, "member", async (tx, scope) => {
        const quoteId = value.quoteId as string;
        const action = value.action as ConfiguredBillingAction;
        const canonicalPayload = canonicalizeConfiguredBillingInput(
          value.input,
        );
        const payloadHash = createHash("sha256")
          .update(canonicalPayload, "utf8")
          .digest("hex");
        await tx.execute(
          sql`select id from billing_accounts where id=${scope.accountId} for update`,
        );
        await billingAuthorization.authorizeOperation(
          tx,
          context,
          scope.accountId,
        );
        const [replay] = rows<{
          id: string;
          payload_hash: string;
          state: string;
          units: string;
          workspace_id: string;
          actor_id: string;
          quote_id: string | null;
        }>(
          await tx.execute(sql`
          select id,payload_hash,state,units::text,workspace_id,actor_id,quote_id
          from billing_operations where account_id=${scope.accountId} and action=${action} and idempotency_key=${idempotencyKey} for update`),
        );
        if (replay) {
          if (
            replay.payload_hash !== payloadHash ||
            replay.workspace_id !== context.workspaceId ||
            replay.actor_id !== context.actorId ||
            replay.quote_id !== quoteId
          )
            throw new BillingError(
              "IDEMPOTENCY_CONFLICT",
              "Idempotency key is bound to another request or scope.",
            );
          return {
            operationId: replay.id,
            state: replay.state,
            units: replay.units,
            replay: true,
          };
        }
        const quote = await issueConfiguredActionQuoteInTransaction(
          tx,
          billingAuthorization,
          context,
          { action, inputs: value.input as Record<string, unknown> },
        );
        const [submitted] = rows<{
          account_id: string;
          workspace_id: string;
          link_id: string;
          actor_id: string;
          action: string;
          input_hash: string;
          catalog_version: string;
          units: string;
          accepted_operation_id: string | null;
        }>(
          await tx.execute(sql`
          select account_id,workspace_id,link_id,actor_id,action,input_hash,catalog_version,units::text,accepted_operation_id
          from billing_quotes where id=${quoteId} for update`),
        );
        if (
          !submitted ||
          submitted.account_id !== scope.accountId ||
          submitted.workspace_id !== context.workspaceId ||
          submitted.link_id !== scope.linkId ||
          submitted.actor_id !== context.actorId ||
          submitted.action !== action ||
          submitted.input_hash !== quote.inputHash ||
          submitted.catalog_version !== quote.catalogVersion ||
          submitted.units !== quote.units ||
          submitted.accepted_operation_id
        )
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Quote is expired, mismatched, or already used.",
          );
        await tx.execute(
          sql`delete from billing_quotes where id=${quote.quoteId} and accepted_operation_id is null`,
        );
        return creditLedger.reserveInTransaction(tx, context, {
          action,
          idempotencyKey,
          canonicalPayload: quote.canonicalPayload,
          quoteId,
          cost: BigInt(quote.units),
        });
      });
    },
    checkout: async (context, input, idempotencyKey) => {
      const value = input as { catalogKey?: unknown };
      if (typeof value.catalogKey !== "string")
        throw new BillingError("INVALID_INPUT", "Checkout request is invalid.");
      return withCurrentScope(context, "owner", (tx) => {
        if (services.commercial)
          return services.commercial.checkout(context, input, idempotencyKey);
        return subscriptionCheckout.startCheckoutInTransaction(tx, context, {
          catalogKey: value.catalogKey as string,
          idempotencyKey,
        });
      });
    },
    feedback: (context, input) =>
      withCurrentScope(context, "member", async (tx, scope) => {
        const value = input as { category?: unknown; message?: unknown };
        const categories = [
          "too_expensive",
          "not_ready",
          "missing_feature",
          "other",
        ];
        const message = typeof value.message === "string" ? value.message : "";
        if (
          !categories.includes(String(value.category)) ||
          message.length > 2000
        )
          throw new BillingError(
            "INVALID_INPUT",
            "Billing feedback is invalid.",
          );
        const result = rows<{ id: string }>(
          await tx.execute(sql`
            insert into billing_feedback(workspace_id,account_id,actor_id,category,message)
            values(${context.workspaceId},${scope.accountId},${context.actorId},${String(value.category)},${message})
            returning id
          `),
        )[0];
        if (!result)
          throw new BillingError(
            "CONFIGURATION_UNAVAILABLE",
            "Feedback could not be saved.",
            true,
          );
        await appendAudit(tx, {
          workspaceId: workspaceId(context.workspaceId),
          actorUserId: userId(context.actorId),
          actorKind: "user",
          action: "billing.feedback.created",
          targetType: "billing_feedback",
          targetId: result.id,
          metadata: { category: String(value.category) },
        });
        return { saved: true, feedbackId: result.id };
      }),
    referralSummary: async (actorId) => {
      const actor = await currentActor().catch(fromIdentityError);
      if (actor.userId !== actorId)
        throw new BillingError("FORBIDDEN", "Referral access is unavailable.");
      const referrals = services.referrals;
      if (!referrals?.enabled)
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Referral eligibility and authority are not configured.",
          true,
        );
      return database().transaction(async (tx) => {
        await referrals.assertReferralPrincipal(tx, actorId);
        return readReferralSummary(tx, actorId, true);
      });
    },
    runEffects: async (batchSize) => {
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 25)
        throw new BillingError(
          "INVALID_INPUT",
          "Effect batch size is invalid.",
        );
      if (!configuredEffects)
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Billing effect runner is not configured.",
          true,
        );
      return configuredEffects.runOnce(batchSize);
    },
  };
}

/** Reusable same-AppTx authorization for domain-owned consumer adapters. */
export function createBillingIdentityAuthorization(
  services: RuntimeServices = {},
): BillingAuthorizationPort {
  return createBillingIdentityRuntime(services).consumer.authorization;
}

/** Resolves current Clerk actor, workspace owner and membership on the caller's AppTx. */
export function createBillingIdentityContextResolver(
  services: RuntimeServices = {},
): BillingIdentityConsumerBoundary["resolveAuthorizedContext"] {
  return createBillingIdentityRuntime(services).consumer
    .resolveAuthorizedContext;
}

/** Resolves a genuine shared service context against the supplied transaction. */
export function createBillingIdentityServiceContextResolver(
  services: RuntimeServices = {},
): BillingIdentityConsumerBoundary["resolveServiceContext"] {
  return createBillingIdentityRuntime(services).consumer.resolveServiceContext;
}

/** Resolves current workspace membership for old-operation lookup without requiring a live funding link. */
export function createBillingIdentityLookupContextResolver(
  services: RuntimeServices = {},
): BillingIdentityConsumerBoundary["resolveLookupContext"] {
  return createBillingIdentityRuntime(services).consumer.resolveLookupContext;
}

/** Membership-only original-workspace lookup fence for existing consumer reservations. */
export function createBillingIdentityOperationLookupAuthorization(
  services: RuntimeServices = {},
): WorkspaceOperationLookupAuthorization {
  return createBillingIdentityRuntime(services).consumer
    .operationLookupAuthorization;
}

// Worker lookups must prove fresh dispatch authority. The alternative is a
// transaction-bound grant restricted to settling one already incurred effect.
// Neither path ever invokes Clerk or synthesizes an interactive session.
export async function socialBillingIdentity(
  tx: AppTx,
  authority:
    | { kind: "dispatch"; service: ServiceCapability; id: SocialOperationId }
    | {
        kind: "settle";
        proof: SocialReconciliation;
        id: SocialSettlementLocator;
      },
) {
  const { id } = authority;
  if (authority.kind === "dispatch")
    await socialIdentity.authorizeDispatch(tx, authority.service, id);
  else assertSocialReconciliation(tx, authority.proof, authority.id);
  const [record] = await tx.execute<{
    membershipId: string;
    ownerId: string;
  }>(sql`
    SELECT b.membership_id AS "membershipId",w.owner_user_id AS "ownerId"
    FROM creative_social_operation_bindings b JOIN identity_workspaces w ON w.id=b.workspace_id
    WHERE b.workspace_id=${id.workspaceId} AND b.actor_id=${id.actorId} AND b.operation_id=${id.operationId}
      AND b.reservation_id IS NOT NULL`);
  if (!record)
    throw new BillingError("FORBIDDEN", "Social reservation unavailable");
  // Historical membership is correlation only. Never expose this context to
  // funding or membership APIs, even when the member still exists.
  return async (
    current: AppTx,
    identity: { workspaceId: string; actorId: string },
  ): Promise<WorkspaceContext> => {
    if (
      current !== tx ||
      identity.workspaceId !== id.workspaceId ||
      identity.actorId !== id.actorId
    )
      throw new BillingError("FORBIDDEN", "Social operation scope changed");
    if (authority.kind === "settle")
      assertSocialReconciliation(current, authority.proof, authority.id);
    else assertServiceCapability(authority.service, "creative.jobs.run");
    return {
      ...identity,
      role: record.ownerId === id.actorId ? "owner" : "member",
      membershipVersion: record.membershipId,
      ownershipVersion: record.ownerId,
    };
  };
}
