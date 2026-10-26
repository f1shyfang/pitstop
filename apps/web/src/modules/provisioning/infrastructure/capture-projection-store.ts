import "server-only";
import { sql } from "drizzle-orm";
import type { AppDb, AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { readProvisioningCaptureResultOnAppTx } from "@/modules/billing/infrastructure/provisioning-capture-projection";
import type { CaptureProjectionRunnerStore } from "../application/capture-projection-runner";
import { appendProvisioningAudit } from "./audit";

type Row = Record<string, unknown>;

function rows<T extends Row>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const value = (result as { rows?: unknown }).rows;
    return Array.isArray(value) ? (value as T[]) : [];
  }
  return [];
}

function retryDelaySql(attempts: number) {
  return Math.min(60 * 60_000, 2 ** Math.min(attempts, 10) * 1_000);
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function hasExactQuoteSnapshot(order: Row): boolean {
  const quote = order.quote_snapshot;
  const typedPrice = order.quote_price_minor;
  if (!quote || typeof quote !== "object" || Array.isArray(quote)) return false;
  const snapshot = quote as Record<string, unknown>;
  return (
    typeof snapshot.supplierId === "string" &&
    snapshot.supplierId.length > 0 &&
    typeof snapshot.platform === "string" &&
    ["tiktok", "instagram"].includes(snapshot.platform) &&
    typeof snapshot.priceMinor === "number" &&
    Number.isSafeInteger(snapshot.priceMinor) &&
    typeof typedPrice === "number" &&
    Number.isSafeInteger(typedPrice) &&
    snapshot.priceMinor === typedPrice &&
    typeof snapshot.currency === "string" &&
    snapshot.currency === order.currency
  );
}

class CaptureProjectionLeaseLost extends Error {}

export function createDrizzleCaptureProjectionStore(
  db: AppDb,
  capability: ServiceCapability,
): CaptureProjectionRunnerStore {
  return {
    async claimCaptureLookup({ workerId, leaseMilliseconds }) {
      assertServiceCapability(capability, "provisioning.jobs.run");
      if (!workerId || workerId.length > 128) return null;
      const candidates = rows<Row>(
        await db.execute(sql`
					select outbox.id,outbox.event_id,outbox.workspace_id,
						outbox.order_id,outbox.payload
					from provisioning_outbox outbox
					join provisioning_orders orders
						on orders.id=outbox.order_id
						and orders.workspace_id=outbox.workspace_id
					cross join lateral (
						select case
							when jsonb_typeof(orders.quote_snapshot->'priceMinor')='number'
								and length(orders.quote_snapshot->>'priceMinor') <= 32
								and (orders.quote_snapshot->>'priceMinor') ~
									'^-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]{1,2})?$'
							then (orders.quote_snapshot->>'priceMinor')::numeric
							else null
						end as price_minor
					) quote_value
					where outbox.topic='provisioning.payment.capture_lookup'
						and outbox.order_id is not null
						and (
							(outbox.status='pending'
								and (outbox.next_attempt_at is null or outbox.next_attempt_at <= clock_timestamp())
								and outbox.lease_owner is null and outbox.lease_until is null)
							or (outbox.status='leased' and outbox.lease_owner is not null
								and outbox.lease_until is not null
								and outbox.lease_until <= clock_timestamp())
						)
						and exists (
							select 1 from identity_workspaces workspace
							where workspace.id=outbox.workspace_id
						)
						and jsonb_typeof(outbox.payload)='object'
						and jsonb_typeof(outbox.payload->'operationId')='string'
						and (outbox.payload->>'operationId') ~
							'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
						and jsonb_typeof(outbox.payload->'supplierEvidenceId')='string'
						and (outbox.payload->>'supplierEvidenceId') ~
							'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
						and jsonb_typeof(outbox.payload->'supplierEvidenceRef')='string'
						and length(outbox.payload->>'supplierEvidenceRef') between 1 and 256
						and orders.creator_actor_id <> ''
						and length(orders.creator_actor_id) <= 128
						and jsonb_typeof(orders.quote_snapshot)='object'
						and jsonb_typeof(orders.quote_snapshot->'supplierId')='string'
						and length(orders.quote_snapshot->>'supplierId') > 0
						and jsonb_typeof(orders.quote_snapshot->'platform')='string'
						and orders.quote_snapshot->>'platform' in ('tiktok','instagram')
						and quote_value.price_minor is not null
						and quote_value.price_minor between 0 and 9007199254740991
						and trunc(quote_value.price_minor)=quote_value.price_minor
						and quote_value.price_minor=orders.quote_price_minor::numeric
						and jsonb_typeof(orders.quote_snapshot->'currency')='string'
						and orders.quote_snapshot->>'currency'=orders.currency
						and exists (
							select 1 from provisioning_operations handoff
							where handoff.operation_id::text=outbox.payload->>'operationId'
								and handoff.workspace_id=orders.workspace_id
								and handoff.order_id=orders.id
								and handoff.kind='handoff'
								and handoff.provider_namespace='purchase-payment'
								and handoff.request_hash=concat('capture:',orders.id::text,':',outbox.payload->>'supplierEvidenceRef')
								and handoff.fence_version > 0
								and handoff.fence_version < 2147483647
								and handoff.dispatch_status in ('unknown','dispatching')
								and ((handoff.lease_owner is null and handoff.lease_until is null)
									or (handoff.lease_owner is not null and handoff.lease_until is not null
										and handoff.lease_until <= clock_timestamp()))
						)
						and exists (
							select 1 from provisioning_events evidence
							join provisioning_operations supplier
								on supplier.operation_id=evidence.operation_id
							where evidence.id::text=outbox.payload->>'supplierEvidenceId'
								and evidence.provider_namespace='supplier'
								and evidence.evidence_ref=outbox.payload->>'supplierEvidenceRef'
								and supplier.workspace_id=orders.workspace_id
								and supplier.order_id=orders.id
								and supplier.kind='submit'
								and supplier.provider_namespace='supplier'
						)
					order by coalesce(outbox.next_attempt_at,outbox.created_at),
						outbox.created_at,outbox.id
					limit 10`),
      );
      for (const candidate of candidates) {
        const payload = candidate.payload as Record<string, unknown> | null;
        const operationId = payload?.operationId;
        const evidenceId = payload?.supplierEvidenceId;
        const evidenceRef = payload?.supplierEvidenceRef;
        if (
          typeof operationId !== "string" ||
          !isUuid(operationId) ||
          typeof evidenceId !== "string" ||
          !isUuid(evidenceId) ||
          typeof evidenceRef !== "string" ||
          !evidenceRef ||
          evidenceRef.length > 256 ||
          typeof candidate.order_id !== "string"
        )
          continue;
        const claim = await db.transaction(async (rawTx) => {
          const tx = rawTx as AppTx;
          assertServiceCapability(capability, "provisioning.jobs.run");
          const [order] = rows<Row>(
            await tx.execute(sql`
							select id,workspace_id,creator_actor_id,quote_price_minor,
								currency,quote_snapshot
							from provisioning_orders where id=${candidate.order_id}
								and workspace_id=${candidate.workspace_id} for update`),
          );
          if (!order) return null;
          const [operation] = rows<Row>(
            await tx.execute(sql`
							select id,workspace_id,order_id,kind,operation_id,provider_namespace,
								request_hash,dispatch_status,lease_owner,lease_until,fence_version
							from provisioning_operations where operation_id=${operationId}
								and workspace_id=${candidate.workspace_id}
								and order_id=${candidate.order_id}
								and kind='handoff' and provider_namespace='purchase-payment'
							for update`),
          );
          if (!operation) return null;
          const [outbox] = rows<Row>(
            await tx.execute(sql`
							select id,event_id,workspace_id,order_id,topic,payload,status,
								lease_owner,lease_until,next_attempt_at
							from provisioning_outbox where id=${candidate.id}
								and event_id=${candidate.event_id}
								and workspace_id=${candidate.workspace_id}
								and order_id=${candidate.order_id}
								and topic='provisioning.payment.capture_lookup'
							for update skip locked`),
          );
          if (!outbox) return null;
          const [clock] = rows<Row>(
            await tx.execute(sql`
							select
							((operation.lease_owner is null and operation.lease_until is null)
								or (operation.lease_owner is not null and operation.lease_until is not null
									and operation.lease_until <= clock_timestamp())) as operation_available,
							(outbox.status='pending'
								and (outbox.next_attempt_at is null or outbox.next_attempt_at <= clock_timestamp())
								and outbox.lease_owner is null and outbox.lease_until is null)
								or (outbox.status='leased' and outbox.lease_owner is not null
								and outbox.lease_until is not null
								and outbox.lease_until <= clock_timestamp()) as outbox_due,
								(
									select exists(
										select 1 from provisioning_events evidence
										join provisioning_operations supplier
											on supplier.operation_id=evidence.operation_id
										where evidence.id=${evidenceId}
											and evidence.provider_namespace='supplier'
											and evidence.evidence_ref=${evidenceRef}
											and supplier.workspace_id=${candidate.workspace_id}
											and supplier.order_id=${candidate.order_id}
											and supplier.kind='submit'
											and supplier.provider_namespace='supplier'
									)
								) as supplier_evidence_available
							from provisioning_operations operation
							cross join provisioning_outbox outbox
							where operation.id=${operation.id} and outbox.id=${outbox.id}`),
          );
          if (
            order.workspace_id !== candidate.workspace_id ||
            typeof order.creator_actor_id !== "string" ||
            order.creator_actor_id.length === 0 ||
            order.creator_actor_id.length > 128 ||
            !hasExactQuoteSnapshot(order) ||
            operation.workspace_id !== order.workspace_id ||
            operation.order_id !== order.id ||
            operation.kind !== "handoff" ||
            operation.provider_namespace !== "purchase-payment" ||
            operation.request_hash !==
              `capture:${String(order.id)}:${evidenceRef}` ||
            !Number.isSafeInteger(operation.fence_version) ||
            Number(operation.fence_version) >= 2147483647 ||
            clock?.operation_available !== true ||
            clock?.outbox_due !== true ||
            clock?.supplier_evidence_available !== true ||
            !(["unknown", "dispatching"] as string[]).includes(
              String(operation.dispatch_status),
            )
          )
            return null;
          const payloadLocked = outbox.payload as Record<string, unknown>;
          if (
            payloadLocked.operationId !== operationId ||
            payloadLocked.supplierEvidenceId !== evidenceId ||
            payloadLocked.supplierEvidenceRef !== evidenceRef
          )
            return null;
          const [lease] = rows<Row>(
            await tx.execute(sql`
							select clock_timestamp()+(${leaseMilliseconds} * interval '1 millisecond') as lease_until`),
          );
          if (!lease?.lease_until) return null;

          const [updatedOperation] = rows<Row>(
            await tx.execute(sql`
							update provisioning_operations set dispatch_status='dispatching',
								lease_owner=${workerId},
								lease_until=${lease.lease_until},
								fence_version=fence_version+1,updated_at=clock_timestamp()
							where id=${operation.id} and fence_version=${operation.fence_version}
								and fence_version < 2147483647
								and dispatch_status in ('unknown','dispatching')
								and ((lease_owner is null and lease_until is null)
									or (lease_owner is not null and lease_until is not null
										and lease_until <= clock_timestamp()))
							returning fence_version`),
          );
          const [updatedOutbox] = rows<Row>(
            await tx.execute(sql`
							update provisioning_outbox set status='leased',lease_owner=${workerId},
								lease_until=${lease.lease_until}
							where id=${outbox.id} and event_id=${candidate.event_id}
								and topic='provisioning.payment.capture_lookup'
								and ((status='pending' and (next_attempt_at is null or next_attempt_at <= clock_timestamp())
									and lease_owner is null and lease_until is null)
								or (status='leased' and lease_owner is not null and lease_until is not null
									and lease_until <= clock_timestamp()))
							returning id`),
          );
          if (!updatedOperation || !updatedOutbox)
            throw new Error("Capture lookup claim changed during update");
          return {
            outboxId: String(outbox.id),
            operationId: String(operation.operation_id),
            workspaceId: String(order.workspace_id),
            orderId: String(order.id),
            originalInitiatorId: String(order.creator_actor_id),
            eventId: String(outbox.event_id),
            leaseOwner: workerId,
            fenceVersion: Number(updatedOperation.fence_version),
          };
        });
        if (claim) return claim;
      }
      return null;
    },

    async projectCaptureLookup(projectCapability, claim) {
      try {
        return await db.transaction(async (rawTx) => {
          const tx = rawTx as AppTx;
          assertServiceCapability(projectCapability, "provisioning.jobs.run");
          const result = await readProvisioningCaptureResultOnAppTx(
            tx,
            projectCapability,
            claim,
          );
          assertServiceCapability(projectCapability, "provisioning.jobs.run");
          if (result.state === "unresolved") {
            if (!result.claimValid) return { disposition: "lease_lost" };
            const [lease] = rows<Row>(
              await tx.execute(sql`
								select operation.id,operation.attempts,
									operation.lease_until > clock_timestamp() as operation_live,
									outbox.lease_until > clock_timestamp() as outbox_live,
									outbox.payload
								from provisioning_operations operation
								join provisioning_outbox outbox on outbox.order_id=operation.order_id
								where operation.operation_id=${claim.operationId}
									and operation.workspace_id=${claim.workspaceId}
									and operation.order_id=${claim.orderId}
									and operation.kind='handoff'
									and operation.provider_namespace='purchase-payment'
									and operation.dispatch_status='dispatching'
									and operation.lease_owner=${claim.leaseOwner}
									and operation.fence_version=${claim.fenceVersion}
									and outbox.id=${claim.outboxId}
									and outbox.event_id=${claim.eventId}
									and outbox.topic='provisioning.payment.capture_lookup'
									and outbox.status='leased' and outbox.lease_owner=${claim.leaseOwner}`),
            );
            if (lease?.operation_live !== true || lease?.outbox_live !== true)
              return { disposition: "lease_lost" };
            assertServiceCapability(projectCapability, "provisioning.jobs.run");
            const delayMs = retryDelaySql(Number(lease.attempts));
            const exhausted = Number(lease.attempts) >= 12;
            if (exhausted) {
              if (result.orderVersion === undefined)
                throw new CaptureProjectionLeaseLost();
              const [orderUpdate] = rows<Row>(
                await tx.execute(sql`
								update provisioning_orders set recovery_state='reconciliation_required',
									version=version+1,updated_at=clock_timestamp()
								where id=${claim.orderId} and workspace_id=${claim.workspaceId}
									and version=${result.orderVersion} returning id`),
              );
              if (!orderUpdate) throw new CaptureProjectionLeaseLost();
            }
            const [operationUpdate] = rows<Row>(
              await tx.execute(sql`
								update provisioning_operations set dispatch_status='unknown',
									lease_owner=null,lease_until=null,attempts=attempts+1,
									updated_at=clock_timestamp()
								where id=${lease.id} and dispatch_status='dispatching'
									and lease_owner=${claim.leaseOwner}
									and fence_version=${claim.fenceVersion}
									and lease_until > clock_timestamp() returning id`),
            );
            const [outboxUpdate] = rows<Row>(
              await tx.execute(sql`
								update provisioning_outbox set status=${exhausted ? "dead_letter" : "pending"},
									next_attempt_at=${exhausted ? null : sql`clock_timestamp()+(${delayMs} * interval '1 millisecond')`},
									lease_owner=null,lease_until=null
								where id=${claim.outboxId} and event_id=${claim.eventId}
									and topic='provisioning.payment.capture_lookup' and status='leased'
									and lease_owner=${claim.leaseOwner} and lease_until > clock_timestamp()
								returning id`),
            );
            if (!operationUpdate || !outboxUpdate)
              throw new CaptureProjectionLeaseLost();
            return { disposition: "retry" };
          }

          const hasOtherUnresolved = rows<Row>(
            await tx.execute(sql`
							select exists(
								select 1 from provisioning_operations other
								where other.workspace_id=${claim.workspaceId}
									and other.order_id=${claim.orderId}
									and other.operation_id<>${claim.operationId}
									and other.kind<>'checkout'
									and other.dispatch_status in ('queued','dispatching','unknown')
							) or exists(
								select 1 from provisioning_outbox other
								where other.workspace_id=${claim.workspaceId}
									and other.order_id=${claim.orderId} and other.id<>${claim.outboxId}
									and other.status in ('pending','leased')
							) as has_other_unresolved`),
          );
          const otherWork =
            hasOtherUnresolved[0]?.has_other_unresolved === true;
          const refunded = BigInt(result.refundedMinor);
          const hardHold =
            result.preserveHold ||
            result.refundPending ||
            refunded > BigInt(0) ||
            otherWork ||
            (result.orderRecovery === "confirmation_pending" &&
              !result.confirmationPendingRequiresAttribution) ||
            result.orderFulfillment !== "fulfilled" ||
            result.orderCancelRequestedAt !== null ||
            !["pending", "confirmed"].includes(result.orderPayment);
          const outcome = hardHold ? "capture_with_hold" : "paid";
          const nextRecovery = hardHold ? "reconciliation_required" : "clear";
          const nextPayment = hardHold ? result.orderPayment : "confirmed";
          const orderChanged =
            result.orderRecovery !== nextRecovery ||
            result.orderPayment !== nextPayment;
          const [leases] = rows<Row>(
            await tx.execute(sql`
							select operation.lease_until > clock_timestamp() as operation_live,
								outbox.lease_until > clock_timestamp() as outbox_live
							from provisioning_operations operation
							join provisioning_outbox outbox on outbox.order_id=operation.order_id
							where operation.operation_id=${claim.operationId}
								and operation.workspace_id=${claim.workspaceId} and operation.order_id=${claim.orderId}
								and operation.dispatch_status='dispatching' and operation.lease_owner=${claim.leaseOwner}
								and operation.fence_version=${claim.fenceVersion}
								and outbox.id=${claim.outboxId} and outbox.event_id=${claim.eventId}
								and outbox.topic='provisioning.payment.capture_lookup'
								and outbox.status='leased' and outbox.lease_owner=${claim.leaseOwner}`),
          );
          if (leases?.operation_live !== true || leases?.outbox_live !== true)
            return { disposition: "lease_lost" };
          assertServiceCapability(projectCapability, "provisioning.jobs.run");
          if (orderChanged) {
            const [orderUpdate] = rows<Row>(
              await tx.execute(sql`
								update provisioning_orders set payment_state=${nextPayment},recovery_state=${nextRecovery},
									version=version+1,updated_at=clock_timestamp()
								where id=${claim.orderId} and workspace_id=${claim.workspaceId}
									and version=${result.orderVersion} returning id`),
            );
            if (!orderUpdate) throw new CaptureProjectionLeaseLost();
          }
          const [operationUpdate] = rows<Row>(
            await tx.execute(sql`
							update provisioning_operations set dispatch_status='confirmed',
								evidence_ref=${result.paymentEvidenceId},lease_owner=null,lease_until=null,
								updated_at=clock_timestamp()
							where operation_id=${claim.operationId} and workspace_id=${claim.workspaceId}
								and order_id=${claim.orderId} and kind='handoff'
								and provider_namespace='purchase-payment' and dispatch_status='dispatching'
								and lease_owner=${claim.leaseOwner} and fence_version=${claim.fenceVersion}
								and lease_until > clock_timestamp() returning operation_id`),
          );
          const [outboxUpdate] = rows<Row>(
            await tx.execute(sql`
							update provisioning_outbox set status='delivered',delivered_at=clock_timestamp(),
								lease_owner=null,lease_until=null
							where id=${claim.outboxId} and event_id=${claim.eventId}
								and workspace_id=${claim.workspaceId} and order_id=${claim.orderId}
								and topic='provisioning.payment.capture_lookup' and status='leased'
								and lease_owner=${claim.leaseOwner} and lease_until > clock_timestamp()
							returning id`),
          );
          if (!operationUpdate || !outboxUpdate)
            throw new CaptureProjectionLeaseLost();
          if (orderChanged)
            await appendProvisioningAudit({
              tx,
              workspaceId: claim.workspaceId,
              actorUserId: null,
              action: "payment.capture_confirmed",
              targetType: "provisioning_order",
              targetId: claim.orderId,
            });
          return { disposition: "completed", outcome };
        });
      } catch (error) {
        if (error instanceof CaptureProjectionLeaseLost)
          return { disposition: "lease_lost" };
        throw error;
      }
    },
  };
}
