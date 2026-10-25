import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation } from "@/lib/api/route";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import { type Actor, requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import type { BillingDatabase } from "../application/credit-ledger";
import {
  type BillingQueryTx,
  readBillingCatalog,
  readBillingLedger,
  readBillingSummary,
  readBillingUsage,
  readReferralSummary,
} from "../application/queries";
import {
  BillingError,
  type BillingRole,
  type WorkspaceContext,
} from "../domain/contracts";
import type { BillingHttpBindings } from "../presentation/http";
import { createDefaultBillingEffects } from "./effect-runtime";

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
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Workspace billing is not configured.",
        true,
      );

    // The identity workspace row is locked by withWorkspaceMutation. Serialize first-time
    // account creation for this owner, and never attach an account already linked elsewhere.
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
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "An existing owner billing account needs an explicit workspace link.",
        true,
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

  return {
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
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "No approved billable action is configured.",
        true,
      );
    },
    reservations: async (context, input, idempotencyKey) => {
      if (services.commercial)
        return services.commercial.reservations(context, input, idempotencyKey);
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "No approved billable action is configured.",
        true,
      );
    },
    checkout: async (context, input, idempotencyKey) => {
      if (services.commercial)
        return services.commercial.checkout(context, input, idempotencyKey);
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "No approved checkout offer and provider binding are configured.",
        true,
      );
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
