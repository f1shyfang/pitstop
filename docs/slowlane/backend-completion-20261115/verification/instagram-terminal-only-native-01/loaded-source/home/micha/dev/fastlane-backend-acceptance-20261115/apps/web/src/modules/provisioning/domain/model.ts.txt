export const provisioningPlatforms = ["tiktok", "instagram"] as const;
export type ProvisioningPlatform = (typeof provisioningPlatforms)[number];

export type OfferAvailability = "local" | "indicative";
export type FulfillmentState =
  | "pending"
  | "submitted"
  | "accepted"
  | "fulfilled"
  | "cancelled"
  | "rejected"
  | "expired";
export type PaymentState =
  | "pending"
  | "confirmed"
  | "failed"
  | "refund_pending"
  | "refunded";
export type RecoveryState =
  | "clear"
  | "confirmation_pending"
  | "reconciliation_required";

export type ProvisioningOffer = {
  id: string;
  platform: ProvisioningPlatform;
  version: number;
  attributes: Record<string, string | number | boolean>;
  priceMinor: number;
  currency: string;
  availableCount: number;
  verifiedAt: string;
  validUntil: string;
  availability: OfferAvailability;
};

export type ProvisioningOrder = {
  id: string;
  workspaceId: string;
  offerId: string;
  offerVersion: number;
  quotedPriceMinor: number;
  currency: string;
  fulfillment: FulfillmentState;
  payment: PaymentState;
  recovery: RecoveryState;
  cancelRequestedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type ProvisioningAssignment = {
  id: string;
  orderId: string;
  unitId: string;
  platform: ProvisioningPlatform;
  state: "active" | "released";
  version: number;
  createdAt: string;
  releasedAt: string | null;
};

export type ActorContext = {
  actorId: string;
  workspaceId: string;
  role: "owner" | "member";
};

export type CursorPage<T> = { items: T[]; nextCursor: string | null };
