import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { assertServiceCapability } from "@/lib/jobs/service";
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
  pending_refund_minor: string | number | bigint;
  evidence_version: number;
  provider: string | null;
  provider_payment_id: string | null;
  checkout_session_id?: string | null;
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
function maxMinor(left: bigint, right: bigint): bigint {
  return left > right ? left : right;
}
class CaptureLeaseLostDuringCommit extends Error {}

export function createPostgresPurchasePaymentRepository(
  db: BillingDatabase,
): PurchasePaymentRepository {
  const repository: PurchasePaymentRepository = {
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
    reconcileAdmittedPurchaseCapture: async (input) => {
      assertServiceCapability(input.capability, "billing.jobs.run");
      const uuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (!uuid.test(input.outboxId) || !uuid.test(input.leaseToken))
        throw new Error("Capture lease is invalid");
      type Outbox = {
        id: string;
        kind: string;
        effect_key: string;
        payload: Record<string, unknown>;
        state: string;
        lease_token: string | null;
        lease_until: Date | string | null;
      };
      type Effect = {
        request_id: string;
        kind: string;
        amount_minor: string;
        state: string;
        initiator_user_id: string;
        expected_version: number | null;
        supplier_evidence_id: string | null;
        supplier_evidence_revision: number | null;
        supplier_evidence_hash: string | null;
        provider_effect_id: string | null;
      };
      type Selection = {
        binding: PurchaseBinding;
        evidence: PurchaseEvidence;
        requestId: string;
        expectedVersion: number;
        supplierEvidenceId: string;
        supplierEvidenceRevision: number;
        supplierEvidenceHash: string;
      };
      type SelectionResult =
        | { kind: "lease_lost" }
        | { kind: "retry"; evidence?: PurchaseEvidence }
        | { kind: "selected"; selection: Selection };
      const payloadMatchesIfPresent = (
        payload: Record<string, unknown>,
        key: string,
        authoritative: string,
      ) => payload[key] === undefined || payload[key] === authoritative;
      const selected: SelectionResult = await db.transaction(async (rawTx) => {
        const tx = rawTx as BillingTransaction;
        const initial = rows<Outbox>(
          await tx.execute(
            sql`select id,kind,effect_key,payload,state,lease_token,lease_until
              from billing_provider_outbox where id=${input.outboxId}
                and kind='purchase_capture' and state='processing'
                and lease_token=${input.leaseToken} and lease_until > clock_timestamp()`,
          ),
        )[0];
        if (!initial) return { kind: "lease_lost" as const };
        const payload = initial.payload;
        const operationId = payload?.operationId;
        const requestId = payload?.requestId;
        if (
          typeof operationId !== "string" ||
          !uuid.test(operationId) ||
          typeof requestId !== "string" ||
          requestId.length < 1 ||
          requestId.length > 128
        )
          return { kind: "retry" as const };
        const payment = rows<Row>(
          await tx.execute(
            sql`select * from billing_purchase_payments where operation_id=${operationId} for update`,
          ),
        )[0];
        if (!payment) return { kind: "retry" as const };
        const effect = rows<Effect>(
          await tx.execute(sql`
            select request_id,kind,amount_minor::text,state,initiator_user_id,expected_version,
              supplier_evidence_id,supplier_evidence_revision,supplier_evidence_hash,provider_effect_id
            from billing_purchase_effects where operation_id=${operationId} and request_id=${requestId} for update`),
        )[0];
        const outbox = rows<Outbox>(
          await tx.execute(
            sql`select id,kind,effect_key,payload,state,lease_token,lease_until
              from billing_provider_outbox where id=${input.outboxId}
                and kind='purchase_capture' and state='processing'
                and lease_token=${input.leaseToken} and lease_until > clock_timestamp()
              for update`,
          ),
        )[0];
        if (!outbox) return { kind: "lease_lost" as const };
        const currentEvidence = map(payment);
        const proofValid = Boolean(
          effect &&
            effect.kind === "capture" &&
            ["pending", "unknown", "confirmed"].includes(effect.state) &&
            effect.amount_minor === payment.amount_minor.toString() &&
            effect.initiator_user_id === payment.initiator_user_id &&
            Number.isSafeInteger(effect.expected_version) &&
            (effect.expected_version ?? 0) > 0 &&
            typeof effect.supplier_evidence_id === "string" &&
            effect.supplier_evidence_id.length > 0 &&
            Number.isSafeInteger(effect.supplier_evidence_revision) &&
            (effect.supplier_evidence_revision ?? 0) > 0 &&
            typeof effect.supplier_evidence_hash === "string" &&
            /^[0-9a-f]{64}$/i.test(effect.supplier_evidence_hash) &&
            payload.expectedVersion === effect.expected_version &&
            payload.amountMinor === effect.amount_minor &&
            payload.supplierEvidenceId === effect.supplier_evidence_id &&
            payload.supplierEvidenceRevision ===
              effect.supplier_evidence_revision &&
            payload.supplierEvidenceHash === effect.supplier_evidence_hash &&
            outbox.effect_key ===
              `purchase:${operationId}:capture:${requestId}` &&
            (payment.provider === null || payment.provider === "stripe") &&
            typeof payment.provider_payment_id === "string" &&
            /^cs_(test_|live_)[A-Za-z0-9]+$/.test(
              payment.provider_payment_id,
            ) &&
            (!payment.checkout_session_id ||
              payment.checkout_session_id === payment.provider_payment_id),
        );
        if (!proofValid) return { kind: "retry", evidence: currentEvidence };
        const binding: PurchaseBinding = {
          operationId,
          workspaceId: payment.workspace_id,
          orderId: payment.order_id,
          amountMinor: String(payment.amount_minor),
          currency: payment.currency,
        };
        if (
          !payloadMatchesIfPresent(
            payload,
            "workspaceId",
            binding.workspaceId,
          ) ||
          !payloadMatchesIfPresent(payload, "orderId", binding.orderId) ||
          !payloadMatchesIfPresent(
            payload,
            "initiatorUserId",
            payment.initiator_user_id,
          ) ||
          !payloadMatchesIfPresent(payload, "currency", binding.currency) ||
          !payloadMatchesIfPresent(payload, "provider", "stripe") ||
          !payloadMatchesIfPresent(
            payload,
            "providerPaymentId",
            currentEvidence.providerPaymentId ?? "",
          )
        )
          return { kind: "retry", evidence: currentEvidence };
        const selection: Selection = {
          binding,
          evidence: currentEvidence,
          requestId,
          expectedVersion: effect.expected_version as number,
          supplierEvidenceId: effect.supplier_evidence_id as string,
          supplierEvidenceRevision: effect.supplier_evidence_revision as number,
          supplierEvidenceHash: effect.supplier_evidence_hash as string,
        };
        return { kind: "selected" as const, selection };
      });
      if (selected.kind === "lease_lost") return { disposition: "lease_lost" };
      if (selected.kind === "retry")
        return {
          disposition: "retry",
          ...(selected.evidence ? { observedEvidence: selected.evidence } : {}),
        };

      let observation: Awaited<ReturnType<typeof input.observe>>;
      try {
        observation = await input.observe(
          selected.selection.binding,
          selected.selection.evidence,
        );
      } catch {
        return {
          disposition: "retry",
          observedEvidence: selected.selection.evidence,
        };
      }
      const candidate = observation.evidence;
      const proof = observation.fullCapture;
      if (
        !candidate ||
        !proof ||
        proof.provider !== "stripe" ||
        proof.checkoutSessionId !==
          selected.selection.evidence.providerPaymentId ||
        !/^pi_[A-Za-z0-9]+$/.test(proof.paymentIntentId) ||
        !/^ch_[A-Za-z0-9]+$/.test(proof.chargeId) ||
        proof.intentStatus !== "succeeded" ||
        proof.amountMinor !== selected.selection.binding.amountMinor ||
        proof.amountReceivedMinor !== selected.selection.binding.amountMinor ||
        proof.chargeAmountMinor !== selected.selection.binding.amountMinor ||
        !/^\d{1,12}$/.test(proof.refundedMinor) ||
        BigInt(proof.refundedMinor) >
          BigInt(selected.selection.binding.amountMinor) ||
        proof.currency !== selected.selection.binding.currency ||
        candidate.operationId !== selected.selection.binding.operationId ||
        candidate.workspaceId !== selected.selection.binding.workspaceId ||
        candidate.orderId !== selected.selection.binding.orderId ||
        candidate.initiatorUserId !==
          selected.selection.evidence.initiatorUserId ||
        candidate.evidenceId !== selected.selection.evidence.evidenceId ||
        candidate.version !== selected.selection.evidence.version + 1 ||
        candidate.provider !== "stripe" ||
        candidate.providerPaymentId !==
          selected.selection.evidence.providerPaymentId ||
        candidate.amountMinor !== selected.selection.binding.amountMinor ||
        candidate.currency !== selected.selection.binding.currency ||
        candidate.paidMinor !== selected.selection.binding.amountMinor ||
        !/^\d{1,12}$/.test(candidate.refundedMinor) ||
        candidate.refundedMinor !== proof.refundedMinor ||
        !["paid", "partially_refunded", "refunded"].includes(candidate.state)
      )
        return {
          disposition: "retry",
          ...(candidate ? { observedEvidence: candidate } : {}),
        };

      assertServiceCapability(input.capability, "billing.jobs.run");
      try {
        return await db.transaction(async (rawTx) => {
          const tx = rawTx as BillingTransaction;
          const { binding, evidence, requestId } = selected.selection;
          const payment = rows<Row>(
            await tx.execute(
              sql`select * from billing_purchase_payments where operation_id=${binding.operationId} for update`,
            ),
          )[0];
          if (!payment) return { disposition: "retry" as const };
          const effect = rows<Effect>(
            await tx.execute(sql`
            select request_id,kind,amount_minor::text,state,initiator_user_id,expected_version,
              supplier_evidence_id,supplier_evidence_revision,supplier_evidence_hash,provider_effect_id
            from billing_purchase_effects where operation_id=${binding.operationId}
              and request_id=${requestId} for update`),
          )[0];
          const outbox = rows<Outbox>(
            await tx.execute(
              sql`select id,kind,effect_key,payload,state,lease_token,lease_until
              from billing_provider_outbox where id=${input.outboxId}
                and kind='purchase_capture' and state='processing'
                and lease_token=${input.leaseToken} and lease_until > clock_timestamp()
              for update`,
            ),
          )[0];
          if (!outbox) return { disposition: "lease_lost" as const };
          if (
            effect?.kind !== "capture" ||
            effect.amount_minor !== binding.amountMinor ||
            !["pending", "unknown", "confirmed"].includes(effect.state) ||
            effect.initiator_user_id !== evidence.initiatorUserId ||
            effect.expected_version !== selected.selection.expectedVersion ||
            effect.supplier_evidence_id !==
              selected.selection.supplierEvidenceId ||
            effect.supplier_evidence_revision !==
              selected.selection.supplierEvidenceRevision ||
            effect.supplier_evidence_hash !==
              selected.selection.supplierEvidenceHash ||
            outbox?.kind !== "purchase_capture" ||
            outbox.payload?.operationId !== binding.operationId ||
            outbox.payload?.requestId !== requestId ||
            outbox.payload?.expectedVersion !==
              selected.selection.expectedVersion ||
            outbox.payload?.amountMinor !== binding.amountMinor ||
            outbox.payload?.supplierEvidenceId !==
              selected.selection.supplierEvidenceId ||
            outbox.payload?.supplierEvidenceRevision !==
              selected.selection.supplierEvidenceRevision ||
            outbox.payload?.supplierEvidenceHash !==
              selected.selection.supplierEvidenceHash ||
            !payloadMatchesIfPresent(
              outbox.payload,
              "workspaceId",
              binding.workspaceId,
            ) ||
            !payloadMatchesIfPresent(
              outbox.payload,
              "orderId",
              binding.orderId,
            ) ||
            !payloadMatchesIfPresent(
              outbox.payload,
              "initiatorUserId",
              evidence.initiatorUserId,
            ) ||
            !payloadMatchesIfPresent(
              outbox.payload,
              "currency",
              binding.currency,
            ) ||
            !payloadMatchesIfPresent(outbox.payload, "provider", "stripe") ||
            !payloadMatchesIfPresent(
              outbox.payload,
              "providerPaymentId",
              evidence.providerPaymentId ?? "",
            ) ||
            outbox?.effect_key !==
              `purchase:${binding.operationId}:capture:${requestId}` ||
            payment.workspace_id !== binding.workspaceId ||
            payment.order_id !== binding.orderId ||
            String(payment.amount_minor) !== binding.amountMinor ||
            payment.currency !== binding.currency ||
            payment.initiator_user_id !== evidence.initiatorUserId ||
            (payment.provider ?? "stripe") !== evidence.provider ||
            payment.provider_payment_id !== evidence.providerPaymentId ||
            (payment.checkout_session_id !== null &&
              payment.checkout_session_id !== evidence.providerPaymentId)
          )
            return {
              disposition: "retry" as const,
              observedEvidence: map(payment),
            };
          if (payment.evidence_version !== evidence.version)
            return {
              disposition: "retry" as const,
              observedEvidence: map(payment),
            };
          assertServiceCapability(input.capability, "billing.jobs.run");

          const paid = BigInt(payment.paid_minor);
          const refunded = BigInt(payment.refunded_minor);
          const observedRefunded = BigInt(candidate.refundedMinor);
          if (
            effect.state === "confirmed" &&
            paid === BigInt(binding.amountMinor) &&
            refunded <= paid &&
            refunded >= observedRefunded &&
            ["paid", "partially_refunded", "refunded"].includes(payment.state)
          ) {
            const completed = rows<{ id: string }>(
              await tx.execute(sql`
            update billing_provider_outbox set state='completed',lease_token=null,lease_until=null
            where id=${input.outboxId} and kind='purchase_capture' and state='processing'
              and lease_token=${input.leaseToken} and lease_until > clock_timestamp()
            returning id`),
            );
            if (completed.length !== 1)
              throw new CaptureLeaseLostDuringCommit();
            return {
              disposition: "committed_completed" as const,
              evidence: map(payment),
            };
          }
          const nextPaid = maxMinor(BigInt(candidate.paidMinor), paid);
          const nextRefunded = maxMinor(observedRefunded, refunded);
          const pendingRefund = BigInt(payment.pending_refund_minor);
          if (
            nextPaid !== BigInt(binding.amountMinor) ||
            nextRefunded > nextPaid
          )
            return {
              disposition: "retry" as const,
              observedEvidence: map(payment),
            };
          if (pendingRefund > maxMinor(BigInt(0), nextPaid - nextRefunded))
            return {
              disposition: "retry" as const,
              observedEvidence: map(payment),
            };
          const nextState =
            nextRefunded >= nextPaid
              ? "refunded"
              : nextRefunded > BigInt(0)
                ? "partially_refunded"
                : "paid";
          const updated = rows<Row>(
            await tx.execute(sql`
          update billing_purchase_payments set state=${nextState},
            paid_minor=${nextPaid.toString()}, authorized_minor=0,
            refunded_minor=${nextRefunded.toString()},provider='stripe',
            evidence_version=evidence_version+1,updated_at=${candidate.observedAt}
          where operation_id=${binding.operationId} and evidence_version=${evidence.version}
          returning *`),
          )[0];
          if (!updated)
            return {
              disposition: "retry" as const,
              observedEvidence: map(payment),
            };
          assertServiceCapability(input.capability, "billing.jobs.run");
          const confirmedEffect = rows<{ id: string }>(
            await tx.execute(sql`
          update billing_purchase_effects set state='confirmed'
          where operation_id=${binding.operationId} and request_id=${requestId} and kind='capture'
            and initiator_user_id=${evidence.initiatorUserId}
            and expected_version=${selected.selection.expectedVersion}
            and supplier_evidence_id=${selected.selection.supplierEvidenceId}
            and supplier_evidence_revision=${selected.selection.supplierEvidenceRevision}
            and supplier_evidence_hash=${selected.selection.supplierEvidenceHash}
            returning id`),
          );
          if (confirmedEffect.length !== 1)
            throw new Error("Capture effect changed during commit");
          const completed = rows<{ id: string }>(
            await tx.execute(sql`
          update billing_provider_outbox set state='completed',lease_token=null,lease_until=null
          where id=${input.outboxId} and kind='purchase_capture' and state='processing'
            and lease_token=${input.leaseToken} and lease_until > clock_timestamp()
          returning id`),
          );
          if (completed.length !== 1) throw new CaptureLeaseLostDuringCommit();
          return {
            disposition: "committed_completed" as const,
            evidence: map(updated),
          };
        });
      } catch (error) {
        if (error instanceof CaptureLeaseLostDuringCommit)
          return { disposition: "lease_lost" };
        throw error;
      }
    },
  };
  return repository;
}
