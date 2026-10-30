import type { AppTx } from "@/lib/db";
import type { BillingConsumerPrincipal } from "@/modules/billing/infrastructure/consumer-runtime";

/**
 * Quota boundary for user-uploaded media only. Every operation is bound to the
 * caller's current Identity transaction and the principal authorized in it.
 * Generation output continues to use the legacy tx-less MediaQuotaPort.
 */
export type MediaQuotaCall = Readonly<{
  tx: AppTx;
  principal: BillingConsumerPrincipal;
}>;

export type MediaQuotaReservationState =
  | "held"
  | "committed"
  | "released"
  | "deleted"
  | "absent"
  | "unknown";

export type MediaQuotaLookup = Readonly<{
  state: MediaQuotaReservationState;
  actualBytes?: string;
}>;

export interface TransactionalMediaUploadQuotaPort {
  reserve(input: {
    call: MediaQuotaCall;
    bytes: number;
    reservationKey: string;
  }): Promise<{ id: string }>;
  commit(input: {
    call: MediaQuotaCall;
    reservationId: string;
    actualBytes: number;
  }): Promise<void>;
  release(input: {
    call: MediaQuotaCall;
    reservationId: string;
  }): Promise<void>;
  lookup(input: {
    call: MediaQuotaCall;
    reservationId: string;
  }): Promise<MediaQuotaLookup>;
}
