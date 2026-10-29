import type { PlanningScope } from "../domain/contracts";

export interface PlanningAudiencePort<Tx> {
  list(
    scope: PlanningScope,
  ): Promise<
    Array<{ id: string; label: string; version: number; active: boolean }>
  >;
  get(
    scope: PlanningScope,
    audienceId: string,
  ): Promise<{
    id: string;
    label: string;
    version: number;
    active: boolean;
    context?: string;
  } | null>;
  createInTransaction(
    tx: Tx,
    scope: PlanningScope,
    command: { label: string; idempotencyKey: string },
  ): Promise<{ id: string; label: string; version: number }>;
  renameInTransaction(
    tx: Tx,
    scope: PlanningScope,
    command: {
      id: string;
      label: string;
      expectedVersion: number;
      idempotencyKey: string;
    },
  ): Promise<{ id: string; label: string; version: number }>;
  archiveInTransaction(
    tx: Tx,
    scope: PlanningScope,
    command: { id: string; expectedVersion: number; idempotencyKey: string },
  ): Promise<void>;
}

export interface PlanningAccountPort {
  list(
    scope: PlanningScope,
    kind: "organic" | "paid",
  ): Promise<{
    available: boolean;
    items: Array<{
      id: string;
      label: string;
      connected: boolean;
      usable: boolean;
      version: string;
    }>;
  }>;
  validate(
    scope: PlanningScope,
    refs: Array<{ kind: "organic" | "paid"; id: string }>,
  ): Promise<
    Array<{
      kind: "organic" | "paid";
      id: string;
      version: string;
      connected: boolean;
      usable: boolean;
    }>
  >;
  validateRelayPlace(
    scope: PlanningScope,
    place: string,
  ): Promise<"compatible" | "missing" | "unavailable">;
}

export interface PlanningCalendarPort {
  readMonth(
    scope: PlanningScope,
    input: { monthStart: string; monthEnd: string; cursor: string | null },
  ): Promise<{
    available: boolean;
    items: Array<{
      source: "publishing";
      id: string;
      campaignId: string | null;
      scheduledAt: string;
      status: "draft" | "scheduled" | "needs_you";
      title: string;
      accountRef: { kind: "organic"; id: string };
      sourceVersion: string;
      href: string;
    }>;
    nextCursor: string | null;
  }>;
}

export interface PlanningBrandContextPort {
  getAuthorizedSummary(
    scope: PlanningScope,
  ): Promise<{ brandId: string; version: string; summary: string } | null>;
}

export interface PlanningCreativeMediaPort {
  authorizeCompletedMedia(
    scope: PlanningScope,
    mediaIds: string[],
  ): Promise<boolean>;
}

export interface PlanningEntitlementPort {
  authorize(
    scope: PlanningScope,
    action: "relay.chat" | "relay.angle_suggestion",
  ): Promise<"allowed" | "denied" | "unavailable">;
}
