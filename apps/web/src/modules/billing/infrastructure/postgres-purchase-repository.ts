import { sql } from "drizzle-orm";
import type {
  BillingDatabase,
  BillingTransaction,
} from "../application/credit-ledger";
import type {
  PurchaseBinding,
  PurchaseEvidence,
  PurchasePaymentRepository,
  PurchasePaymentTx,
} from "../application/purchase-payments";

type Row = {
  id: string;
  operation_id: string;
  workspace_id: string;
  order_id: string;
  amount_minor: string;
  currency: string;
  state: PurchaseEvidence["state"];
  paid_minor: string;
  refunded_minor: string;
  evidence_version: number;
  provider: string | null;
  provider_payment_id: string | null;
  created_at: Date;
  updated_at: Date;
};
function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as unknown as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}
function map(row: Row): PurchaseEvidence {
  return {
    operationId: row.operation_id,
    workspaceId: row.workspace_id,
    orderId: row.order_id,
    amountMinor: row.amount_minor,
    currency: row.currency,
    evidenceId: row.id,
    version: row.evidence_version,
    state: row.state,
    paidMinor: row.paid_minor,
    refundedMinor: row.refunded_minor,
    provider: row.provider ?? "stripe",
    providerPaymentId: row.provider_payment_id,
    observedAt: row.updated_at.toISOString(),
  };
}

export function createPostgresPurchasePaymentRepository(
  db: BillingDatabase,
): PurchasePaymentRepository {
  return {
    transaction: <T>(
      operationId: string,
      work: (tx: PurchasePaymentTx) => Promise<T>,
    ) =>
      db.transaction(async (rawTx) => {
        const tx = rawTx as BillingTransaction;
        const repositoryTx: PurchasePaymentTx = {
          find: async (id) => {
            const row = rows<Row>(
              await tx.execute(
                sql`select * from billing_purchase_payments where operation_id=${id} for update`,
              ),
            )[0];
            return row ? map(row) : null;
          },
          insert: async (binding: PurchaseBinding) => {
            const row = rows<Row>(
              await tx.execute(sql`
              insert into billing_purchase_payments(operation_id,workspace_id,order_id,amount_minor,currency,state,checkout_intent_key)
              values(${binding.operationId},${binding.workspaceId},${binding.orderId},${binding.amountMinor},${binding.currency},'pending',${`purchase:${binding.operationId}`})
              returning *`),
            )[0];
            await tx.execute(sql`
              insert into billing_provider_outbox(kind,effect_key,payload,state)
              values('purchase_checkout_create',${`purchase:${binding.operationId}`},${JSON.stringify(binding)}::jsonb,'pending')
              on conflict(effect_key) do nothing`);
            return map(row);
          },
          save: async (evidence) => {
            await tx.execute(sql`
              update billing_purchase_payments set state=${evidence.state}, paid_minor=${evidence.paidMinor},
                refunded_minor=${evidence.refundedMinor}, provider=${evidence.provider},
                provider_payment_id=${evidence.providerPaymentId}, evidence_version=${evidence.version}, updated_at=${evidence.observedAt}
              where operation_id=${evidence.operationId} and evidence_version < ${evidence.version}`);
          },
          saveCheckout: async (id, checkoutUrl, checkoutSessionId) => {
            await tx.execute(
              sql`update billing_purchase_payments set checkout_url=${checkoutUrl}, checkout_session_id=${checkoutSessionId}, provider_payment_id=${checkoutSessionId}, updated_at=now() where operation_id=${id}`,
            );
            await tx.execute(
              sql`update billing_provider_outbox set state='completed', lease_token=null, lease_until=null where effect_key=${`purchase:${id}`}`,
            );
          },
          checkoutUrl: async () => {
            const row = rows<{ checkout_url: string | null }>(
              await tx.execute(
                sql`select checkout_url from billing_purchase_payments where operation_id=${operationId}`,
              ),
            )[0];
            return row?.checkout_url ?? null;
          },
          reserveEffect: async (input) => {
            const inserted = rows<{ id: string }>(
              await tx.execute(sql`
              insert into billing_purchase_effects(operation_id,request_id,kind,amount_minor,state)
              values(${input.operationId},${input.requestId},${input.kind},${input.amountMinor},'pending')
              on conflict(operation_id,request_id) do nothing returning id`),
            )[0];
            if (inserted) return "created";
            const existing = rows<{ kind: string; amount_minor: string }>(
              await tx.execute(
                sql`select kind,amount_minor::text from billing_purchase_effects where operation_id=${input.operationId} and request_id=${input.requestId}`,
              ),
            )[0];
            return existing?.kind === input.kind &&
              existing.amount_minor === input.amountMinor
              ? "replay"
              : "conflict";
          },
          effect: async (id, requestId) => {
            const effect = rows<{
              kind: string;
              amount_minor: string;
              state: string;
            }>(
              await tx.execute(
                sql`select kind,amount_minor::text,state from billing_purchase_effects where operation_id=${id} and request_id=${requestId}`,
              ),
            )[0];
            return effect
              ? {
                  kind: effect.kind,
                  amountMinor: effect.amount_minor,
                  state: effect.state,
                }
              : null;
          },
          setEffectState: async (id, requestId, state) => {
            await tx.execute(
              sql`update billing_purchase_effects set state=${state} where operation_id=${id} and request_id=${requestId}`,
            );
          },
          reserveRefund: async (id, value) => {
            const updated = rows<{ operation_id: string }>(
              await tx.execute(sql`
              update billing_purchase_payments set pending_refund_minor=pending_refund_minor+${value}, updated_at=now()
              where operation_id=${id} and paid_minor-refunded_minor-pending_refund_minor >= ${value}
              returning operation_id`),
            );
            return updated.length === 1;
          },
        };
        return work(repositoryTx);
      }),
  };
}
