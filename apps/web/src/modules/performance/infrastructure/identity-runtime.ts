import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { eq } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { identityWorkspaces } from "@/lib/db/schema";
import type { PilotAnalyticsPrincipal } from "@/modules/billing/application/pilot-analytics-access";
import type {
  PerformanceActorContext,
  PerformanceSourceImportScope,
} from "../domain/contracts";
import { performanceBillingEntitlement } from "./billing-entitlement";

type Scope = {
  request: Request;
  transaction: AppTx;
  context: PerformanceActorContext;
  sourceImport?: PerformanceSourceImportScope;
  resolveEntitlement?: () => Promise<void>;
};
const active = new AsyncLocalStorage<Scope>();

export function currentPerformanceTransaction(): AppTx | undefined {
  return active.getStore()?.transaction;
}
export function currentPerformanceContext():
  | PerformanceActorContext
  | undefined {
  return active.getStore()?.context;
}
export function runPerformanceHandlerInTransaction(
  request: Request,
  transaction: AppTx,
  context: PerformanceActorContext,
  handler: (request: Request) => Promise<Response>,
  resolveEntitlement?: () => Promise<void>,
): Promise<unknown> {
  return active.run(
    { request, transaction, context, resolveEntitlement },
    async () => unwrapHandlerResponse(await handler(request)),
  );
}

export function currentPerformanceSourceImportScope(
  request: Request,
): PerformanceSourceImportScope | undefined {
  const scope = active.getStore();
  return scope?.request === request ? scope.sourceImport : undefined;
}

export function runPerformanceSourceImportInTransaction(
  request: Request,
  transaction: AppTx,
  context: PerformanceActorContext,
  sourceImport: PerformanceSourceImportScope,
  handler: (request: Request) => Promise<Response>,
): Promise<unknown> {
  return active.run({ request, transaction, context, sourceImport }, async () =>
    unwrapHandlerResponse(await handler(request)),
  );
}

export type PerformanceEntitlementPort = (input: {
  transaction: AppTx;
  principal: PilotAnalyticsPrincipal;
}) => Promise<{
  decision: "allowed" | "denied" | "unavailable";
  reason: string;
  policyVersion: string | null;
  effectiveAt: string | null;
}>;

function mapCode(code: string): ConstructorParameters<typeof IdentityError>[0] {
  switch (code) {
    case "VALIDATION":
      return "VALIDATION_ERROR";
    case "CONFLICT":
      return "CONFLICT";
    case "NOT_FOUND":
      return "NOT_FOUND";
    case "FORBIDDEN":
    case "PLAN_REQUIRED":
      return "FORBIDDEN";
    case "IDENTITY_UNAVAILABLE":
      return "UNAUTHENTICATED";
    case "PROVIDER_UNAVAILABLE":
    case "UPSTREAM_FAILED":
      return "PROVIDER_UNAVAILABLE";
    default:
      return "INTERNAL_ERROR";
  }
}

async function unwrapHandlerResponse(response: Response): Promise<unknown> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new IdentityError(
      "INTERNAL_ERROR",
      "The request could not be completed.",
    );
  }
  if (!response.ok) {
    const error =
      typeof body === "object" && body !== null && "error" in body
        ? body.error
        : null;
    const code =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code
        : "INTERNAL_ERROR";
    const message =
      typeof error === "object" &&
      error !== null &&
      "message" in error &&
      typeof error.message === "string"
        ? error.message
        : "The request could not be completed.";
    throw new IdentityError(mapCode(code), message, response.status);
  }
  return body;
}

/** Runs the owned endpoint inside Identity's tenant lock and exact Drizzle AppTx. */
export function createPerformanceWorkspaceRoute(input: {
  handler: (request: Request, id?: string) => Promise<Response>;
  mutation: boolean;
  id?: string;
  entitlement?: PerformanceEntitlementPort;
}) {
  const routed = identityRoute(async (request) => {
    const actor = await requireActor();
    if (input.mutation) guardMutation(request);
    const workspaceId = request.headers.get("x-performance-workspace-id");
    if (!workspaceId)
      throw new IdentityError("NOT_FOUND", "Workspace not found.");
    return withWorkspaceMutation(
      actor,
      workspaceId,
      input.mutation ? "owner" : "member",
      async (transaction, workspace) => {
        const [workspaceRecord] = await transaction
          .select({ version: identityWorkspaces.version })
          .from(identityWorkspaces)
          .where(eq(identityWorkspaces.id, workspaceId))
          .limit(1);
        if (!workspaceRecord)
          throw new IdentityError("NOT_FOUND", "Workspace not found.");
        const permissions = new Set<
          "performance:read" | "performance:write" | "performance:ingest"
        >(["performance:read"]);
        if (input.mutation) {
          permissions.add("performance:write");
        }
        const context: PerformanceActorContext = {
          actorId: String(actor.userId),
          workspaceId: String(workspace.workspaceId),
          permissions,
          analyticsEntitled: false,
          entitlementVersion: null,
          membershipVersion: workspaceRecord.version,
          transaction,
          workspaceContext: workspace,
        };
        // Defer commercial eligibility until the handler requests analytics.
        // Consent reads and withdrawal retain Identity authority without Billing.
        let entitlementResolution: Promise<void> | undefined;
        const resolveEntitlement = () => {
          entitlementResolution ??= (
            input.entitlement ?? performanceBillingEntitlement
          )({
            transaction,
            principal: { kind: "user", context: workspace },
          }).then((entitlement) => {
            context.analyticsEntitled = entitlement.decision === "allowed";
            context.entitlementVersion = entitlement.policyVersion;
          });
          return entitlementResolution;
        };
        const scopedRequest = request;
        return runPerformanceHandlerInTransaction(
          scopedRequest,
          transaction,
          context,
          (scoped) => input.handler(scoped, input.id),
          resolveEntitlement,
        );
      },
    );
  });
  return async (request: Request, workspaceId: string): Promise<Response> => {
    const headers = new Headers(request.headers);
    headers.set("x-performance-workspace-id", workspaceId);
    const method = request.method;
    const body = method !== "GET" && method !== "HEAD" ? request.body : null;
    const init: RequestInit & { duplex?: "half" } = {
      method,
      headers,
      signal: request.signal,
      ...(body ? { body, duplex: "half" } : {}),
    };
    const scoped = new Request(request.url, init);
    return routed(scoped);
  };
}

export const performanceIdentityPort = {
  async resolve(
    request: Request,
    permission: "performance:read" | "performance:write" | "performance:ingest",
    access: "analytics" | "consent-recovery" = "analytics",
  ) {
    const scope = active.getStore();
    if (!scope || scope.request !== request)
      throw new IdentityError(
        "UNAUTHENTICATED",
        "Performance request is outside an Identity workspace transaction.",
      );
    if (!scope.context.permissions.has(permission))
      throw new IdentityError("FORBIDDEN", "Permission denied.");
    if (access === "analytics") await scope.resolveEntitlement?.();
    return scope.context;
  },
};
