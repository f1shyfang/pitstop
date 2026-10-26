import type { AppTxExecutor } from "../infrastructure/drizzle-repository";
import type { ProviderResult } from "../infrastructure/providers/shared";
import type { IntelligenceBillingPort } from "./research";

export type InvalidationEvent = {
  id: string;
  workspaceId: string;
  generation: number;
  eventType: "corrected" | "redacted";
  evidenceId: string | null;
  insightId: string | null;
  destination: string;
};

export interface IntelligenceInvalidationConsumer {
  /** Must apply accept/revoke/cancel semantics in this same AppTx. */
  deliver(
    tx: AppTxExecutor,
    event: InvalidationEvent,
  ): Promise<{ receiptId: string; appliedGeneration: number }>;
}

export type ResearchProviderPorts = {
  discover(input: {
    type: string;
    query?: string;
    competitors: Array<{
      id: string;
      version: number;
      meta_page_id: string | null;
    }>;
    signal: AbortSignal;
  }): Promise<{
    results: Array<{
      result: ProviderResult;
      target?: { id: string; version: number };
    }>;
    /** Usage references returned by provider-side billing/usage reports. */
    verifiedUsageReferences: string[];
  }>;
};

/**
 * Lifecycle boundary shared by the worker and test adapters. The caller supplies
 * Identity-fenced transactions and repository state transitions; this factory
 * owns billing settlement/reconciliation ordering and durable consumer ack order.
 */
export function createResearchWorker<TEvent extends InvalidationEvent>(input: {
  billing: IntelligenceBillingPort | null;
  consumers: IntelligenceInvalidationConsumer;
  providerPorts: ResearchProviderPorts;
}) {
  return {
    discover: input.providerPorts.discover,
    async captureAndCommit<T>(args: {
      tx: AppTxExecutor;
      reservationId: string;
      usageReferences: string[];
      isCommitted: (result: T) => boolean;
      commit: () => Promise<T>;
    }): Promise<T> {
      if (!input.billing) throw new Error("billing_adapter_unavailable");
      const references = [...new Set(args.usageReferences)];
      if (
        !references.length ||
        references.some((reference) => !reference || reference.length > 256)
      )
        throw new Error("verified_usage_unavailable");
      const result = await args.commit();
      if (!args.isCommitted(result)) return result;
      await input.billing.capture(
        args.tx,
        args.reservationId,
        references.join(",").slice(0, 256),
      );
      return result;
    },

    /** Persist valid observations while leaving settlement explicitly unknown. */
    async commitWithUnknownSettlement<T>(commit: () => Promise<T>): Promise<T> {
      // Unknown settlement is deliberately never inferred as free, settled, or
      // safe to release. This port performs no Billing operation.
      return commit();
    },

    async reconcileFailure<T>(args: {
      tx: AppTxExecutor;
      reservationId: string;
      markFailed: (
        billingState: "settled" | "released" | "unknown",
      ) => Promise<T>;
    }): Promise<T> {
      let billingState: "settled" | "released" | "unknown" = "unknown";
      try {
        if (!input.billing) return args.markFailed("unknown");
        const outcome = await input.billing.reconcile(
          args.tx,
          args.reservationId,
        );
        if (outcome === "settled") billingState = "settled";
        else if (outcome === "release_safe") {
          await input.billing.release(
            args.tx,
            args.reservationId,
            "verified_not_dispatched",
          );
          billingState = "released";
        }
      } catch {
        billingState = "unknown";
      }
      return args.markFailed(billingState);
    },

    async deliverAndAcknowledge<T extends TEvent>(args: {
      tx: AppTxExecutor;
      event: T;
      acknowledge: (receipt: {
        receiptId: string;
        appliedGeneration: number;
      }) => Promise<boolean>;
    }): Promise<boolean> {
      const receipt = await input.consumers.deliver(args.tx, args.event);
      if (
        !receipt.receiptId ||
        receipt.receiptId.length > 256 ||
        !Number.isInteger(receipt.appliedGeneration) ||
        receipt.appliedGeneration < args.event.generation
      )
        throw new Error("invalidation_receipt_invalid");
      return args.acknowledge(receipt);
    },
  };
}
