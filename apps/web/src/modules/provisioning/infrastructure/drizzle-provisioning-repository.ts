import { createHash } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import { identityMemberships, identityWorkspaces } from "@/lib/db/schema";
import { createBillingPurchaseOrderAuthority } from "../adapters/purchase-order-authority";
import type { ProvisioningRepository } from "../application/ports";
import type {
  ProvisioningJob,
  ProvisioningRunnerStore,
} from "../application/runner";
import { stableOperationId } from "../application/validation";
import { conflict, notFound, ProvisioningError } from "../domain/errors";
import type {
  ActorContext,
  CursorPage,
  ProvisioningAssignment,
  ProvisioningOffer,
  ProvisioningOrder,
  ProvisioningPlatform,
} from "../domain/model";
import {
  applySupplierOutcome,
  assertDispatchEligible,
} from "../domain/transitions";
import { appendProvisioningAudit } from "./audit";
import {
  provisioningAssignments,
  provisioningEvents,
  provisioningOffers,
  provisioningOperations,
  provisioningOrders,
  provisioningOutbox,
  provisioningRequests,
  provisioningReservations,
  provisioningUnits,
} from "./schema";

type Db = AppDb;
type DbTx = AppTx;
type JsonRecord = Record<string, unknown>;

export function createDrizzleProvisioningRepository(
  db: Db = getDb(),
): ProvisioningRepository {
  return {
    async getOffer({ offerId }) {
      const [row] = await db
        .select()
        .from(provisioningOffers)
        .where(eq(provisioningOffers.id, offerId))
        .limit(1);
      return row ? mapOffer(row) : null;
    },

    async hasAvailableUnit({ platform }) {
      const [row] = await db
        .select({ id: provisioningUnits.id })
        .from(provisioningUnits)
        .where(
          and(
            eq(provisioningUnits.platform, platform),
            eq(provisioningUnits.state, "available"),
          ),
        )
        .limit(1);
      return Boolean(row);
    },

    async synchronizeSupplierOffers({ supplierId, offers }) {
      return db.transaction(async (tx) => {
        const result: ProvisioningOffer[] = [];
        for (const offer of offers) {
          const [row] = await tx
            .insert(provisioningOffers)
            .values({
              supplierId,
              externalOfferId: offer.externalOfferId,
              platform: offer.platform,
              version: offer.version,
              attributes: offer.attributes,
              priceMinor: offer.priceMinor,
              currency: offer.currency,
              availableCount: offer.availableCount,
              verifiedAt: new Date(offer.verifiedAt),
              validUntil: new Date(offer.validUntil),
              sourceEvidenceRef: offer.sourceEvidenceRef,
              availabilityMode: offer.availability,
              active: true,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: [
                provisioningOffers.supplierId,
                provisioningOffers.externalOfferId,
              ],
              set: {
                platform: offer.platform,
                version: offer.version,
                attributes: offer.attributes,
                priceMinor: offer.priceMinor,
                currency: offer.currency,
                availableCount: offer.availableCount,
                verifiedAt: new Date(offer.verifiedAt),
                validUntil: new Date(offer.validUntil),
                sourceEvidenceRef: offer.sourceEvidenceRef,
                availabilityMode: offer.availability,
                active: true,
                updatedAt: new Date(),
              },
            })
            .returning();
          if (row) result.push(mapOffer(row));
        }
        return result;
      });
    },

    async listOffers({ transaction, supplierId, platform, limit, cursor }) {
      const client = transaction ? (transaction as DbTx) : db;
      const conditions = [
        eq(provisioningOffers.active, true),
        gt(provisioningOffers.validUntil, new Date()),
      ];
      if (supplierId)
        conditions.push(eq(provisioningOffers.supplierId, supplierId));
      if (platform) conditions.push(eq(provisioningOffers.platform, platform));
      if (cursor) conditions.push(lt(provisioningOffers.id, cursor));
      const rows = await client
        .select()
        .from(provisioningOffers)
        .where(and(...conditions))
        .orderBy(desc(provisioningOffers.id))
        .limit(limit + 1);
      return page(
        rows.slice(0, limit).map(mapOffer),
        rows.length > limit ? (rows[limit - 1]?.id ?? null) : null,
      );
    },

    async listOrders(input) {
      const { workspaceId, limit, cursor } = input;
      const client = input.transaction ? (input.transaction as DbTx) : db;
      const conditions = [eq(provisioningOrders.workspaceId, workspaceId)];
      if (cursor) conditions.push(lt(provisioningOrders.id, cursor));
      const rows = await client
        .select()
        .from(provisioningOrders)
        .where(and(...conditions))
        .orderBy(desc(provisioningOrders.id))
        .limit(limit + 1);
      return page(
        rows.slice(0, limit).map(mapOrder),
        rows.length > limit ? (rows[limit - 1]?.id ?? null) : null,
      );
    },

    async listAssignments(input) {
      const { workspaceId, limit, cursor } = input;
      const client = input.transaction ? (input.transaction as DbTx) : db;
      const conditions = [eq(provisioningAssignments.workspaceId, workspaceId)];
      if (cursor) conditions.push(lt(provisioningAssignments.id, cursor));
      const rows = await client
        .select({
          assignment: provisioningAssignments,
          order: provisioningOrders,
          unit: provisioningUnits,
        })
        .from(provisioningAssignments)
        .innerJoin(
          provisioningOrders,
          and(
            eq(provisioningAssignments.orderId, provisioningOrders.id),
            eq(
              provisioningAssignments.workspaceId,
              provisioningOrders.workspaceId,
            ),
          ),
        )
        .innerJoin(
          provisioningUnits,
          eq(provisioningAssignments.unitId, provisioningUnits.id),
        )
        .where(and(...conditions))
        .orderBy(desc(provisioningAssignments.id))
        .limit(limit + 1);
      return page(
        rows.slice(0, limit).map(({ assignment, unit }) => ({
          id: assignment.id,
          orderId: assignment.orderId,
          unitId: assignment.unitId,
          platform: unit.platform,
          state: assignment.releasedAt === null ? "active" : "released",
          version: assignment.version,
          createdAt: assignment.activatedAt.toISOString(),
          releasedAt: assignment.releasedAt?.toISOString() ?? null,
        })),
        rows.length > limit ? (rows[limit - 1]?.assignment.id ?? null) : null,
      );
    },

    async getOrder(input) {
      const { workspaceId, orderId } = input;
      const client = input.transaction ? (input.transaction as DbTx) : db;
      const [row] = await client
        .select()
        .from(provisioningOrders)
        .where(
          and(
            eq(provisioningOrders.workspaceId, workspaceId),
            eq(provisioningOrders.id, orderId),
          ),
        )
        .limit(1);
      return row ? mapOrder(row) : null;
    },

    async createOrder(input) {
      return inWorkspaceTransaction(input.transaction, async (tx) => {
        const orderId = input.orderId;
        const [claimed] = await tx
          .insert(provisioningRequests)
          .values({
            workspaceId: input.actor.workspaceId,
            actorId: input.actor.actorId,
            action: "create_order",
            clientKey: input.idempotencyKey,
            inputHash: input.requestHash,
            resourceId: orderId,
            status: "started",
          })
          .onConflictDoNothing()
          .returning({ id: provisioningRequests.id });

        if (!claimed) {
          const [existing] = await tx
            .select()
            .from(provisioningRequests)
            .where(
              and(
                eq(provisioningRequests.workspaceId, input.actor.workspaceId),
                eq(provisioningRequests.actorId, input.actor.actorId),
                eq(provisioningRequests.action, "create_order"),
                eq(provisioningRequests.clientKey, input.idempotencyKey),
              ),
            )
            .limit(1);
          if (!existing || existing.inputHash !== input.requestHash)
            throw conflict(
              "This idempotency key was already used for a different request",
            );
          if (
            !existing.resourceId ||
            existing.resourceId !== input.orderId ||
            existing.status !== "completed" ||
            !existing.result ||
            (existing.result as JsonRecord).orderId !== input.orderId
          )
            throw conflict(
              "The original order request is still being reconciled",
            );
          const [existingOrder] = await tx
            .select()
            .from(provisioningOrders)
            .where(
              and(
                eq(provisioningOrders.id, existing.resourceId),
                eq(provisioningOrders.workspaceId, input.actor.workspaceId),
              ),
            )
            .limit(1);
          if (!existingOrder)
            throw conflict(
              "The original order request is still being reconciled",
            );
          return { order: mapOrder(existingOrder), replayed: true };
        }

        // Exact replay is deliberately above every mutable admission dependency. The caller's
        // workspace fence still runs first, while supplier/Billing outages cannot turn a saved
        // result into a second order or prevent its owner from reading it.
        if (!input.supplierReady())
          throw new ProvisioningError(
            "provider_unavailable",
            "Supplier integration is not configured.",
            503,
          );
        if (!input.purchaseAdmission.supportsAtomicIntent)
          throw new ProvisioningError(
            "billing_unavailable",
            "Atomic purchase intent admission is not configured.",
            503,
          );
        const supplierPolicy =
          await input.purchaseAdmission.resolveSupplierPolicyOnAppTx(
            tx,
            input.supplierId,
          );
        if (!supplierPolicy.policyVersion || !supplierPolicy.reason)
          throw new ProvisioningError(
            "provider_unavailable",
            "Approved supplier policy is unavailable.",
            503,
          );
        if (supplierPolicy.decision === "denied")
          throw new ProvisioningError(
            "provider_unavailable",
            "This supplier is not approved for purchase admission.",
            503,
          );
        if (supplierPolicy.decision !== "allowed")
          throw new ProvisioningError(
            "provider_unavailable",
            "Approved supplier policy is unavailable.",
            503,
          );
        const entitlement =
          await input.purchaseAdmission.resolveEntitlementOnAppTx(tx, {
            workspaceId: input.actor.workspaceId,
            actorId: input.actor.actorId,
          });
        if (!entitlement.policyVersion || !entitlement.reason)
          throw new ProvisioningError(
            "billing_unavailable",
            "Purchase entitlement policy is unavailable.",
            503,
          );
        if (entitlement.decision === "denied")
          throw new ProvisioningError(
            "entitlement_denied",
            "This workspace is not eligible for purchase admission.",
            403,
          );
        if (entitlement.decision !== "allowed")
          throw new ProvisioningError(
            "billing_unavailable",
            "Purchase entitlement policy is unavailable.",
            503,
          );
        const currencyDecision =
          await input.purchaseAdmission.resolveCurrencyOnAppTx(
            tx,
            input.currency,
          );
        if (!currencyDecision.policyVersion || !currencyDecision.reason)
          throw new ProvisioningError(
            "billing_unavailable",
            "Supported purchase currency policy is unavailable.",
            503,
          );
        if (currencyDecision.decision === "denied")
          throw new ProvisioningError(
            "entitlement_denied",
            "This currency is not supported for purchase admission.",
            403,
          );
        if (currencyDecision.decision !== "allowed")
          throw new ProvisioningError(
            "billing_unavailable",
            "Supported purchase currency policy is unavailable.",
            503,
          );

        const [offer] = await tx
          .select()
          .from(provisioningOffers)
          .where(
            and(
              eq(provisioningOffers.id, input.offerId),
              eq(provisioningOffers.supplierId, input.supplierId),
              eq(provisioningOffers.active, true),
              lte(provisioningOffers.verifiedAt, sql`now()`),
              gt(provisioningOffers.validUntil, sql`now()`),
            ),
          )
          .for("update")
          .limit(1);
        if (!offer) throw conflict("This offer is no longer available");
        if (
          offer.version !== input.offerVersion ||
          offer.priceMinor !== input.quotedPriceMinor ||
          offer.currency !== input.currency
        ) {
          throw conflict(
            "Offer price or version changed. Refresh the catalogue and try again.",
          );
        }
        if (!Number.isSafeInteger(offer.priceMinor) || offer.priceMinor <= 0)
          throw conflict("Purchase quote amount must be positive");

        const id = orderId;
        const [order] = await tx
          .insert(provisioningOrders)
          .values({
            id,
            workspaceId: input.actor.workspaceId,
            creatorActorId: input.actor.actorId,
            offerId: input.offerId,
            offerVersion: input.offerVersion,
            quotePriceMinor: input.quotedPriceMinor,
            currency: input.currency,
            quoteSnapshot: {
              supplierId: offer.supplierId,
              externalOfferId: offer.externalOfferId,
              availabilityMode: offer.availabilityMode,
              platform: offer.platform,
              attributes: offer.attributes,
              priceMinor: offer.priceMinor,
              currency: offer.currency,
              verifiedAt: offer.verifiedAt.toISOString(),
              validUntil: offer.validUntil.toISOString(),
              sourceEvidenceRef: offer.sourceEvidenceRef,
            },
            billingAuthorizationRef: null,
          })
          .returning();
        if (!order) throw new Error("Could not create provisioning order");

        if (offer.availabilityMode === "local") {
          const [unit] = await tx
            .select()
            .from(provisioningUnits)
            .where(
              and(
                eq(provisioningUnits.offerId, offer.id),
                eq(provisioningUnits.supplierId, offer.supplierId),
                eq(provisioningUnits.platform, offer.platform),
                eq(provisioningUnits.state, "available"),
              ),
            )
            .for("update", { skipLocked: true })
            .limit(1);
          if (!unit)
            throw conflict("No verified units are currently available");
          await tx
            .update(provisioningUnits)
            .set({
              state: "reserved",
              originWorkspaceId: input.actor.workspaceId,
              originOrderId: id,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(provisioningUnits.id, unit.id),
                eq(provisioningUnits.state, "available"),
              ),
            );
          await tx.insert(provisioningReservations).values({
            workspaceId: input.actor.workspaceId,
            orderId: id,
            unitId: unit.id,
            expiresAt: new Date(Date.now() + 15 * 60_000),
          });
        }

        const operationId = input.operationId;
        await tx.insert(provisioningOperations).values({
          workspaceId: input.actor.workspaceId,
          orderId: id,
          kind: "checkout",
          operationId: input.billingOperationId,
          providerNamespace: "purchase-payment",
          requestHash: input.requestHash,
          dispatchStatus: "queued",
        });
        await tx.insert(provisioningOutbox).values({
          workspaceId: input.actor.workspaceId,
          orderId: id,
          topic: "provisioning.payment.reserve",
          idempotencyKey: `payment-reserve:${input.billingOperationId}`,
          payload: {
            orderId: id,
            operationId: input.billingOperationId,
            nextOperationId: operationId,
          },
        });
        await appendProvisioningAudit({
          tx,
          workspaceId: input.actor.workspaceId,
          actorUserId: input.actor.actorId,
          action: "order.created",
          targetType: "provisioning_order",
          targetId: id,
        });
        await input.purchaseAdmission.reservePurchaseIntentOnAppTx({
          tx,
          actor: input.identityActor,
          binding: {
            operationId: input.billingOperationId,
            workspaceId: input.actor.workspaceId,
            orderId: id,
            amountMinor: String(input.quotedPriceMinor),
            currency: input.currency,
          },
          orderAuthority: createBillingPurchaseOrderAuthority(),
        });
        await tx
          .update(provisioningRequests)
          .set({
            status: "completed",
            result: { orderId: id },
            updatedAt: new Date(),
          })
          .where(eq(provisioningRequests.id, claimed.id));
        return { order: mapOrder(order), replayed: false };
      });
    },

    async requestCancellation(input) {
      return inWorkspaceTransaction(input.transaction, async (tx) => {
        const requestId = await claimRequest(tx, {
          actor: input.actor,
          action: "cancel_order",
          key: input.idempotencyKey,
          hash: input.requestHash,
        });
        if (requestId.replay) {
          const stored = requestId.result as {
            orderId: string;
            operationId: string;
            authorizationRef: string | null;
            dispatched: boolean;
          };
          const [order] = await tx
            .select()
            .from(provisioningOrders)
            .where(
              and(
                eq(provisioningOrders.id, stored.orderId),
                eq(provisioningOrders.workspaceId, input.actor.workspaceId),
              ),
            )
            .limit(1);
          if (!order) throw notFound();
          return { order: mapOrder(order), ...stored, replayed: true };
        }
        const [order] = await tx
          .select()
          .from(provisioningOrders)
          .where(
            and(
              eq(provisioningOrders.id, input.orderId),
              eq(provisioningOrders.workspaceId, input.actor.workspaceId),
            ),
          )
          .for("update")
          .limit(1);
        if (!order) throw notFound();
        if (
          order.cancelRequestedAt ||
          ["fulfilled", "cancelled", "rejected", "expired"].includes(
            order.fulfillment,
          )
        ) {
          throw conflict(
            "This order already has a terminal or pending cancellation state",
          );
        }
        if (order.version !== input.expectedVersion) throw conflict();
        const [submit] = await tx
          .select()
          .from(provisioningOperations)
          .where(
            and(
              eq(provisioningOperations.orderId, order.id),
              eq(provisioningOperations.kind, "submit"),
            ),
          )
          .limit(1);
        const dispatched = Boolean(
          submit &&
            ["dispatching", "unknown", "confirmed"].includes(
              submit.dispatchStatus,
            ),
        );
        const [checkout] = await tx
          .select()
          .from(provisioningOperations)
          .where(
            and(
              eq(provisioningOperations.orderId, order.id),
              eq(provisioningOperations.kind, "checkout"),
            ),
          )
          .limit(1);
        const now = new Date();
        const [updated] = await tx
          .update(provisioningOrders)
          .set({
            cancelRequestedAt: order.cancelRequestedAt ?? now,
            version: order.version + 1,
            updatedAt: now,
            ...(dispatched
              ? { recovery: "confirmation_pending" as const }
              : { fulfillment: "cancelled" as const }),
          })
          .where(
            and(
              eq(provisioningOrders.id, order.id),
              eq(provisioningOrders.version, input.expectedVersion),
            ),
          )
          .returning();
        if (!updated) throw conflict();
        if (!dispatched) {
          if (checkout?.dispatchStatus === "queued") {
            await tx
              .update(provisioningOperations)
              .set({ dispatchStatus: "failed", updatedAt: now })
              .where(eq(provisioningOperations.id, checkout.id));
          }
          if (submit?.dispatchStatus === "queued") {
            await tx
              .update(provisioningOperations)
              .set({ dispatchStatus: "failed", updatedAt: now })
              .where(eq(provisioningOperations.id, submit.id));
          }
          const [reservation] = await tx
            .select()
            .from(provisioningReservations)
            .where(
              and(
                eq(provisioningReservations.orderId, order.id),
                isNull(provisioningReservations.releasedAt),
              ),
            )
            .for("update")
            .limit(1);
          if (reservation) {
            await tx
              .update(provisioningReservations)
              .set({
                releasedAt: now,
                releaseEvidenceRef: "local_cancel_before_dispatch",
              })
              .where(eq(provisioningReservations.id, reservation.id));
            await tx
              .update(provisioningUnits)
              .set({
                state: "available",
                originWorkspaceId: null,
                originOrderId: null,
                updatedAt: now,
              })
              .where(
                and(
                  eq(provisioningUnits.id, reservation.unitId),
                  eq(provisioningUnits.state, "reserved"),
                ),
              );
          }
        }
        const operationId = input.operationId;
        if (dispatched) {
          const correlation = submit?.externalReference ?? submit?.operationId;
          await tx.insert(provisioningOperations).values({
            workspaceId: input.actor.workspaceId,
            orderId: order.id,
            kind: "cancel",
            operationId,
            providerNamespace: "supplier",
            requestHash: input.requestHash,
            externalReference: correlation ?? null,
            dispatchStatus: "queued",
          });
          await tx.insert(provisioningOutbox).values({
            workspaceId: input.actor.workspaceId,
            orderId: order.id,
            topic: "provisioning.supplier.cancel",
            idempotencyKey: `supplier-cancel:${operationId}`,
            payload: { orderId: order.id, operationId },
          });
        }
        const paymentReservationCouldExist = Boolean(
          checkout &&
            ["dispatching", "unknown", "confirmed"].includes(
              checkout.dispatchStatus,
            ),
        );
        if (
          !dispatched &&
          (order.billingAuthorizationRef || paymentReservationCouldExist)
        ) {
          const paymentCancelId = stableOperationId(
            `purchase-payment-cancel:${order.id}`,
          );
          await tx.insert(provisioningOperations).values({
            workspaceId: input.actor.workspaceId,
            orderId: order.id,
            kind: "refund",
            operationId: paymentCancelId,
            providerNamespace: "purchase-payment",
            requestHash: input.requestHash,
            dispatchStatus: "queued",
          });
          await tx.insert(provisioningOutbox).values({
            workspaceId: input.actor.workspaceId,
            orderId: order.id,
            topic: "provisioning.payment.cancel_or_refund",
            idempotencyKey: `payment-cancel:${paymentCancelId}`,
            payload: { orderId: order.id, operationId: paymentCancelId },
          });
        }
        await appendProvisioningAudit({
          tx,
          workspaceId: order.workspaceId,
          actorUserId: input.actor.actorId,
          action: "order.cancel_requested",
          targetType: "provisioning_order",
          targetId: order.id,
          metadata: { dispatched },
        });
        const result = {
          orderId: updated.id,
          operationId,
          authorizationRef: order.billingAuthorizationRef,
          dispatched,
        };
        await tx
          .update(provisioningRequests)
          .set({
            status: "completed",
            resourceId: order.id,
            result,
            updatedAt: now,
          })
          .where(eq(provisioningRequests.id, requestId.id));
        return {
          order: mapOrder(updated),
          operationId,
          authorizationRef: order.billingAuthorizationRef,
          dispatched,
          replayed: false,
        };
      });
    },

    async assign(input) {
      return inWorkspaceTransaction(input.transaction, async (tx) => {
        const requestId = await claimRequest(tx, {
          actor: input.actor,
          action: "assign_order",
          key: input.idempotencyKey,
          hash: input.requestHash,
        });
        if (requestId.replay) {
          const stored = requestId.result as { assignmentId: string };
          const [assignment] = await tx
            .select()
            .from(provisioningAssignments)
            .where(
              and(
                eq(provisioningAssignments.id, stored.assignmentId),
                eq(
                  provisioningAssignments.workspaceId,
                  input.actor.workspaceId,
                ),
              ),
            )
            .limit(1);
          if (!assignment) throw notFound();
          const [unit] = await tx
            .select()
            .from(provisioningUnits)
            .where(eq(provisioningUnits.id, assignment.unitId))
            .limit(1);
          if (!unit) throw notFound();
          return {
            assignment: mapAssignment(assignment, unit.platform),
            replayed: true,
          };
        }
        const [order] = await tx
          .select()
          .from(provisioningOrders)
          .where(
            and(
              eq(provisioningOrders.id, input.orderId),
              eq(provisioningOrders.workspaceId, input.actor.workspaceId),
            ),
          )
          .for("update")
          .limit(1);
        if (!order) throw notFound();
        if (order.version !== input.expectedVersion) throw conflict();
        if (
          order.fulfillment !== "fulfilled" ||
          order.payment !== "confirmed" ||
          order.recovery !== "clear"
        ) {
          throw conflict(
            "Only paid, fulfilled orders with a clear recovery state can be assigned",
          );
        }
        const [unit] = await tx
          .select()
          .from(provisioningUnits)
          .where(
            and(
              eq(provisioningUnits.originOrderId, order.id),
              eq(provisioningUnits.originWorkspaceId, order.workspaceId),
              eq(provisioningUnits.state, "delivered"),
              isNotNull(provisioningUnits.secretRef),
            ),
          )
          .for("update")
          .limit(1);
        if (!unit)
          throw conflict("No delivered unit is available for this order");
        const [assignment] = await tx
          .insert(provisioningAssignments)
          .values({
            workspaceId: order.workspaceId,
            orderId: order.id,
            unitId: unit.id,
            activatedByActorId: input.actor.actorId,
          })
          .returning();
        if (!assignment) throw new Error("Could not activate assignment");
        await tx
          .update(provisioningOrders)
          .set({ version: order.version + 1, updatedAt: new Date() })
          .where(eq(provisioningOrders.id, order.id));
        await appendProvisioningAudit({
          tx,
          workspaceId: order.workspaceId,
          actorUserId: input.actor.actorId,
          action: "assignment.activated",
          targetType: "provisioning_assignment",
          targetId: assignment.id,
        });
        await tx.insert(provisioningOutbox).values({
          workspaceId: order.workspaceId,
          orderId: order.id,
          topic: "publishing.assignment.eligibility_requested",
          idempotencyKey: `publishing-assignment-eligible:${assignment.id}:${assignment.version}`,
          payload: {
            eventId: crypto.randomUUID(),
            workspaceId: order.workspaceId,
            assignmentId: assignment.id,
            unitId: unit.id,
            platform: unit.platform,
            version: assignment.version,
          },
        });
        const result = { assignmentId: assignment.id };
        await tx
          .update(provisioningRequests)
          .set({
            status: "completed",
            resourceId: order.id,
            result,
            updatedAt: new Date(),
          })
          .where(eq(provisioningRequests.id, requestId.id));
        return {
          assignment: mapAssignment(assignment, unit.platform),
          replayed: false,
        };
      });
    },

    async release(input) {
      return inWorkspaceTransaction(input.transaction, async (tx) => {
        const requestId = await claimRequest(tx, {
          actor: input.actor,
          action: "release_assignment",
          key: input.idempotencyKey,
          hash: input.requestHash,
        });
        if (requestId.replay) {
          const stored = requestId.result as { assignmentId: string };
          const [assignment] = await tx
            .select()
            .from(provisioningAssignments)
            .where(
              and(
                eq(provisioningAssignments.id, stored.assignmentId),
                eq(
                  provisioningAssignments.workspaceId,
                  input.actor.workspaceId,
                ),
              ),
            )
            .limit(1);
          if (!assignment) throw notFound();
          const [unit] = await tx
            .select()
            .from(provisioningUnits)
            .where(eq(provisioningUnits.id, assignment.unitId))
            .limit(1);
          if (!unit) throw notFound();
          return {
            assignment: mapAssignment(assignment, unit.platform),
            replayed: true,
          };
        }
        const [assignment] = await tx
          .select()
          .from(provisioningAssignments)
          .where(
            and(
              eq(provisioningAssignments.id, input.assignmentId),
              eq(provisioningAssignments.workspaceId, input.actor.workspaceId),
            ),
          )
          .for("update")
          .limit(1);
        if (!assignment) throw notFound();
        if (
          assignment.version !== input.expectedVersion ||
          assignment.releasedAt
        )
          throw conflict();
        const now = new Date();
        const [updated] = await tx
          .update(provisioningAssignments)
          .set({
            releasedAt: now,
            releasedByActorId: input.actor.actorId,
            releaseReason: "owner_release",
            version: assignment.version + 1,
          })
          .where(
            and(
              eq(provisioningAssignments.id, assignment.id),
              eq(provisioningAssignments.version, input.expectedVersion),
            ),
          )
          .returning();
        if (!updated) throw conflict();
        const [unit] = await tx
          .select()
          .from(provisioningUnits)
          .where(eq(provisioningUnits.id, assignment.unitId))
          .limit(1);
        if (!unit) throw notFound();
        await appendProvisioningAudit({
          tx,
          workspaceId: assignment.workspaceId,
          actorUserId: input.actor.actorId,
          action: "assignment.released",
          targetType: "provisioning_assignment",
          targetId: assignment.id,
        });
        await tx.insert(provisioningOutbox).values({
          workspaceId: assignment.workspaceId,
          orderId: assignment.orderId,
          topic: "publishing.assignment.revoked",
          idempotencyKey: `publishing-assignment-revoked:${assignment.id}:${updated.version}`,
          payload: {
            eventId: crypto.randomUUID(),
            workspaceId: assignment.workspaceId,
            assignmentId: assignment.id,
            unitId: unit.id,
            version: updated.version,
          },
        });
        const result = { assignmentId: updated.id };
        await tx
          .update(provisioningRequests)
          .set({
            status: "completed",
            resourceId: assignment.orderId,
            result,
            updatedAt: now,
          })
          .where(eq(provisioningRequests.id, requestId.id));
        return {
          assignment: mapAssignment(updated, unit.platform),
          replayed: false,
        };
      });
    },
  };
}

export function createDrizzleProvisioningRunnerStore(
  db: Db,
  withWorkspaceMutation: <T>(
    job: { workspaceId: string; initiatorUserId: string },
    run: (tx: DbTx) => Promise<T>,
  ) => Promise<T>,
): ProvisioningRunnerStore {
  return {
    async claimNext({ workerId, leaseMilliseconds }) {
      const now = new Date();
      const candidates = await db
        .select()
        .from(provisioningOutbox)
        .where(
          and(
            or(
              eq(provisioningOutbox.status, "pending"),
              and(
                eq(provisioningOutbox.status, "leased"),
                lte(provisioningOutbox.leaseUntil, now),
              ),
            ),
            or(
              isNull(provisioningOutbox.nextAttemptAt),
              lte(provisioningOutbox.nextAttemptAt, now),
            ),
            isNotNull(provisioningOutbox.orderId),
            exists(
              db
                .select({ id: provisioningOrders.id })
                .from(provisioningOrders)
                .innerJoin(
                  identityWorkspaces,
                  and(
                    eq(identityWorkspaces.id, provisioningOutbox.workspaceId),
                    sql`${identityWorkspaces.ownerUserId}::text = ${provisioningOrders.creatorActorId}`,
                  ),
                )
                .innerJoin(
                  identityMemberships,
                  and(
                    eq(identityMemberships.workspaceId, identityWorkspaces.id),
                    sql`${identityMemberships.userId}::text = ${provisioningOrders.creatorActorId}`,
                  ),
                )
                .where(
                  and(
                    eq(provisioningOrders.id, provisioningOutbox.orderId),
                    eq(
                      provisioningOrders.workspaceId,
                      provisioningOutbox.workspaceId,
                    ),
                  ),
                ),
            ),
            exists(
              db
                .select({ id: provisioningOperations.id })
                .from(provisioningOperations)
                .innerJoin(
                  provisioningOrders,
                  and(
                    eq(provisioningOrders.id, provisioningOutbox.orderId),
                    eq(
                      provisioningOrders.workspaceId,
                      provisioningOutbox.workspaceId,
                    ),
                  ),
                )
                .where(
                  and(
                    eq(
                      provisioningOperations.workspaceId,
                      provisioningOrders.workspaceId,
                    ),
                    eq(provisioningOperations.orderId, provisioningOrders.id),
                    eq(provisioningOperations.generation, 1),
                    lt(provisioningOperations.fenceVersion, maxPostgresInteger),
                    lt(provisioningOperations.attempts, maxPostgresInteger),
                    lt(provisioningOutbox.attempts, maxPostgresInteger),
                    ordinaryCandidateRoutePredicate(),
                    ordinaryCandidatePayloadPredicate(
                      provisioningOutbox,
                      provisioningOrders.id,
                    ),
                    ordinaryMapPrerequisites(
                      provisioningOutbox,
                      provisioningOrders,
                      provisioningOperations,
                    ),
                  ),
                ),
            ),
          ),
        )
        .orderBy(asc(provisioningOutbox.createdAt))
        .limit(10);

      for (const candidate of candidates) {
        const payload = candidate.payload;
        const operationId = payloadOperationId(payload);
        const orderId = candidate.orderId;
        if (!orderId || !operationId || !isUuidText(candidate.workspaceId))
          continue;
        const [candidateOrder] = await db
          .select({ creatorActorId: provisioningOrders.creatorActorId })
          .from(provisioningOrders)
          .where(
            and(
              eq(provisioningOrders.id, orderId),
              eq(provisioningOrders.workspaceId, candidate.workspaceId),
            ),
          )
          .limit(1);
        if (!candidateOrder) continue;
        let claimed: ProvisioningJob | null;
        try {
          claimed = await withWorkspaceMutation(
            {
              workspaceId: candidate.workspaceId,
              initiatorUserId: candidateOrder.creatorActorId,
            },
            async (tx) => {
              const [order] = await tx
                .select()
                .from(provisioningOrders)
                .where(
                  and(
                    eq(provisioningOrders.id, orderId),
                    eq(provisioningOrders.workspaceId, candidate.workspaceId),
                    eq(
                      provisioningOrders.creatorActorId,
                      candidateOrder.creatorActorId,
                    ),
                  ),
                )
                .for("update")
                .limit(1);
              if (!order) return null;
              const [discoveredOutbox] = await tx
                .select()
                .from(provisioningOutbox)
                .where(
                  and(
                    eq(provisioningOutbox.id, candidate.id),
                    eq(provisioningOutbox.workspaceId, order.workspaceId),
                    eq(provisioningOutbox.orderId, order.id),
                  ),
                )
                .limit(1);
              if (
                !discoveredOutbox ||
                !sameOutboxIdentity(candidate, discoveredOutbox) ||
                payloadOperationId(discoveredOutbox.payload) !== operationId
              )
                return null;
              const [discoveredOperation] = await tx
                .select()
                .from(provisioningOperations)
                .where(
                  and(
                    eq(provisioningOperations.operationId, operationId),
                    eq(provisioningOperations.workspaceId, order.workspaceId),
                    eq(provisioningOperations.orderId, order.id),
                  ),
                )
                .limit(1);
              if (
                !discoveredOperation ||
                !isValidOrdinaryTuple(
                  discoveredOutbox,
                  order,
                  discoveredOperation,
                )
              )
                return null;
              const [operation] = await tx
                .select()
                .from(provisioningOperations)
                .where(
                  and(
                    eq(
                      provisioningOperations.operationId,
                      discoveredOperation.operationId,
                    ),
                    eq(provisioningOperations.workspaceId, order.workspaceId),
                    eq(provisioningOperations.orderId, order.id),
                    eq(provisioningOperations.kind, discoveredOperation.kind),
                    eq(
                      provisioningOperations.providerNamespace,
                      discoveredOperation.providerNamespace,
                    ),
                    eq(provisioningOperations.generation, 1),
                    ordinaryRoutePredicate(discoveredOutbox.topic),
                  ),
                )
                .for("update")
                .limit(1);
              const [outbox] = await tx
                .select()
                .from(provisioningOutbox)
                .where(
                  and(
                    eq(provisioningOutbox.id, discoveredOutbox.id),
                    eq(provisioningOutbox.workspaceId, order.workspaceId),
                    eq(provisioningOutbox.orderId, order.id),
                    eq(provisioningOutbox.eventId, discoveredOutbox.eventId),
                    eq(provisioningOutbox.topic, discoveredOutbox.topic),
                    ordinaryLockedPayloadPredicate(
                      provisioningOutbox,
                      order.id,
                      operationId,
                    ),
                  ),
                )
                .for("update", { skipLocked: true })
                .limit(1);
              if (
                !order ||
                !operation ||
                !outbox ||
                !sameOperationIdentity(discoveredOperation, operation) ||
                !sameOutboxIdentity(discoveredOutbox, outbox) ||
                !isValidOrdinaryTuple(outbox, order, operation, true) ||
                order.creatorActorId !== candidateOrder.creatorActorId ||
                (outbox.status !== "pending" &&
                  !(
                    outbox.status === "leased" &&
                    outbox.leaseUntil &&
                    outbox.leaseUntil <= now
                  )) ||
                (outbox.nextAttemptAt && outbox.nextAttemptAt > now)
              )
                return null;
              if (
                operation.leaseUntil &&
                operation.leaseUntil > now &&
                operation.leaseOwner !== workerId
              )
                return null;

              if (
                operation.dispatchStatus === "dispatching" &&
                operation.leaseUntil &&
                operation.leaseUntil <= now
              ) {
                await markOperationUnknown(
                  tx,
                  order,
                  operation,
                  outbox,
                  now,
                  "worker lease expired; outcome requires lookup",
                );
                return null;
              }
              if (operation.dispatchStatus === "failed") {
                await tx
                  .update(provisioningOutbox)
                  .set({
                    status: "dead_letter",
                    deliveredAt: now,
                    leaseOwner: null,
                    leaseUntil: null,
                  })
                  .where(eq(provisioningOutbox.id, outbox.id));
                return null;
              }
              if (
                operation.dispatchStatus === "confirmed" &&
                outbox.topic !== "provisioning.supplier.lookup"
              ) {
                await finishOutbox(tx, outbox.id);
                return null;
              }
              if (
                ["unknown", "dispatching"].includes(operation.dispatchStatus) &&
                outbox.topic.includes("supplier.submit")
              ) {
                await tx
                  .update(provisioningOutbox)
                  .set({
                    topic: "provisioning.supplier.lookup",
                    status: "pending",
                    nextAttemptAt: new Date(
                      now.getTime() + retryDelay(operation.attempts),
                    ),
                    leaseOwner: null,
                    leaseUntil: null,
                  })
                  .where(eq(provisioningOutbox.id, outbox.id));
                return null;
              }

              const isLookup = outbox.topic === "provisioning.supplier.lookup";
              if (
                operation.dispatchStatus !== "queued" &&
                operation.dispatchStatus !== "unknown" &&
                !(isLookup && operation.dispatchStatus === "confirmed")
              )
                return null;
              if (
                order.cancelRequestedAt &&
                outbox.topic.includes("supplier.submit")
              ) {
                await tx
                  .update(provisioningOperations)
                  .set({ dispatchStatus: "failed", updatedAt: now })
                  .where(eq(provisioningOperations.id, operation.id));
                await tx
                  .update(provisioningOutbox)
                  .set({ status: "delivered", deliveredAt: now })
                  .where(eq(provisioningOutbox.id, outbox.id));
                return null;
              }
              if (
                outbox.topic.includes("supplier.submit") &&
                (!order.billingAuthorizationRef ||
                  !order.billingAuthorizationExpiresAt ||
                  order.billingAuthorizationExpiresAt <= now ||
                  order.fulfillment !== "pending" ||
                  order.recovery !== "clear")
              ) {
                await tx
                  .update(provisioningOrders)
                  .set({ recovery: "reconciliation_required", updatedAt: now })
                  .where(eq(provisioningOrders.id, order.id));
                await tx
                  .update(provisioningOutbox)
                  .set({ status: "dead_letter", deliveredAt: now })
                  .where(eq(provisioningOutbox.id, outbox.id));
                if (
                  order.billingAuthorizationRef &&
                  order.billingAuthorizationExpiresAt &&
                  order.billingAuthorizationExpiresAt <= now
                )
                  await queuePaymentCancellation(
                    tx,
                    order,
                    order.billingAuthorizationRef,
                  );
                return null;
              }
              if (outbox.topic.includes("supplier.submit")) {
                let reservationValid = true;
                const quoteAvailability = order.quoteSnapshot.availabilityMode;
                if (quoteAvailability === "local") {
                  const [reservation] = await tx
                    .select()
                    .from(provisioningReservations)
                    .where(
                      and(
                        eq(provisioningReservations.orderId, order.id),
                        eq(
                          provisioningReservations.workspaceId,
                          order.workspaceId,
                        ),
                        isNull(provisioningReservations.releasedAt),
                        gt(provisioningReservations.expiresAt, now),
                      ),
                    )
                    .for("update")
                    .limit(1);
                  reservationValid = Boolean(reservation);
                } else if (quoteAvailability !== "indicative") {
                  reservationValid = false;
                }
                try {
                  assertDispatchEligible({
                    order: mapOrder(order),
                    operationStatus: operation.dispatchStatus,
                    hasBillingAuthorization: Boolean(
                      order.billingAuthorizationRef,
                    ),
                    reservationValid,
                  });
                } catch {
                  await tx
                    .update(provisioningOrders)
                    .set({
                      recovery: "reconciliation_required",
                      updatedAt: now,
                    })
                    .where(eq(provisioningOrders.id, order.id));
                  await tx
                    .update(provisioningOperations)
                    .set({ dispatchStatus: "failed", updatedAt: now })
                    .where(eq(provisioningOperations.id, operation.id));
                  await tx
                    .update(provisioningOutbox)
                    .set({ status: "dead_letter", deliveredAt: now })
                    .where(eq(provisioningOutbox.id, outbox.id));
                  return null;
                }
              }
              if (
                outbox.topic.includes("payment.reserve") &&
                (order.cancelRequestedAt || order.fulfillment !== "pending")
              ) {
                await tx
                  .update(provisioningOperations)
                  .set({ dispatchStatus: "failed", updatedAt: now })
                  .where(eq(provisioningOperations.id, operation.id));
                await tx
                  .update(provisioningOutbox)
                  .set({ status: "delivered", deliveredAt: now })
                  .where(eq(provisioningOutbox.id, outbox.id));
                return null;
              }
              if (outbox.topic === "provisioning.payment.capture") {
                const [deliveredUnit] = await tx
                  .select({ id: provisioningUnits.id })
                  .from(provisioningUnits)
                  .where(
                    and(
                      eq(provisioningUnits.originOrderId, order.id),
                      eq(provisioningUnits.state, "delivered"),
                    ),
                  )
                  .limit(1);
                if (
                  order.fulfillment !== "fulfilled" ||
                  order.recovery !== "clear" ||
                  !deliveredUnit ||
                  !order.billingAuthorizationExpiresAt ||
                  order.billingAuthorizationExpiresAt <= now
                ) {
                  await tx
                    .update(provisioningOrders)
                    .set({
                      recovery: "reconciliation_required",
                      version: order.version + 1,
                      updatedAt: now,
                    })
                    .where(eq(provisioningOrders.id, order.id));
                  await tx
                    .update(provisioningOperations)
                    .set({ dispatchStatus: "failed", updatedAt: now })
                    .where(eq(provisioningOperations.id, operation.id));
                  await tx
                    .update(provisioningOutbox)
                    .set({ status: "dead_letter", deliveredAt: now })
                    .where(eq(provisioningOutbox.id, outbox.id));
                  return null;
                }
              }

              const leaseUntil = new Date(now.getTime() + leaseMilliseconds);
              const fenceVersion = operation.fenceVersion + 1;
              await tx
                .update(provisioningOperations)
                .set({
                  dispatchStatus: "dispatching",
                  leaseOwner: workerId,
                  leaseUntil,
                  fenceVersion,
                  attempts: operation.attempts + 1,
                  updatedAt: now,
                })
                .where(eq(provisioningOperations.id, operation.id));
              await tx
                .update(provisioningOutbox)
                .set({
                  status: "leased",
                  leaseOwner: workerId,
                  leaseUntil,
                  attempts: outbox.attempts + 1,
                })
                .where(eq(provisioningOutbox.id, outbox.id));
              const job = mapJob(
                outbox,
                order,
                operation,
                workerId,
                fenceVersion,
              );
              if (!job) {
                await tx
                  .update(provisioningOperations)
                  .set({
                    dispatchStatus: "failed",
                    leaseOwner: null,
                    leaseUntil: null,
                    updatedAt: now,
                  })
                  .where(eq(provisioningOperations.id, operation.id));
                await tx
                  .update(provisioningOutbox)
                  .set({
                    status: "dead_letter",
                    deliveredAt: now,
                    leaseOwner: null,
                    leaseUntil: null,
                  })
                  .where(eq(provisioningOutbox.id, outbox.id));
                return null;
              }
              return job;
            },
          );
        } catch (error) {
          if (isServiceWorkspaceAccessError(error)) continue;
          throw error;
        }
        if (claimed) return claimed;
      }
      return null;
    },

    async recordPaymentReservation(job, result) {
      await withWorkspaceMutation(job, async (tx) => {
        const { order, operation, outbox } = await lockJob(tx, job, [
          "payment.reserve",
          "payment.lookup",
        ]);
        await tx
          .update(provisioningOperations)
          .set({
            dispatchStatus: "confirmed",
            evidenceRef: result.evidenceRef,
            externalReference: result.authorizationRef,
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(provisioningOperations.id, operation.id));
        await tx
          .update(provisioningOrders)
          .set({
            billingAuthorizationRef: result.authorizationRef,
            billingAuthorizationExpiresAt: new Date(result.expiresAt),
            recovery: "clear",
            version: order.version + 1,
            updatedAt: new Date(),
          })
          .where(eq(provisioningOrders.id, order.id));
        await finishOutbox(tx, outbox.id);
        if (
          order.cancelRequestedAt ||
          ["cancelled", "expired", "rejected"].includes(order.fulfillment)
        ) {
          await queuePaymentCancellation(tx, order, result.authorizationRef);
          return;
        }
        const nextOperationId =
          typeof outbox.payload.nextOperationId === "string"
            ? outbox.payload.nextOperationId
            : null;
        const [offer] = await tx
          .select()
          .from(provisioningOffers)
          .where(eq(provisioningOffers.id, order.offerId))
          .limit(1);
        if (!nextOperationId || !offer) {
          await tx
            .update(provisioningOrders)
            .set({ recovery: "reconciliation_required", updatedAt: new Date() })
            .where(eq(provisioningOrders.id, order.id));
          return;
        }
        await tx
          .insert(provisioningOperations)
          .values({
            workspaceId: order.workspaceId,
            orderId: order.id,
            kind: "submit",
            operationId: nextOperationId,
            providerNamespace: "supplier",
            requestHash: operation.requestHash,
            dispatchStatus: "queued",
          })
          .onConflictDoNothing();
        await insertOutbox(tx, {
          workspaceId: order.workspaceId,
          orderId: order.id,
          topic: "provisioning.supplier.submit",
          idempotencyKey: `supplier-submit:${nextOperationId}`,
          payload: { operationId: nextOperationId },
        });
      });
    },

    async recordPaymentPending(job, evidenceRef) {
      await withWorkspaceMutation(job, async (tx) => {
        const { order, operation, outbox } = await lockJob(tx, job, [
          "payment.reserve",
          "payment.lookup",
        ]);
        await tx
          .update(provisioningOperations)
          .set({
            dispatchStatus: "confirmed",
            evidenceRef,
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(provisioningOperations.id, operation.id));
        // A pending Billing checkout is a committed intent, not an unknown authorization. Keep
        // the order truthful while retaining this same operation for bounded read-only lookup.
        await tx
          .update(provisioningOrders)
          .set({
            payment: "pending",
            recovery:
              outbox.attempts >= 12
                ? "reconciliation_required"
                : "confirmation_pending",
            updatedAt: new Date(),
          })
          .where(eq(provisioningOrders.id, order.id));
        const exhausted = outbox.attempts >= 12;
        await tx
          .update(provisioningOperations)
          .set({
            dispatchStatus: exhausted ? "unknown" : "queued",
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(provisioningOperations.id, operation.id));
        await tx
          .update(provisioningOutbox)
          .set({
            topic: "provisioning.payment.lookup",
            status: exhausted ? "dead_letter" : "pending",
            deliveredAt: exhausted ? new Date() : null,
            nextAttemptAt: exhausted
              ? null
              : new Date(Date.now() + retryDelay(outbox.attempts)),
            leaseOwner: null,
            leaseUntil: null,
            payload: {
              ...outbox.payload,
              reconciliationReason: exhausted
                ? "billing_checkout_pending_attempt_limit"
                : "billing_checkout_pending",
            },
          })
          .where(eq(provisioningOutbox.id, outbox.id));
        await appendProvisioningAudit({
          tx,
          workspaceId: order.workspaceId,
          actorUserId: null,
          action: "payment.checkout_pending",
          targetType: "provisioning_order",
          targetId: order.id,
        });
      });
    },

    async recordPaymentCancellation(job, result) {
      assertJobFamily(job, [
        "payment.cancel_or_refund",
        "payment.cancel_lookup",
      ]);
      if (result.status === "unknown") {
        await this.markUnknown(job, "payment_response");
        return;
      }
      await withWorkspaceMutation(job, async (tx) => {
        const { order, operation, outbox } = await lockJob(tx, job, [
          "payment.cancel_or_refund",
          "payment.cancel_lookup",
        ]);
        await tx
          .update(provisioningOperations)
          .set({
            dispatchStatus: "confirmed",
            evidenceRef: result.evidenceRef ?? null,
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(provisioningOperations.id, operation.id));
        await tx
          .update(provisioningOrders)
          .set({
            payment: result.paymentState,
            recovery:
              order.fulfillment === "fulfilled"
                ? "reconciliation_required"
                : "clear",
            version: order.version + 1,
            updatedAt: new Date(),
          })
          .where(eq(provisioningOrders.id, order.id));
        if (result.paymentState === "refunded") {
          const assignments = await tx
            .select()
            .from(provisioningAssignments)
            .where(
              and(
                eq(provisioningAssignments.orderId, order.id),
                isNull(provisioningAssignments.releasedAt),
              ),
            )
            .for("update");
          for (const assignment of assignments) {
            const nextVersion = assignment.version + 1;
            await tx
              .update(provisioningAssignments)
              .set({
                releasedAt: new Date(),
                releaseReason: "purchase_refunded",
                version: nextVersion,
              })
              .where(eq(provisioningAssignments.id, assignment.id));
            await tx
              .update(provisioningUnits)
              .set({ state: "quarantined", updatedAt: new Date() })
              .where(eq(provisioningUnits.id, assignment.unitId));
            await insertOutbox(tx, {
              workspaceId: order.workspaceId,
              orderId: order.id,
              topic: "publishing.assignment.revoked",
              idempotencyKey: `publishing-assignment-refund-revoked:${assignment.id}:${nextVersion}`,
              payload: {
                eventId: crypto.randomUUID(),
                workspaceId: order.workspaceId,
                assignmentId: assignment.id,
                unitId: assignment.unitId,
                version: nextVersion,
                reason: "purchase_refunded",
              },
            });
          }
          await tx
            .update(provisioningUnits)
            .set({ state: "quarantined", updatedAt: new Date() })
            .where(
              and(
                eq(provisioningUnits.originOrderId, order.id),
                eq(provisioningUnits.state, "delivered"),
              ),
            );
        }
        await finishOutbox(tx, outbox.id);
        await appendProvisioningAudit({
          tx,
          workspaceId: order.workspaceId,
          actorUserId: null,
          action: "payment.cancellation_confirmed",
          targetType: "provisioning_order",
          targetId: order.id,
          metadata: { outcome: result.paymentState },
        });
      });
    },

    async recordPaymentCapture(job, result) {
      await withWorkspaceMutation(job, async (tx) => {
        const { order, operation, outbox } = await lockJob(tx, job, [
          "payment.capture",
        ]);
        if (result.status === "unknown") {
          await markOperationUnknown(
            tx,
            order,
            operation,
            outbox,
            new Date(),
            "payment capture outcome unknown",
          );
          return;
        }
        if (!result.evidenceRef) {
          await markOperationUnknown(
            tx,
            order,
            operation,
            outbox,
            new Date(),
            "payment capture omitted evidence reference",
          );
          return;
        }
        const recovery =
          order.recovery === "reconciliation_required"
            ? order.recovery
            : "clear";
        await tx
          .update(provisioningOperations)
          .set({
            dispatchStatus: "confirmed",
            evidenceRef: result.evidenceRef,
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(provisioningOperations.id, operation.id));
        await tx
          .update(provisioningOrders)
          .set({
            payment: "confirmed",
            recovery,
            version: order.version + 1,
            updatedAt: new Date(),
          })
          .where(eq(provisioningOrders.id, order.id));
        await finishOutbox(tx, outbox.id);
        await appendProvisioningAudit({
          tx,
          workspaceId: order.workspaceId,
          actorUserId: null,
          action: "payment.capture_confirmed",
          targetType: "provisioning_order",
          targetId: order.id,
        });
      });
    },

    async recordSupplierOutcome(job, result) {
      assertJobFamily(job, [
        "supplier.submit",
        "supplier.lookup",
        "supplier.cancel",
      ]);
      if (
        !isUuidText(result.operationId) ||
        result.operationId.toLowerCase() !== job.operationId.toLowerCase()
      )
        throw conflict("Provisioning job identity is no longer valid");
      await withWorkspaceMutation(job, async (tx) => {
        const { order, operation, outbox } = await lockJob(tx, job, [
          "supplier.submit",
          "supplier.lookup",
          "supplier.cancel",
        ]);
        if (
          result.operationId.toLowerCase() !==
          operation.operationId.toLowerCase()
        )
          throw conflict("Provisioning job identity is no longer valid");
        const safePayload = {
          operationId: result.operationId,
          status: result.status,
          externalReference: result.externalReference ?? null,
          evidenceRef: result.evidenceRef ?? null,
          sourceVersion: result.sourceVersion ?? null,
          unitId: result.unitId ?? null,
          platform: result.platform ?? null,
        };
        const payloadDigest = createHash("sha256")
          .update(JSON.stringify(safePayload))
          .digest("hex");
        const eventId =
          `${result.operationId}:${result.sourceVersion ?? result.status}`.slice(
            0,
            256,
          );
        const [existingEvent] = await tx
          .select()
          .from(provisioningEvents)
          .where(
            and(
              eq(provisioningEvents.providerNamespace, "supplier"),
              eq(provisioningEvents.eventId, eventId),
            ),
          )
          .limit(1);
        if (
          existingEvent &&
          (!existingEvent.operationId ||
            existingEvent.operationId.toLowerCase() !==
              operation.operationId.toLowerCase())
        )
          throw conflict("Supplier event identity is no longer valid");
        if (existingEvent && existingEvent.payloadDigest !== payloadDigest) {
          await tx
            .update(provisioningEvents)
            .set({
              processingStatus: "quarantined",
              processingReason: "event identity digest mismatch",
            })
            .where(eq(provisioningEvents.id, existingEvent.id));
          await tx
            .update(provisioningOrders)
            .set({
              recovery: "reconciliation_required",
              version: order.version + 1,
              updatedAt: new Date(),
            })
            .where(eq(provisioningOrders.id, order.id));
          await markOperationUnknown(
            tx,
            {
              ...order,
              recovery: "reconciliation_required",
              version: order.version + 1,
            },
            operation,
            outbox,
            new Date(),
            "supplier event identity conflict",
          );
          return;
        }
        if (existingEvent) {
          if (["pending", "accepted"].includes(result.status)) {
            await markOperationUnknown(
              tx,
              order,
              operation,
              outbox,
              new Date(),
              "Supplier repeated a nonterminal event; lookup will continue",
            );
          } else {
            await tx
              .update(provisioningOperations)
              .set({
                dispatchStatus: "confirmed",
                leaseOwner: null,
                leaseUntil: null,
                updatedAt: new Date(),
              })
              .where(eq(provisioningOperations.id, operation.id));
            await finishOutbox(tx, outbox.id);
          }
          return;
        }
        if (result.sourceVersion !== undefined) {
          const [latestVersion] = await tx
            .select()
            .from(provisioningEvents)
            .where(
              and(
                eq(provisioningEvents.providerNamespace, "supplier"),
                eq(provisioningEvents.operationId, operation.operationId),
                isNotNull(provisioningEvents.sourceVersion),
                ne(provisioningEvents.processingStatus, "quarantined"),
              ),
            )
            .orderBy(desc(provisioningEvents.receivedAt))
            .limit(1);
          const prior = latestVersion?.sourceVersion;
          if (prior !== null && prior !== undefined) {
            const decimalVersion = (value: string) =>
              /^\d+$/.test(value) ? BigInt(value) : null;
            const incomingNumber = decimalVersion(result.sourceVersion);
            const priorNumber = decimalVersion(prior);
            if (
              incomingNumber === null ||
              priorNumber === null ||
              incomingNumber <= priorNumber
            ) {
              const [insertedStaleEvent] = await tx
                .insert(provisioningEvents)
                .values({
                  providerNamespace: "supplier",
                  eventId,
                  payloadDigest,
                  sanitizedPayload: safePayload,
                  evidenceRef: result.evidenceRef ?? null,
                  operationId: operation.operationId,
                  sourceVersion: result.sourceVersion,
                  authenticationMetadata: {
                    transport: "https",
                    authentication: "supplier_api_bearer",
                  },
                  processingStatus: "quarantined",
                  processingReason:
                    "supplier source version is stale or not monotonic",
                })
                .onConflictDoNothing()
                .returning({ id: provisioningEvents.id });
              if (!insertedStaleEvent)
                throw conflict("Supplier event identity is no longer valid");
              await tx
                .update(provisioningOrders)
                .set({
                  recovery: "reconciliation_required",
                  version: order.version + 1,
                  updatedAt: new Date(),
                })
                .where(eq(provisioningOrders.id, order.id));
              await markOperationUnknown(
                tx,
                {
                  ...order,
                  recovery: "reconciliation_required",
                  version: order.version + 1,
                },
                operation,
                outbox,
                new Date(),
                "supplier source version is stale or not monotonic",
              );
              return;
            }
          }
        }
        let supplierEvidenceId: string | null = existingEvent
          ? (existingEvent as unknown as { id: string }).id
          : null;
        if (!existingEvent) {
          const [insertedEvent] = await tx
            .insert(provisioningEvents)
            .values({
              providerNamespace: "supplier",
              eventId,
              payloadDigest,
              sanitizedPayload: safePayload,
              evidenceRef: result.evidenceRef ?? null,
              operationId: operation.operationId,
              sourceVersion: result.sourceVersion ?? null,
              authenticationMetadata: {
                transport: "https",
                authentication: "supplier_api_bearer",
              },
              processingStatus:
                result.status === "pending"
                  ? "awaiting_prerequisite"
                  : "processed",
            })
            .returning({ id: provisioningEvents.id });
          supplierEvidenceId = insertedEvent?.id ?? null;
        }

        const current = mapOrder(order);
        const baseTransition = applySupplierOutcome(current, result.status, {
          hasBillingAuthorization: Boolean(order.billingAuthorizationRef),
        });
        const quotePlatform = order.quoteSnapshot.platform;
        const platformMismatch =
          result.status === "delivered" &&
          (!isPlatform(quotePlatform) ||
            !result.platform ||
            result.platform !== quotePlatform);
        const transition = platformMismatch
          ? {
              ...baseTransition,
              recovery: "reconciliation_required" as const,
              quarantineUnit: true,
              requestPaymentReconciliation: false,
            }
          : baseTransition;
        if (result.status === "pending") {
          await markOperationUnknown(
            tx,
            order,
            operation,
            outbox,
            new Date(),
            "Supplier has not confirmed a terminal result",
          );
          return;
        }
        const now = new Date();
        await tx
          .update(provisioningOperations)
          .set({
            dispatchStatus: "confirmed",
            externalReference:
              result.externalReference ?? operation.externalReference,
            evidenceRef: result.evidenceRef ?? operation.evidenceRef,
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: now,
          })
          .where(eq(provisioningOperations.id, operation.id));
        await tx
          .update(provisioningOrders)
          .set({
            fulfillment: transition.fulfillment,
            payment: transition.payment,
            recovery: transition.recovery,
            version: order.version + 1,
            updatedAt: now,
          })
          .where(eq(provisioningOrders.id, order.id));

        if (
          result.status === "delivered" &&
          result.unitId &&
          result.platform &&
          result.evidenceRef
        ) {
          const [reservation] = await tx
            .select()
            .from(provisioningReservations)
            .where(
              and(
                eq(provisioningReservations.orderId, order.id),
                eq(provisioningReservations.workspaceId, order.workspaceId),
                isNull(provisioningReservations.releasedAt),
              ),
            )
            .for("update")
            .limit(1);
          if (reservation) {
            const [reservedUnit] = await tx
              .select()
              .from(provisioningUnits)
              .where(eq(provisioningUnits.id, reservation.unitId))
              .for("update")
              .limit(1);
            const mismatch =
              platformMismatch ||
              !reservedUnit ||
              reservedUnit.externalUnitId !== result.unitId ||
              reservedUnit.platform !== result.platform;
            await tx
              .update(provisioningUnits)
              .set({
                state:
                  transition.quarantineUnit || mismatch
                    ? "quarantined"
                    : "delivered",
                updatedAt: now,
              })
              .where(eq(provisioningUnits.id, reservation.unitId));
            await tx
              .update(provisioningReservations)
              .set({ releasedAt: now, releaseEvidenceRef: result.evidenceRef })
              .where(eq(provisioningReservations.id, reservation.id));
            if (mismatch)
              await tx
                .update(provisioningOrders)
                .set({ recovery: "reconciliation_required", updatedAt: now })
                .where(eq(provisioningOrders.id, order.id));
          } else {
            const supplierId =
              typeof order.quoteSnapshot.supplierId === "string"
                ? order.quoteSnapshot.supplierId
                : null;
            const [createdUnit] = supplierId
              ? await tx
                  .insert(provisioningUnits)
                  .values({
                    supplierId,
                    externalUnitId: result.unitId,
                    offerId: order.offerId,
                    platform: result.platform,
                    state:
                      transition.quarantineUnit || platformMismatch
                        ? "quarantined"
                        : "delivered",
                    sourceEvidenceRef: result.evidenceRef,
                    originWorkspaceId: order.workspaceId,
                    originOrderId: order.id,
                  })
                  .onConflictDoNothing()
                  .returning({ id: provisioningUnits.id })
              : [];
            if (!createdUnit && supplierId) {
              const [existingUnit] = await tx
                .select()
                .from(provisioningUnits)
                .where(
                  and(
                    eq(provisioningUnits.supplierId, supplierId),
                    eq(provisioningUnits.externalUnitId, result.unitId),
                  ),
                )
                .for("update")
                .limit(1);
              if (existingUnit)
                await tx
                  .update(provisioningUnits)
                  .set({ state: "quarantined", updatedAt: now })
                  .where(eq(provisioningUnits.id, existingUnit.id));
              await tx
                .update(provisioningOrders)
                .set({ recovery: "reconciliation_required", updatedAt: now })
                .where(eq(provisioningOrders.id, order.id));
            }
          }
          if (
            transition.requestPaymentReconciliation &&
            order.billingAuthorizationRef &&
            result.evidenceRef
          ) {
            if (
              transition.fulfillment === "fulfilled" &&
              !transition.quarantineUnit &&
              !platformMismatch
            ) {
              if (supplierEvidenceId)
                await queuePaymentCapture(
                  tx,
                  order,
                  result.evidenceRef,
                  supplierEvidenceId,
                );
            } else {
              await queuePaymentCancellation(
                tx,
                order,
                order.billingAuthorizationRef,
              );
            }
          }
        }
        if (result.status === "accepted") {
          await markOperationUnknown(
            tx,
            {
              ...order,
              fulfillment: transition.fulfillment,
              recovery: transition.recovery,
              version: order.version + 1,
            },
            operation,
            outbox,
            now,
            "Supplier accepted the order; bounded lookup required for delivery confirmation",
          );
          return;
        }
        if (transition.releaseReservation)
          await releaseReservation(
            tx,
            order,
            result.evidenceRef ?? "supplier_definitive_noncommitment",
            now,
          );
        if (
          transition.requestPaymentReconciliation &&
          ["rejected", "cancelled"].includes(result.status) &&
          order.billingAuthorizationRef
        ) {
          await queuePaymentCancellation(
            tx,
            order,
            order.billingAuthorizationRef,
          );
        }
        await finishOutbox(tx, outbox.id);
        await appendProvisioningAudit({
          tx,
          workspaceId: order.workspaceId,
          actorUserId: null,
          action: "supplier.outcome",
          targetType: "provisioning_order",
          targetId: order.id,
          metadata: { outcome: result.status },
        });
      });
    },

    async markUnknown(job, reason) {
      await withWorkspaceMutation(job, async (tx) => {
        const { order, operation, outbox } = await lockJob(tx, job, [
          "payment.reserve",
          "payment.lookup",
          "payment.cancel_or_refund",
          "payment.cancel_lookup",
          "payment.capture",
          "supplier.submit",
          "supplier.lookup",
          "supplier.cancel",
        ]);
        await markOperationUnknown(
          tx,
          order,
          operation,
          outbox,
          new Date(),
          reason,
        );
      });
    },

    async markDefiniteFailure(job, reason) {
      if (job.kind !== "payment.reserve" && job.kind !== "payment.lookup") {
        assertJobIdentifiers(job);
        return;
      }
      await withWorkspaceMutation(job, async (tx) => {
        const { order, operation, outbox } = await lockJob(tx, job, [
          "payment.reserve",
          "payment.lookup",
        ]);
        await tx
          .update(provisioningOperations)
          .set({
            dispatchStatus: "failed",
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(provisioningOperations.id, operation.id));
        await tx
          .update(provisioningOrders)
          .set({
            fulfillment: "rejected",
            payment: "failed",
            recovery: "clear",
            version: order.version + 1,
            updatedAt: new Date(),
          })
          .where(eq(provisioningOrders.id, order.id));
        await releaseReservation(tx, order, reason, new Date());
        await finishOutbox(tx, outbox.id);
        await appendProvisioningAudit({
          tx,
          workspaceId: order.workspaceId,
          actorUserId: null,
          action: "payment.reservation_rejected",
          targetType: "provisioning_order",
          targetId: order.id,
        });
      });
    },
  };
}

async function claimRequest(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  input: {
    actor: ActorContext;
    action: string;
    key: string;
    hash: string;
  },
): Promise<{ id: string; replay: boolean; result?: JsonRecord | null }> {
  const [claimed] = await tx
    .insert(provisioningRequests)
    .values({
      workspaceId: input.actor.workspaceId,
      actorId: input.actor.actorId,
      action: input.action,
      clientKey: input.key,
      inputHash: input.hash,
      status: "started",
    })
    .onConflictDoNothing()
    .returning({ id: provisioningRequests.id });
  if (claimed) return { id: claimed.id, replay: false };
  const [existing] = await tx
    .select()
    .from(provisioningRequests)
    .where(
      and(
        eq(provisioningRequests.workspaceId, input.actor.workspaceId),
        eq(provisioningRequests.actorId, input.actor.actorId),
        eq(provisioningRequests.action, input.action),
        eq(provisioningRequests.clientKey, input.key),
      ),
    )
    .limit(1);
  if (!existing || existing.inputHash !== input.hash)
    throw conflict(
      "This idempotency key was already used for a different request",
    );
  if (existing.status !== "completed")
    throw conflict("The original request is still being reconciled");
  return {
    id: existing.id,
    replay: true,
    result: existing.result as JsonRecord | null,
  };
}

function inWorkspaceTransaction<T>(
  transaction: unknown,
  callback: (tx: DbTx) => Promise<T>,
): Promise<T> {
  if (!transaction)
    throw new Error("Workspace mutation transaction is required");
  return callback(transaction as DbTx);
}

type LockedJob = {
  order: typeof provisioningOrders.$inferSelect;
  operation: typeof provisioningOperations.$inferSelect;
  outbox: typeof provisioningOutbox.$inferSelect;
};

type OrdinaryTopic =
  | "provisioning.payment.reserve"
  | "provisioning.payment.lookup"
  | "provisioning.payment.cancel_or_refund"
  | "provisioning.payment.cancel_lookup"
  | "provisioning.payment.capture"
  | "provisioning.supplier.submit"
  | "provisioning.supplier.lookup"
  | "provisioning.supplier.cancel";

type OrdinaryRoute = {
  kinds: readonly string[];
  namespace: "purchase-payment" | "supplier";
};

const ordinaryRoutes: Record<OrdinaryTopic, OrdinaryRoute> = {
  "provisioning.payment.reserve": {
    kinds: ["checkout"],
    namespace: "purchase-payment",
  },
  "provisioning.payment.lookup": {
    kinds: ["checkout"],
    namespace: "purchase-payment",
  },
  "provisioning.payment.cancel_or_refund": {
    kinds: ["refund"],
    namespace: "purchase-payment",
  },
  "provisioning.payment.cancel_lookup": {
    kinds: ["refund"],
    namespace: "purchase-payment",
  },
  "provisioning.payment.capture": {
    kinds: ["handoff"],
    namespace: "purchase-payment",
  },
  "provisioning.supplier.submit": { kinds: ["submit"], namespace: "supplier" },
  "provisioning.supplier.lookup": {
    kinds: ["submit", "cancel"],
    namespace: "supplier",
  },
  "provisioning.supplier.cancel": { kinds: ["cancel"], namespace: "supplier" },
};

const uuidTextPattern =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const maxPostgresInteger = 2_147_483_647;

function isUuidText(value: unknown): value is string {
  return typeof value === "string" && new RegExp(uuidTextPattern).test(value);
}

function assertJobIdentifiers(job: ProvisioningJob): void {
  if (
    ![
      job.id,
      job.eventId,
      job.workspaceId,
      job.orderId,
      job.operationId,
      job.initiatorUserId,
    ].every(isUuidText) ||
    typeof job.leaseOwner !== "string" ||
    job.leaseOwner.length < 1 ||
    job.leaseOwner.length > 128 ||
    !Number.isSafeInteger(job.fenceVersion) ||
    job.fenceVersion < 1
  )
    throw conflict("Provisioning job identity is no longer valid");
}

function assertJobFamily(
  job: ProvisioningJob,
  allowed: readonly ProvisioningJob["kind"][],
): void {
  assertJobIdentifiers(job);
  if (!allowed.includes(job.kind))
    throw conflict("Provisioning job identity is no longer valid");
}

function ordinaryRoute(topic: string): OrdinaryRoute | null {
  return Object.hasOwn(ordinaryRoutes, topic)
    ? ordinaryRoutes[topic as OrdinaryTopic]
    : null;
}

function payloadOperationId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return null;
  const value = (payload as JsonRecord).operationId;
  return isUuidText(value) ? value : null;
}

function validNextOperationId(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return false;
  const value = (payload as JsonRecord).nextOperationId;
  return value === undefined || isUuidText(value);
}

function hasRequiredNextOperationId(
  outbox: typeof provisioningOutbox.$inferSelect,
  order: typeof provisioningOrders.$inferSelect,
): boolean {
  if (
    outbox.topic !== "provisioning.payment.reserve" &&
    outbox.topic !== "provisioning.payment.lookup"
  )
    return true;
  if (
    order.cancelRequestedAt ||
    ["cancelled", "expired", "rejected"].includes(order.fulfillment)
  )
    return true;
  return isUuidText(outbox.payload.nextOperationId);
}

function isValidOrdinaryTuple(
  outbox: typeof provisioningOutbox.$inferSelect,
  order: typeof provisioningOrders.$inferSelect,
  operation: typeof provisioningOperations.$inferSelect,
  requireIncrementable = false,
): boolean {
  const route = ordinaryRoute(outbox.topic);
  if (
    !route ||
    operation.generation !== 1 ||
    operation.workspaceId !== order.workspaceId ||
    operation.orderId !== order.id ||
    operation.providerNamespace !== route.namespace ||
    !route.kinds.includes(operation.kind) ||
    outbox.workspaceId !== order.workspaceId ||
    outbox.orderId !== order.id ||
    payloadOperationId(outbox.payload)?.toLowerCase() !==
      operation.operationId.toLowerCase() ||
    !validNextOperationId(outbox.payload) ||
    !hasRequiredNextOperationId(outbox, order)
  )
    return false;
  if (
    Object.hasOwn(outbox.payload, "orderId") &&
    (typeof outbox.payload.orderId !== "string" ||
      outbox.payload.orderId.toLowerCase() !== order.id.toLowerCase())
  )
    return false;
  if (
    requireIncrementable &&
    (operation.fenceVersion >= maxPostgresInteger ||
      operation.attempts >= maxPostgresInteger ||
      outbox.attempts >= maxPostgresInteger)
  )
    return false;
  if (outbox.topic === "provisioning.payment.capture")
    return Boolean(
      order.billingAuthorizationRef &&
        typeof outbox.payload.supplierEvidenceRef === "string" &&
        outbox.payload.supplierEvidenceRef.length > 0 &&
        typeof outbox.payload.supplierEvidenceId === "string" &&
        outbox.payload.supplierEvidenceId.length > 0,
    );
  if (outbox.topic === "provisioning.supplier.submit") {
    if (
      !order.quoteSnapshot ||
      typeof order.quoteSnapshot !== "object" ||
      Array.isArray(order.quoteSnapshot)
    )
      return false;
    return Boolean(
      order.billingAuthorizationRef &&
        typeof order.quoteSnapshot.externalOfferId === "string" &&
        order.quoteSnapshot.externalOfferId.length > 0 &&
        (order.quoteSnapshot.platform === "tiktok" ||
          order.quoteSnapshot.platform === "instagram"),
    );
  }
  if (outbox.topic === "provisioning.supplier.cancel")
    return (
      typeof operation.externalReference === "string" &&
      operation.externalReference.length > 0
    );
  return true;
}

function ordinaryRoutePredicate(topic: string) {
  const route = ordinaryRoute(topic);
  if (!route) return sql`false`;
  return and(
    eq(provisioningOperations.providerNamespace, route.namespace),
    inArray(provisioningOperations.kind, [...route.kinds]),
    eq(provisioningOperations.generation, 1),
  );
}

function ordinaryCandidatePayloadPredicate(
  outbox: typeof provisioningOutbox,
  orderId: typeof provisioningOrders.id,
) {
  return and(
    sql`jsonb_typeof(${outbox.payload}) = 'object'`,
    sql`jsonb_typeof(${outbox.payload}->'operationId') = 'string'`,
    sql`${provisioningOperations.operationId}::text = lower(${outbox.payload}->>'operationId')`,
    sql`(not (${outbox.payload} ? 'orderId') or (jsonb_typeof(${outbox.payload}->'orderId') = 'string' and lower(${outbox.payload}->>'orderId') = lower(${orderId}::text)))`,
    sql`(not (${outbox.payload} ? 'nextOperationId') or (jsonb_typeof(${outbox.payload}->'nextOperationId') = 'string' and ${outbox.payload}->>'nextOperationId' ~ ${uuidTextPattern}))`,
  );
}

function ordinaryLockedPayloadPredicate(
  outbox: typeof provisioningOutbox,
  orderId: string,
  operationId: string,
) {
  return and(
    sql`jsonb_typeof(${outbox.payload}) = 'object'`,
    sql`jsonb_typeof(${outbox.payload}->'operationId') = 'string'`,
    sql`lower(${outbox.payload}->>'operationId') = lower(${operationId})`,
    sql`(not (${outbox.payload} ? 'orderId') or (jsonb_typeof(${outbox.payload}->'orderId') = 'string' and lower(${outbox.payload}->>'orderId') = lower(${orderId}::text)))`,
  );
}

function ordinaryCandidateRoutePredicate() {
  return or(
    and(
      inArray(provisioningOutbox.topic, [
        "provisioning.payment.reserve",
        "provisioning.payment.lookup",
      ]),
      eq(provisioningOperations.kind, "checkout"),
      eq(provisioningOperations.providerNamespace, "purchase-payment"),
    ),
    and(
      inArray(provisioningOutbox.topic, [
        "provisioning.payment.cancel_or_refund",
        "provisioning.payment.cancel_lookup",
      ]),
      eq(provisioningOperations.kind, "refund"),
      eq(provisioningOperations.providerNamespace, "purchase-payment"),
    ),
    and(
      eq(provisioningOutbox.topic, "provisioning.payment.capture"),
      eq(provisioningOperations.kind, "handoff"),
      eq(provisioningOperations.providerNamespace, "purchase-payment"),
    ),
    and(
      eq(provisioningOutbox.topic, "provisioning.supplier.submit"),
      eq(provisioningOperations.kind, "submit"),
      eq(provisioningOperations.providerNamespace, "supplier"),
    ),
    and(
      eq(provisioningOutbox.topic, "provisioning.supplier.lookup"),
      inArray(provisioningOperations.kind, ["submit", "cancel"]),
      eq(provisioningOperations.providerNamespace, "supplier"),
    ),
    and(
      eq(provisioningOutbox.topic, "provisioning.supplier.cancel"),
      eq(provisioningOperations.kind, "cancel"),
      eq(provisioningOperations.providerNamespace, "supplier"),
    ),
  );
}

function ordinaryMapPrerequisites(
  outbox: typeof provisioningOutbox,
  order: typeof provisioningOrders,
  operation: typeof provisioningOperations,
) {
  return and(
    sql`(${outbox.topic} <> 'provisioning.payment.capture' or (${order.billingAuthorizationRef} is not null and length(${order.billingAuthorizationRef}) > 0 and jsonb_typeof(${outbox.payload}->'supplierEvidenceRef') = 'string' and length(${outbox.payload}->>'supplierEvidenceRef') > 0 and jsonb_typeof(${outbox.payload}->'supplierEvidenceId') = 'string' and length(${outbox.payload}->>'supplierEvidenceId') > 0))`,
    sql`(${outbox.topic} <> 'provisioning.supplier.submit' or (${order.billingAuthorizationRef} is not null and length(${order.billingAuthorizationRef}) > 0 and jsonb_typeof(${order.quoteSnapshot}->'externalOfferId') = 'string' and length(${order.quoteSnapshot}->>'externalOfferId') > 0 and jsonb_typeof(${order.quoteSnapshot}->'platform') = 'string' and ${order.quoteSnapshot}->>'platform' in ('tiktok', 'instagram')))`,
    sql`(${outbox.topic} <> 'provisioning.supplier.cancel' or (${operation.externalReference} is not null and length(${operation.externalReference}) > 0))`,
    sql`(${outbox.topic} not in ('provisioning.payment.reserve', 'provisioning.payment.lookup') or ${order.cancelRequestedAt} is not null or ${order.fulfillment} in ('cancelled', 'expired', 'rejected') or (jsonb_typeof(${outbox.payload}->'nextOperationId') = 'string' and ${outbox.payload}->>'nextOperationId' ~ ${uuidTextPattern}))`,
  );
}

function sameOutboxIdentity(
  left: typeof provisioningOutbox.$inferSelect,
  right: typeof provisioningOutbox.$inferSelect,
): boolean {
  const leftPayload =
    left.payload &&
    typeof left.payload === "object" &&
    !Array.isArray(left.payload)
      ? left.payload
      : null;
  const rightPayload =
    right.payload &&
    typeof right.payload === "object" &&
    !Array.isArray(right.payload)
      ? right.payload
      : null;
  return (
    left.id === right.id &&
    left.workspaceId === right.workspaceId &&
    left.orderId === right.orderId &&
    left.eventId === right.eventId &&
    left.topic === right.topic &&
    leftPayload !== null &&
    rightPayload !== null &&
    payloadOperationId(left.payload)?.toLowerCase() ===
      payloadOperationId(right.payload)?.toLowerCase() &&
    (leftPayload.orderId ?? null) === (rightPayload.orderId ?? null)
  );
}

function sameOperationIdentity(
  left: typeof provisioningOperations.$inferSelect,
  right: typeof provisioningOperations.$inferSelect,
): boolean {
  return (
    left.id === right.id &&
    left.operationId === right.operationId &&
    left.workspaceId === right.workspaceId &&
    left.orderId === right.orderId &&
    left.kind === right.kind &&
    left.providerNamespace === right.providerNamespace &&
    left.generation === right.generation
  );
}

function matchesFreshJob(
  job: ProvisioningJob,
  mapped: ProvisioningJob | null,
): boolean {
  if (!mapped || mapped.kind !== job.kind) return false;
  const baseKeys = new Set([
    "id",
    "eventId",
    "workspaceId",
    "orderId",
    "operationId",
    "initiatorUserId",
    "leaseOwner",
    "fenceVersion",
    "kind",
  ]);
  const expected = Object.entries(mapped).filter(([key]) => !baseKeys.has(key));
  const actual = Object.entries(job).filter(([key]) => !baseKeys.has(key));
  return (
    expected.length === actual.length &&
    expected.every(([key, value]) =>
      actual.some(
        ([actualKey, actualValue]) =>
          actualKey === key && actualValue === value,
      ),
    )
  );
}

async function lockJob(
  tx: DbTx,
  job: ProvisioningJob,
  allowedKinds: readonly ProvisioningJob["kind"][],
): Promise<LockedJob> {
  assertJobFamily(job, allowedKinds);
  const [order] = await tx
    .select()
    .from(provisioningOrders)
    .where(
      and(
        eq(provisioningOrders.id, job.orderId),
        eq(provisioningOrders.workspaceId, job.workspaceId),
        eq(provisioningOrders.creatorActorId, job.initiatorUserId),
      ),
    )
    .for("update")
    .limit(1);
  if (!order) throw conflict("Provisioning job identity is no longer valid");
  const [discoveredOutbox] = await tx
    .select()
    .from(provisioningOutbox)
    .where(
      and(
        eq(provisioningOutbox.id, job.id),
        eq(provisioningOutbox.workspaceId, order.workspaceId),
        eq(provisioningOutbox.orderId, order.id),
        eq(provisioningOutbox.eventId, job.eventId),
      ),
    )
    .limit(1);
  const [discoveredOperation] = await tx
    .select()
    .from(provisioningOperations)
    .where(
      and(
        eq(provisioningOperations.operationId, job.operationId),
        eq(provisioningOperations.workspaceId, order.workspaceId),
        eq(provisioningOperations.orderId, order.id),
      ),
    )
    .limit(1);
  if (
    !discoveredOutbox ||
    !discoveredOperation ||
    !isValidOrdinaryTuple(discoveredOutbox, order, discoveredOperation)
  )
    throw conflict("Provisioning job identity is no longer valid");
  const [operation] = await tx
    .select()
    .from(provisioningOperations)
    .where(
      and(
        eq(provisioningOperations.operationId, job.operationId),
        eq(provisioningOperations.workspaceId, order.workspaceId),
        eq(provisioningOperations.orderId, order.id),
        eq(provisioningOperations.kind, discoveredOperation.kind),
        eq(
          provisioningOperations.providerNamespace,
          discoveredOperation.providerNamespace,
        ),
        eq(provisioningOperations.generation, 1),
      ),
    )
    .for("update")
    .limit(1);
  const [outbox] = await tx
    .select()
    .from(provisioningOutbox)
    .where(
      and(
        eq(provisioningOutbox.id, job.id),
        eq(provisioningOutbox.workspaceId, order.workspaceId),
        eq(provisioningOutbox.orderId, order.id),
        eq(provisioningOutbox.eventId, job.eventId),
        eq(provisioningOutbox.topic, discoveredOutbox.topic),
        ordinaryLockedPayloadPredicate(
          provisioningOutbox,
          order.id,
          job.operationId,
        ),
      ),
    )
    .for("update")
    .limit(1);
  if (
    !operation ||
    !outbox ||
    !sameOperationIdentity(discoveredOperation, operation) ||
    !sameOutboxIdentity(discoveredOutbox, outbox) ||
    !isValidOrdinaryTuple(outbox, order, operation)
  )
    throw conflict("Provisioning job identity is no longer valid");
  if (
    outbox.status !== "leased" ||
    operation.dispatchStatus !== "dispatching" ||
    operation.leaseOwner !== job.leaseOwner ||
    operation.fenceVersion !== job.fenceVersion ||
    outbox.leaseOwner !== job.leaseOwner ||
    !matchesFreshJob(
      job,
      mapJob(outbox, order, operation, job.leaseOwner, job.fenceVersion),
    )
  ) {
    throw conflict("Provisioning job lease has been superseded");
  }
  return { order, operation, outbox };
}

function mapJob(
  outbox: typeof provisioningOutbox.$inferSelect,
  order: typeof provisioningOrders.$inferSelect,
  operation: typeof provisioningOperations.$inferSelect,
  leaseOwner: string,
  fenceVersion: number,
): ProvisioningJob | null {
  const payload = outbox.payload;
  const base = {
    id: outbox.id,
    eventId: outbox.eventId,
    workspaceId: order.workspaceId,
    orderId: order.id,
    operationId: operation.operationId,
    initiatorUserId: order.creatorActorId,
    leaseOwner,
    fenceVersion,
  };
  if (
    outbox.topic === "provisioning.payment.reserve" ||
    outbox.topic === "provisioning.payment.lookup"
  ) {
    const common = {
      ...base,
      amountMinor: order.quotePriceMinor,
      currency: order.currency,
    };
    return outbox.topic.endsWith("lookup")
      ? { ...common, kind: "payment.lookup" }
      : { ...common, kind: "payment.reserve" };
  }
  if (
    outbox.topic === "provisioning.payment.cancel_or_refund" ||
    outbox.topic === "provisioning.payment.cancel_lookup"
  ) {
    return {
      ...base,
      initiatorUserId: order.creatorActorId,
      kind: outbox.topic.endsWith("lookup")
        ? "payment.cancel_lookup"
        : "payment.cancel_or_refund",
      authorizationRef: order.billingAuthorizationRef,
    };
  }
  if (
    outbox.topic === "provisioning.payment.capture" ||
    outbox.topic === "provisioning.payment.capture_lookup"
  ) {
    const evidenceRef =
      typeof payload.supplierEvidenceRef === "string"
        ? payload.supplierEvidenceRef
        : "";
    const evidenceId =
      typeof payload.supplierEvidenceId === "string"
        ? payload.supplierEvidenceId
        : "";
    if (!order.billingAuthorizationRef || !evidenceRef || !evidenceId)
      return null;
    return {
      ...base,
      kind: outbox.topic.endsWith("lookup")
        ? "payment.capture_lookup"
        : "payment.capture",
      amountMinor: order.quotePriceMinor,
      currency: order.currency,
      authorizationRef: order.billingAuthorizationRef,
      supplierEvidenceId: evidenceId,
    };
  }
  if (outbox.topic === "provisioning.supplier.submit") {
    const snapshot = order.quoteSnapshot;
    if (
      !snapshot ||
      typeof snapshot !== "object" ||
      typeof snapshot.externalOfferId !== "string" ||
      typeof snapshot.platform !== "string" ||
      !(snapshot.platform === "tiktok" || snapshot.platform === "instagram") ||
      !order.billingAuthorizationRef
    )
      return null;
    return {
      ...base,
      kind: "supplier.submit",
      offerId: snapshot.externalOfferId,
      offerVersion: order.offerVersion,
      platform: snapshot.platform,
      amountMinor: order.quotePriceMinor,
      currency: order.currency,
      billingAuthorizationRef: order.billingAuthorizationRef,
    };
  }
  if (outbox.topic === "provisioning.supplier.lookup") {
    return {
      ...base,
      kind: "supplier.lookup",
      externalReference: operation.externalReference ?? undefined,
    };
  }
  if (outbox.topic === "provisioning.supplier.cancel") {
    if (!operation.externalReference) return null;
    return {
      ...base,
      kind: "supplier.cancel",
      externalReference: operation.externalReference,
    };
  }
  return null;
}

async function markOperationUnknown(
  tx: DbTx,
  order: typeof provisioningOrders.$inferSelect,
  operation: typeof provisioningOperations.$inferSelect,
  outbox: typeof provisioningOutbox.$inferSelect,
  now: Date,
  reason: string,
): Promise<void> {
  const isPayment = operation.providerNamespace === "purchase-payment";
  const topic = isPayment
    ? operation.kind === "handoff"
      ? "provisioning.payment.capture_lookup"
      : operation.kind === "refund"
        ? "provisioning.payment.cancel_lookup"
        : "provisioning.payment.lookup"
    : "provisioning.supplier.lookup";
  const exhausted = operation.attempts >= 12;
  await tx
    .update(provisioningOperations)
    .set({
      dispatchStatus: "unknown",
      leaseOwner: null,
      leaseUntil: null,
      updatedAt: now,
    })
    .where(eq(provisioningOperations.id, operation.id));
  await tx
    .update(provisioningOrders)
    .set({
      recovery:
        exhausted || order.recovery === "reconciliation_required"
          ? "reconciliation_required"
          : "confirmation_pending",
      version: order.version + 1,
      updatedAt: now,
    })
    .where(eq(provisioningOrders.id, order.id));
  await tx
    .update(provisioningOutbox)
    .set({
      topic,
      status: exhausted ? "dead_letter" : "pending",
      nextAttemptAt: exhausted
        ? null
        : new Date(now.getTime() + retryDelay(operation.attempts)),
      leaseOwner: null,
      leaseUntil: null,
      payload: { ...outbox.payload, reconciliationReason: reason },
    })
    .where(eq(provisioningOutbox.id, outbox.id));
  await appendProvisioningAudit({
    tx,
    workspaceId: order.workspaceId,
    actorUserId: null,
    action: "operation.outcome_unknown",
    targetType: "provisioning_operation",
    targetId: operation.operationId,
  });
}

async function finishOutbox(tx: DbTx, outboxId: string): Promise<void> {
  await tx
    .update(provisioningOutbox)
    .set({
      status: "delivered",
      deliveredAt: new Date(),
      leaseOwner: null,
      leaseUntil: null,
    })
    .where(eq(provisioningOutbox.id, outboxId));
}

async function insertOutbox(
  tx: DbTx,
  input: {
    workspaceId: string;
    orderId: string;
    topic: string;
    idempotencyKey: string;
    payload: Record<string, unknown>;
  },
): Promise<void> {
  await tx
    .insert(provisioningOutbox)
    .values(input)
    .onConflictDoNothing({ target: provisioningOutbox.idempotencyKey });
}

async function queuePaymentCancellation(
  tx: DbTx,
  order: typeof provisioningOrders.$inferSelect,
  authorizationRef: string | null,
): Promise<void> {
  const operationId = stableOperationId(`purchase-payment-cancel:${order.id}`);
  await tx
    .insert(provisioningOperations)
    .values({
      workspaceId: order.workspaceId,
      orderId: order.id,
      kind: "refund",
      operationId,
      providerNamespace: "purchase-payment",
      requestHash: `cancel:${order.id}`,
      dispatchStatus: authorizationRef ? "queued" : "failed",
    })
    .onConflictDoNothing();
  if (authorizationRef)
    await insertOutbox(tx, {
      workspaceId: order.workspaceId,
      orderId: order.id,
      topic: "provisioning.payment.cancel_or_refund",
      idempotencyKey: `payment-cancel:${operationId}`,
      payload: { operationId },
    });
}

async function queuePaymentCapture(
  tx: DbTx,
  order: typeof provisioningOrders.$inferSelect,
  supplierEvidenceRef: string,
  supplierEvidenceId: string,
): Promise<void> {
  if (!order.billingAuthorizationRef) return;
  const operationId = stableOperationId(`purchase-payment-capture:${order.id}`);
  await tx
    .insert(provisioningOperations)
    .values({
      workspaceId: order.workspaceId,
      orderId: order.id,
      kind: "handoff",
      operationId,
      providerNamespace: "purchase-payment",
      requestHash: `capture:${order.id}:${supplierEvidenceRef}`,
      dispatchStatus: "queued",
    })
    .onConflictDoNothing();
  await insertOutbox(tx, {
    workspaceId: order.workspaceId,
    orderId: order.id,
    topic: "provisioning.payment.capture",
    idempotencyKey: `payment-capture:${operationId}`,
    payload: { operationId, supplierEvidenceRef, supplierEvidenceId },
  });
}

async function releaseReservation(
  tx: DbTx,
  order: typeof provisioningOrders.$inferSelect,
  evidenceRef: string,
  now: Date,
): Promise<void> {
  const [reservation] = await tx
    .select()
    .from(provisioningReservations)
    .where(
      and(
        eq(provisioningReservations.orderId, order.id),
        eq(provisioningReservations.workspaceId, order.workspaceId),
        isNull(provisioningReservations.releasedAt),
      ),
    )
    .for("update")
    .limit(1);
  if (!reservation) return;
  await tx
    .update(provisioningReservations)
    .set({ releasedAt: now, releaseEvidenceRef: evidenceRef })
    .where(eq(provisioningReservations.id, reservation.id));
  await tx
    .update(provisioningUnits)
    .set({
      state: "available",
      originWorkspaceId: null,
      originOrderId: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(provisioningUnits.id, reservation.unitId),
        eq(provisioningUnits.state, "reserved"),
      ),
    );
}

function isServiceWorkspaceAccessError(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  const code = (error as Error & { code?: unknown }).code;
  return ["NOT_FOUND", "FORBIDDEN", "UNAUTHENTICATED"].includes(String(code));
}

function isPlatform(value: unknown): value is ProvisioningPlatform {
  return value === "tiktok" || value === "instagram";
}

function retryDelay(attempts: number): number {
  return Math.min(60 * 60_000, 2 ** Math.min(attempts, 10) * 1_000);
}

function mapOffer(
  row: typeof provisioningOffers.$inferSelect,
): ProvisioningOffer {
  return {
    id: row.id,
    platform: row.platform,
    version: row.version,
    attributes: row.attributes,
    priceMinor: row.priceMinor,
    currency: row.currency,
    verifiedAt: row.verifiedAt.toISOString(),
    validUntil: row.validUntil.toISOString(),
    availability: row.availabilityMode as ProvisioningOffer["availability"],
    availableCount: row.availableCount,
  };
}

function mapOrder(
  row: typeof provisioningOrders.$inferSelect,
): ProvisioningOrder {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    offerId: row.offerId,
    offerVersion: row.offerVersion,
    quotedPriceMinor: row.quotePriceMinor,
    currency: row.currency,
    fulfillment: row.fulfillment,
    payment: row.payment,
    recovery: row.recovery,
    cancelRequestedAt: row.cancelRequestedAt?.toISOString() ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapAssignment(
  row: typeof provisioningAssignments.$inferSelect,
  unitPlatform: ProvisioningPlatform,
): ProvisioningAssignment {
  return {
    id: row.id,
    orderId: row.orderId,
    unitId: row.unitId,
    platform: unitPlatform,
    state: row.releasedAt === null ? "active" : "released",
    version: row.version,
    createdAt: row.activatedAt.toISOString(),
    releasedAt: row.releasedAt?.toISOString() ?? null,
  };
}

function page<T>(items: T[], nextCursor: string | null): CursorPage<T> {
  return { items, nextCursor };
}
