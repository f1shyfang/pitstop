import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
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
  initiator_user_id: string;
  order_id: string;
  amount_minor: string | number | bigint;
  currency: string;
  state: PurchaseEvidence["state"];
  paid_minor: string | number | bigint;
  authorized_minor: string | number | bigint;
  authorization_expires_at: Date | string | null;
  refunded_minor: string | number | bigint;
  evidence_version: number;
  provider: string | null;
  provider_payment_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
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
    initiatorUserId: row.initiator_user_id,
    orderId: row.order_id,
    amountMinor: String(row.amount_minor),
    currency: row.currency,
    evidenceId: row.id,
    version: row.evidence_version,
    state: row.state,
    paidMinor: String(row.paid_minor),
    authorizedMinor: String(row.authorized_minor),
    authorizationExpiresAt: row.authorization_expires_at
      ? new Date(row.authorization_expires_at).toISOString()
      : null,
    refundedMinor: String(row.refunded_minor),
    provider: row.provider ?? "stripe",
    providerPaymentId: row.provider_payment_id,
    observedAt: new Date(row.updated_at).toISOString(),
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
          appTx: rawTx as unknown as AppTx,
          find: async (id) => {
            const row = rows<Row>(
              await tx.execute(
                sql`select * from billing_purchase_payments where operation_id=${id} for update`,
              ),
            )[0];
            return row ? map(row) : null;
          },
          insert: async (binding: PurchaseBinding, initiatorUserId: string) => {
            const row = rows<Row>(
              await tx.execute(sql`
              insert into billing_purchase_payments(operation_id,workspace_id,initiator_user_id,order_id,amount_minor,currency,state,checkout_intent_key)
              values(${binding.operationId},${binding.workspaceId},${initiatorUserId},${binding.orderId},${binding.amountMinor},${binding.currency},'pending',${`purchase:${binding.operationId}`})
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
              update billing_purchase_payments set state=${evidence.state},
                paid_minor=greatest(paid_minor,${evidence.paidMinor}),
                authorized_minor=${evidence.authorizedMinor},
                authorization_expires_at=${evidence.authorizationExpiresAt},
                refunded_minor=greatest(refunded_minor,${evidence.refundedMinor}),provider=${evidence.provider},
                provider_payment_id=${evidence.providerPaymentId},evidence_version=${evidence.version},updated_at=${evidence.observedAt}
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
              insert into billing_purchase_effects(operation_id,request_id,initiator_user_id,kind,amount_minor,expected_version,supplier_evidence_id,supplier_evidence_revision,supplier_evidence_hash,state)
              values(${input.operationId},${input.requestId},${input.initiatorUserId},${input.kind},${input.amountMinor},${input.expectedVersion ?? null},${input.supplierEvidenceId ?? null},${input.supplierEvidenceRevision ?? null},${input.supplierEvidenceHash ?? null},'pending')
              on conflict do nothing returning id`),
            )[0];
            if (inserted) {
              const effectKey = `purchase:${input.operationId}:${input.kind}:${input.requestId}`;
              await tx.execute(sql`
                insert into billing_provider_outbox(kind,effect_key,payload,state)
                values(${`purchase_${input.kind}`},${effectKey},${JSON.stringify({ operationId: input.operationId, requestId: input.requestId, amountMinor: input.amountMinor, expectedVersion: input.expectedVersion, supplierEvidenceId: input.supplierEvidenceId, supplierEvidenceRevision: input.supplierEvidenceRevision, supplierEvidenceHash: input.supplierEvidenceHash })}::jsonb,'pending')
                on conflict(effect_key) do nothing`);
              return "created";
            }
            const existing = rows<{
              kind: string;
              amount_minor: string;
              initiator_user_id: string;
              expected_version: number | null;
              supplier_evidence_id: string | null;
              supplier_evidence_revision: number | null;
              supplier_evidence_hash: string | null;
            }>(
              await tx.execute(
                sql`select kind,amount_minor::text,initiator_user_id,expected_version,supplier_evidence_id,supplier_evidence_revision,supplier_evidence_hash from billing_purchase_effects where operation_id=${input.operationId} and request_id=${input.requestId}`,
              ),
            )[0];
            return existing?.kind === input.kind &&
              existing.amount_minor === input.amountMinor &&
              existing.initiator_user_id === input.initiatorUserId &&
              existing.expected_version === (input.expectedVersion ?? null) &&
              existing.supplier_evidence_id ===
                (input.supplierEvidenceId ?? null) &&
              existing.supplier_evidence_revision ===
                (input.supplierEvidenceRevision ?? null) &&
              existing.supplier_evidence_hash ===
                (input.supplierEvidenceHash ?? null)
              ? "replay"
              : "conflict";
          },
          effect: async (id, requestId) => {
            const effect = rows<{
              kind: string;
              amount_minor: string;
              state: string;
              initiator_user_id: string;
              expected_version: number | null;
              supplier_evidence_id: string | null;
              supplier_evidence_revision: number | null;
              supplier_evidence_hash: string | null;
              created_at: Date | string;
            }>(
              await tx.execute(
                sql`select kind,amount_minor::text,state,initiator_user_id,expected_version,supplier_evidence_id,supplier_evidence_revision,supplier_evidence_hash,created_at from billing_purchase_effects where operation_id=${id} and request_id=${requestId}`,
              ),
            )[0];
            return effect
              ? {
                  kind: effect.kind,
                  amountMinor: effect.amount_minor,
                  state: effect.state,
                  initiatorUserId: effect.initiator_user_id,
                  expectedVersion: effect.expected_version,
                  supplierEvidenceId: effect.supplier_evidence_id,
                  supplierEvidenceRevision: effect.supplier_evidence_revision,
                  supplierEvidenceHash: effect.supplier_evidence_hash,
                  createdAt: new Date(effect.created_at).toISOString(),
                }
              : null;
          },
          setEffectState: async (
            id,
            requestId,
            state,
            providerEffectId = null,
          ) => {
            await tx.execute(
              sql`update billing_purchase_effects set state=${state},provider_effect_id=coalesce(${providerEffectId},provider_effect_id) where operation_id=${id} and request_id=${requestId}`,
            );
            await tx.execute(sql`
              update billing_provider_outbox set state=${state === "confirmed" ? "completed" : state === "unknown" || state === "pending_verification" ? "retry" : "processing"},
                available_at=case when ${state === "pending_verification"} then now()+interval '15 seconds' else available_at end,
                lease_token=case when ${state === "confirmed" || state === "unknown" || state === "pending_verification"} then null else lease_token end,
                lease_until=case when ${state === "confirmed" || state === "unknown" || state === "pending_verification"} then null else lease_until end
              where effect_key = (
                select concat('purchase:',operation_id,':',kind,':',request_id)
                from billing_purchase_effects where operation_id=${id} and request_id=${requestId}
              )`);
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
          reconcileRefundReceipts: async (id, receipts) => {
            for (const receipt of receipts) {
              if (!/^re_[A-Za-z0-9]+$/.test(receipt.id)) continue;
              const confirmed = rows<{ amount_minor: string }>(
                await tx.execute(sql`
                update billing_purchase_effects set state='confirmed'
                where operation_id=${id} and kind='refund' and provider_effect_id=${receipt.id}
                  and state in ('pending_verification','unknown') returning amount_minor::text as amount_minor`),
              )[0];
              if (confirmed)
                await tx.execute(sql`
                update billing_purchase_payments set pending_refund_minor=greatest(0,pending_refund_minor-${confirmed.amount_minor}) where operation_id=${id}`);
              if (confirmed)
                await tx.execute(sql`
                  update billing_provider_outbox set state='completed',lease_token=null,lease_until=null
                  where effect_key=(select concat('purchase:',operation_id,':refund:',request_id)
                    from billing_purchase_effects where operation_id=${id} and provider_effect_id=${receipt.id})`);
            }
          },
        };
        return work(repositoryTx);
      }),
  };
}
