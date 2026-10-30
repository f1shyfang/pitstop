import "server-only";

import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createCreativeMediaQuotaEvidencePort } from "./media/media-quota-evidence";
import type {
  MediaQuotaCall,
  MediaQuotaLookup,
  TransactionalMediaUploadQuotaPort,
} from "../application/media-quota-ports";
import type { MediaQuotaTerminalReconciler } from "./media/postgres-media-recovery-repository";

type BillingMediaQuotaMethods = Pick<
  ReturnType<typeof createBillingConsumerRuntime>["mediaQuota"],
  "reserve" | "commit" | "release" | "lookup"
>;

type BillingPrincipal = MediaQuotaCall["principal"];

function workspaceIdForPrincipal(principal: BillingPrincipal): string {
  return principal.kind === "identity"
    ? principal.workspaceId
    : principal.context.workspaceId;
}

function assertBytes(bytes: number, allowZero: boolean): void {
  if (!Number.isSafeInteger(bytes) || bytes < (allowZero ? 0 : 1)) {
    throw new RangeError("Media quota byte count must be a valid exact integer.");
  }
}

function normalizeLookup(
  result: Awaited<ReturnType<BillingMediaQuotaMethods["lookup"]>>,
  reservationId: string,
  workspaceId: string,
): MediaQuotaLookup {
  if (!result) return { state: "absent" };
  if (result.id !== reservationId || result.workspaceId !== workspaceId) {
    return { state: "unknown" };
  }

  switch (result.state) {
    case "held":
    case "committed":
    case "released":
    case "deleted": {
      if (result.actualBytes === null) return { state: result.state };
      if (
        typeof result.actualBytes !== "string" ||
        !/^(0|[1-9]\d{0,15})$/.test(result.actualBytes)
      ) {
        return { state: "unknown" };
      }
      return { state: result.state, actualBytes: result.actualBytes };
    }
    default:
      return { state: "unknown" };
  }
}

/**
 * Adapts Billing's actual caller-supplied-AppTx consumer methods to Creative's
 * upload-only quota port. Billing remains responsible for principal and scope
 * authorization; this adapter never opens a transaction or accepts request JSON.
 */
export function createBillingMediaQuotaPort(
  billing: BillingMediaQuotaMethods,
): TransactionalMediaUploadQuotaPort {
  return {
    reserve: async ({ call, bytes, reservationKey }) => {
      assertBytes(bytes, false);
      const reservation = await billing.reserve(call.tx, call.principal, {
        bytes,
        reservationKey,
      });
      return { id: reservation.id };
    },

    commit: async ({ call, reservationId, actualBytes }) => {
      assertBytes(actualBytes, true);
      await billing.commit(
        call.tx,
        call.principal,
        reservationId,
        actualBytes,
      );
    },

    release: async ({ call, reservationId }) => {
      await billing.release(call.tx, call.principal, reservationId);
    },

    lookup: async ({ call, reservationId }) => {
      try {
        const workspaceId = workspaceIdForPrincipal(call.principal);
        const reservation = await billing.lookup(
          call.tx,
          call.principal,
          reservationId,
        );
        return normalizeLookup(reservation, reservationId, workspaceId);
      } catch {
        return { state: "unknown" };
      }
    },
  };
}

/**
 * Creates the two Creative bindings from one real Billing consumer runtime.
 * Runtime construction is lazy at the composition call site and performs no
 * provider or database IO. Terminal reconciliation trusts only persisted,
 * fenced Creative deletion evidence.
 */
export function createBillingMediaQuotaBindings(): {
  quota: TransactionalMediaUploadQuotaPort;
  terminalQuotaReconcile: MediaQuotaTerminalReconciler;
} {
  const evidence = createCreativeMediaQuotaEvidencePort();
  const billing = createBillingConsumerRuntime({
    verifyAndAuditTerminalUpload: evidence.verifyAndAuditTerminalUpload,
  });

  return {
    quota: createBillingMediaQuotaPort(billing.mediaQuota),
    terminalQuotaReconcile: (tx, facts) =>
      billing.mediaQuota.reconcileVerifiedUpload(tx, facts),
  };
}
