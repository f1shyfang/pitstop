import { IdentityError } from "@/lib/api/errors";
import type { SupplierPort } from "../adapters/supplier";
import type {
  ProvisioningIdentityPort,
  ProvisioningRepository,
  PurchasePaymentPort,
} from "../application/ports";
import {
  canonicalRequestHash,
  createOrderSchema,
  listOffersSchema,
  listOrdersSchema,
  parseOrThrow,
  parseResourceId,
  readBoundedJson,
  requireIdempotencyKey,
  stableOperationId,
  versionedCommandSchema,
} from "../application/validation";
import { notFound, ProvisioningError } from "../domain/errors";
import type {
  ActorContext,
  ProvisioningAssignment,
  ProvisioningOffer,
  ProvisioningOrder,
} from "../domain/model";

type Dependencies = {
  identity: ProvisioningIdentityPort;
  purchasePayment: PurchasePaymentPort;
  repository: ProvisioningRepository;
  supplier: SupplierPort;
  supplierId: string;
};

function toActorContext(
  context: Awaited<ReturnType<ProvisioningIdentityPort["requireWorkspace"]>>,
): ActorContext {
  return {
    actorId: context.actor.userId,
    workspaceId: context.workspaceId,
    role: context.role,
  };
}

export type ProvisioningHttpHandlers = {
  offers(request: Request, workspaceId: string): Promise<Response>;
  orders(request: Request, workspaceId: string): Promise<Response>;
  order(
    request: Request,
    workspaceId: string,
    orderId: string,
  ): Promise<Response>;
  createOrder(request: Request, workspaceId: string): Promise<Response>;
  cancelOrder(
    request: Request,
    workspaceId: string,
    orderId: string,
  ): Promise<Response>;
  assignOrder(
    request: Request,
    workspaceId: string,
    orderId: string,
  ): Promise<Response>;
  assignments(request: Request, workspaceId: string): Promise<Response>;
  releaseAssignment(
    request: Request,
    workspaceId: string,
    assignmentId: string,
  ): Promise<Response>;
};

const noStoreHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
};

export function createProvisioningHttpHandlers(
  dependencies: Dependencies,
): ProvisioningHttpHandlers {
  return {
    offers: (request, workspaceId) =>
      respond(async () => {
        const user = await dependencies.identity.requireActor();
        await dependencies.identity.requireWorkspace(
          user,
          parseResourceId(workspaceId),
          "member",
        );
        const query = new URL(request.url).searchParams;
        const input = parseOrThrow(listOffersSchema, {
          platform: query.get("platform") ?? undefined,
          limit: query.get("limit") ?? undefined,
          cursor: query.get("cursor") ?? undefined,
        });
        const providerOffers = await dependencies.supplier.listOffers({
          platform: input.platform,
        });
        await dependencies.repository.synchronizeSupplierOffers({
          supplierId: dependencies.supplierId,
          offers: providerOffers.map((offer) => ({
            platform: offer.platform,
            version: offer.version,
            attributes: safeAttributes(offer.attributes),
            priceMinor: offer.priceMinor,
            currency: offer.currency,
            availableCount: offer.availableCount,
            verifiedAt: offer.verifiedAt,
            validUntil: offer.validUntil,
            availability: offer.availabilityMode,
            externalOfferId: offer.externalOfferId,
            sourceEvidenceRef: offer.sourceEvidenceRef,
          })),
        });
        return dependencies.identity.withWorkspaceMutation(
          user,
          parseResourceId(workspaceId),
          "member",
          async (transaction) => {
            const offers = await dependencies.repository.listOffers({
              transaction,
              supplierId: dependencies.supplierId,
              platform: input.platform,
              limit: input.limit,
              cursor: input.cursor ? parseResourceId(input.cursor) : undefined,
            });
            return json({ ...offers, items: offers.items.map(toOfferDto) });
          },
        );
      }),

    orders: (request, workspaceId) =>
      respond(async () => {
        const user = await dependencies.identity.requireActor();
        const actualWorkspaceId = parseResourceId(workspaceId);
        const query = new URL(request.url).searchParams;
        const input = parseOrThrow(listOrdersSchema, {
          limit: query.get("limit") ?? undefined,
          cursor: query.get("cursor") ?? undefined,
        });
        return dependencies.identity.withWorkspaceMutation(
          user,
          actualWorkspaceId,
          "member",
          async (transaction, context) => {
            const result = await dependencies.repository.listOrders({
              transaction,
              workspaceId: context.workspaceId,
              ...input,
            });
            return json({ ...result, items: result.items.map(toOrderDto) });
          },
        );
      }),

    order: (_request, workspaceId, orderId) =>
      respond(async () => {
        const user = await dependencies.identity.requireActor();
        return dependencies.identity.withWorkspaceMutation(
          user,
          parseResourceId(workspaceId),
          "member",
          async (transaction, context) => {
            const order = await dependencies.repository.getOrder({
              transaction,
              workspaceId: context.workspaceId,
              orderId: parseResourceId(orderId),
            });
            if (!order) throw notFound();
            return json(toOrderDto(order));
          },
        );
      }),

    createOrder: (request, workspaceId) =>
      respond(async () => {
        dependencies.identity.guardMutation(request);
        const user = await dependencies.identity.requireActor();
        const actualWorkspaceId = parseResourceId(workspaceId);
        const body = parseOrThrow(
          createOrderSchema,
          await readBoundedJson(request),
        );
        const idempotencyKey = requireIdempotencyKey(request);
        const requestHash = canonicalRequestHash("create_order", body);
        return dependencies.identity.withWorkspaceMutation(
          user,
          actualWorkspaceId,
          "owner",
          async (transaction, context) => {
            const actor = toActorContext(context);
            if (!dependencies.purchasePayment.supportsAtomicAuthorization)
              throw new ProvisioningError(
                "billing_unavailable",
                "Purchase authorization is not configured for this service.",
                503,
              );
            if (!dependencies.supplier.isConfigured())
              throw new ProvisioningError(
                "provider_unavailable",
                "Supplier integration is not configured.",
                503,
              );
            const orderId = stableOperationId(
              `${actor.workspaceId}:${actor.actorId}:order:${idempotencyKey}`,
            );
            const billingOperationId = stableOperationId(
              `purchase-payment:${orderId}`,
            );
            const supplierOperationId = stableOperationId(
              `supplier-submit:${orderId}`,
            );
            const result = await dependencies.repository.createOrder({
              transaction,
              actor,
              orderId,
              operationId: supplierOperationId,
              billingOperationId,
              offerId: body.offerId,
              offerVersion: body.offerVersion,
              quotedPriceMinor: body.quotedPriceMinor,
              currency: body.currency,
              idempotencyKey,
              requestHash,
              billingAuthorizationRef: null,
            });
            return json(
              { ...toOrderDto(result.order), replayed: result.replayed },
              result.replayed ? 200 : 201,
            );
          },
        );
      }),

    cancelOrder: (request, workspaceId, rawOrderId) =>
      respond(async () => {
        dependencies.identity.guardMutation(request);
        const user = await dependencies.identity.requireActor();
        const actualWorkspaceId = parseResourceId(workspaceId);
        return dependencies.identity.withWorkspaceMutation(
          user,
          actualWorkspaceId,
          "owner",
          async (transaction, context) => {
            const actor = toActorContext(context);
            const orderId = parseResourceId(rawOrderId);
            const body = parseOrThrow(
              versionedCommandSchema,
              await readBoundedJson(request),
            );
            const idempotencyKey = requireIdempotencyKey(request);
            const requestHash = canonicalRequestHash("cancel_order", {
              orderId,
              ...body,
            });
            const operationId = stableOperationId(
              `supplier-cancel:${actor.workspaceId}:${orderId}:${idempotencyKey}`,
            );
            const result = await dependencies.repository.requestCancellation({
              transaction,
              actor,
              orderId,
              operationId,
              ...body,
              idempotencyKey,
              requestHash,
            });
            return json({
              ...toOrderDto(result.order),
              cancellation: result.dispatched ? "requested" : "cancelled",
              replayed: result.replayed,
            });
          },
        );
      }),

    assignOrder: (request, workspaceId, rawOrderId) =>
      respond(async () => {
        dependencies.identity.guardMutation(request);
        const user = await dependencies.identity.requireActor();
        const actualWorkspaceId = parseResourceId(workspaceId);
        return dependencies.identity.withWorkspaceMutation(
          user,
          actualWorkspaceId,
          "owner",
          async (transaction, context) => {
            const actor = toActorContext(context);
            const orderId = parseResourceId(rawOrderId);
            const body = parseOrThrow(
              versionedCommandSchema,
              await readBoundedJson(request),
            );
            const idempotencyKey = requireIdempotencyKey(request);
            const requestHash = canonicalRequestHash("assign_order", {
              orderId,
              ...body,
            });
            const result = await dependencies.repository.assign({
              transaction,
              actor,
              orderId,
              ...body,
              idempotencyKey,
              requestHash,
            });
            return json(
              {
                ...toAssignmentDto(result.assignment),
                publishing: "connection_pending",
                replayed: result.replayed,
              },
              result.replayed ? 200 : 201,
            );
          },
        );
      }),

    assignments: (request, workspaceId) =>
      respond(async () => {
        const user = await dependencies.identity.requireActor();
        const actualWorkspaceId = parseResourceId(workspaceId);
        const query = new URL(request.url).searchParams;
        const input = parseOrThrow(listOrdersSchema, {
          limit: query.get("limit") ?? undefined,
          cursor: query.get("cursor") ?? undefined,
        });
        return dependencies.identity.withWorkspaceMutation(
          user,
          actualWorkspaceId,
          "member",
          async (transaction, context) => {
            const result = await dependencies.repository.listAssignments({
              transaction,
              workspaceId: context.workspaceId,
              ...input,
            });
            return json({
              ...result,
              items: result.items.map(toAssignmentDto),
            });
          },
        );
      }),

    releaseAssignment: (request, workspaceId, rawAssignmentId) =>
      respond(async () => {
        dependencies.identity.guardMutation(request);
        const user = await dependencies.identity.requireActor();
        const actualWorkspaceId = parseResourceId(workspaceId);
        return dependencies.identity.withWorkspaceMutation(
          user,
          actualWorkspaceId,
          "owner",
          async (transaction, context) => {
            const actor = toActorContext(context);
            const assignmentId = parseResourceId(rawAssignmentId);
            const body = parseOrThrow(
              versionedCommandSchema,
              await readBoundedJson(request),
            );
            const idempotencyKey = requireIdempotencyKey(request);
            const requestHash = canonicalRequestHash("release_assignment", {
              assignmentId,
              ...body,
            });
            const result = await dependencies.repository.release({
              transaction,
              actor,
              assignmentId,
              ...body,
              idempotencyKey,
              requestHash,
            });
            return json({
              ...toAssignmentDto(result.assignment),
              publishing: "revocation_pending",
              replayed: result.replayed,
            });
          },
        );
      }),
  };
}

export function unavailableProvisioningResponse(): Response {
  return json(
    {
      error: {
        code: "dependency_unavailable",
        message:
          "Provisioning is not connected to the shared identity, payment, and database services yet",
      },
    },
    503,
  );
}

async function respond(action: () => Promise<Response>): Promise<Response> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof IdentityError)
      return json(
        { error: { code: error.code, message: error.message } },
        error.status,
      );
    if (error instanceof ProvisioningError)
      return json(
        { error: { code: error.code, message: error.message } },
        error.status,
      );
    return json(
      {
        error: {
          code: "internal_error",
          message: "Provisioning request could not be completed",
        },
      },
      500,
    );
  }
}

function json(value: unknown, status = 200): Response {
  const requestId = crypto.randomUUID();
  const hasError =
    value !== null && typeof value === "object" && "error" in value;
  if (hasError) {
    const failure = value as { error: { code: string; message: string } };
    const code =
      (
        {
          UNAUTHENTICATED: "UNAUTHENTICATED",
          NOT_FOUND: "NOT_FOUND",
          FORBIDDEN: "FORBIDDEN",
          VALIDATION_ERROR: "VALIDATION_ERROR",
          CONFLICT: "CONFLICT",
          PROVIDER_UNAVAILABLE: "PROVIDER_UNAVAILABLE",
          INTERNAL_ERROR: "INTERNAL_ERROR",
          unauthenticated: "UNAUTHENTICATED",
          workspace_access_denied: "FORBIDDEN",
          not_found: "NOT_FOUND",
          invalid_request: "VALIDATION_ERROR",
          conflict: "CONFLICT",
          provider_unavailable: "PROVIDER_UNAVAILABLE",
          billing_unavailable: "PROVIDER_UNAVAILABLE",
          dependency_unavailable: "PROVIDER_UNAVAILABLE",
          internal_error: "INTERNAL_ERROR",
        } as Record<string, string>
      )[failure.error.code] ?? "INTERNAL_ERROR";
    return Response.json(
      { error: { code, message: failure.error.message, requestId } },
      { status, headers: noStoreHeaders },
    );
  }
  return Response.json(
    { data: value, meta: { requestId } },
    { status, headers: noStoreHeaders },
  );
}

function safeAttributes(
  attributes: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> {
  const permitted = new Set([
    "ageMonths",
    "region",
    "language",
    "niche",
    "verifiedFollowers",
    "profileStatus",
  ]);
  return Object.fromEntries(
    Object.entries(attributes).filter(([key]) => permitted.has(key)),
  );
}

function toOfferDto(offer: ProvisioningOffer) {
  return {
    id: offer.id,
    platform: offer.platform,
    version: offer.version,
    attributes: safeAttributes(offer.attributes),
    priceMinor: offer.priceMinor,
    currency: offer.currency,
    availableCount: offer.availableCount,
    availability: offer.availability,
    verifiedAt: offer.verifiedAt,
    validUntil: offer.validUntil,
  };
}

function toOrderDto(order: ProvisioningOrder) {
  return {
    id: order.id,
    offerId: order.offerId,
    offerVersion: order.offerVersion,
    quotedPriceMinor: order.quotedPriceMinor,
    currency: order.currency,
    fulfillment: order.fulfillment,
    payment: order.payment,
    recovery: order.recovery,
    cancelRequestedAt: order.cancelRequestedAt,
    version: order.version,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

function toAssignmentDto(assignment: ProvisioningAssignment) {
  return {
    id: assignment.id,
    orderId: assignment.orderId,
    platform: assignment.platform,
    state: assignment.state,
    version: assignment.version,
    createdAt: assignment.createdAt,
    releasedAt: assignment.releasedAt,
  };
}
