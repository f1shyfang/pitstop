import {
  MAX_PILOT_UNITS,
  PilotAccountingError,
  parsePilotUnits,
} from "../domain/pilot-accounting";
import type { PilotCapacityMeter, PilotTotals } from "./pilot-ports";
import { PILOT_CAPACITY_METERS } from "./pilot-ports";

export type PilotBaselineTransition =
  | Readonly<{
      kind: "admit";
      grantState: "active";
      mutationBindingReady: true;
      allocationId: string;
      lifecycleGeneration: string;
      units: string;
    }>
  | Readonly<{
      kind: "restore";
      grantState: "active";
      mutationBindingReady: true;
      allocationId: string;
      lifecycleGeneration: string;
      units: string;
    }>
  | Readonly<{
      kind: "capture_held";
      allocationId: string;
      lifecycleGeneration: string;
      effectId: string;
      units: string;
      /** Amount reconstructed from the opening entry and immutable effects. */
      representedUnits: string;
    }>
  | Readonly<{
      kind: "release_used" | "release_held";
      allocationId: string;
      lifecycleGeneration: string;
      effectId: string;
      units: string;
      /** Amount reconstructed from the opening entry and immutable effects. */
      representedUnits: string;
    }>
  | Readonly<{ kind: "replay"; effectId: string }>;

export type PilotBaselineAccountingResult = Readonly<{
  totals: PilotTotals;
  overLimit: boolean | null;
  remaining: string | null;
}>;

/**
 * Capacity-only transition arithmetic. Callers must construct the transition from
 * locked persisted allocation/effect proof; this function is never authorization.
 */
export function applyPilotBaselineTransition(input: {
  meter: PilotCapacityMeter;
  limit: string;
  totals: PilotTotals;
  transition: PilotBaselineTransition;
}): PilotBaselineAccountingResult {
  if (!PILOT_CAPACITY_METERS.includes(input.meter))
    throw new PilotAccountingError("lifetime_meter_not_supported");
  const limit = bounded(input.limit);
  const current = input.totals;
  const transition = input.transition;
  const { used, held } = nextQuantities(current, transition);

  if (current.state === "unavailable") {
    if (transition.kind === "admit" || transition.kind === "restore")
      throw new PilotAccountingError("opening_baseline_unavailable");
    const totals: PilotTotals = {
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: used,
      knownHeldLowerBound: held,
      reason: current.reason,
    };
    return { totals, overLimit: null, remaining: null };
  }

  const currentUsed = bounded(current.used);
  const currentHeld = bounded(current.held);
  const currentTotal = currentUsed + currentHeld;
  const nextUsed = bounded(used);
  const nextHeld = bounded(held);
  const nextTotal = nextUsed + nextHeld;
  if (
    transition.kind === "capture_held" ||
    transition.kind === "release_used" ||
    transition.kind === "release_held"
  ) {
    const requested = bounded(transition.units);
    const represented = bounded(transition.representedUnits);
    if (
      represented > requested ||
      (current.state === "verified" && represented !== requested)
    )
      throw new PilotAccountingError("invalid_transition_proof");
  }
  if (currentTotal > MAX_PILOT_UNITS || nextTotal > MAX_PILOT_UNITS)
    throw new PilotAccountingError("units_out_of_range");

  if (transition.kind === "replay") {
    if (nextUsed !== currentUsed || nextHeld !== currentHeld)
      throw new PilotAccountingError("replay_changed_totals");
  } else if (transition.kind === "admit" || transition.kind === "restore") {
    if (
      transition.grantState !== "active" ||
      transition.mutationBindingReady !== true
    )
      throw new PilotAccountingError("capacity_binding_unavailable");
    if (currentTotal > limit)
      throw new PilotAccountingError("over_limit_admission_denied");
    if (nextTotal > limit) throw new PilotAccountingError("admission_denied");
  } else {
    if (nextTotal > currentTotal)
      throw new PilotAccountingError("nonincreasing_transition_required");
    if (currentTotal <= limit && nextTotal > limit)
      throw new PilotAccountingError("admission_denied");
  }

  const totals: PilotTotals = {
    state: "verified",
    used: nextUsed.toString(),
    held: nextHeld.toString(),
    knownUsedLowerBound: nextUsed.toString(),
    knownHeldLowerBound: nextHeld.toString(),
  };
  const overLimit = nextTotal > limit;
  return {
    totals,
    overLimit,
    remaining: (overLimit ? BigInt(0) : limit - nextTotal).toString(),
  };
}

function nextQuantities(
  current: PilotTotals,
  transition: PilotBaselineTransition,
): { used: string; held: string } {
  const used = bounded(
    current.state === "verified" ? current.used : current.knownUsedLowerBound,
  );
  const held = bounded(
    current.state === "verified" ? current.held : current.knownHeldLowerBound,
  );
  if (transition.kind === "replay") {
    requireUuid(transition.effectId);
    return { used: used.toString(), held: held.toString() };
  }
  requireUuid(transition.allocationId);
  const generation = bounded(transition.lifecycleGeneration);
  if (generation === BigInt(0))
    throw new PilotAccountingError("invalid_transition_proof");
  const amount = bounded(transition.units);
  if (amount === BigInt(0)) throw new PilotAccountingError("invalid_units");
  if (transition.kind === "admit" || transition.kind === "restore") {
    return {
      used: used.toString(),
      held: (held + amount).toString(),
    };
  }
  requireUuid(transition.effectId);
  const represented =
    transition.kind === "capture_held" ||
    transition.kind === "release_used" ||
    transition.kind === "release_held"
      ? bounded(transition.representedUnits)
      : null;
  if (represented !== null && represented > amount)
    throw new PilotAccountingError("invalid_transition_proof");
  if (transition.kind === "capture_held") {
    if (represented === null || represented > held)
      throw new PilotAccountingError("capacity_underflow");
    return {
      used: (used + represented).toString(),
      held: (held - represented).toString(),
    };
  }
  if (transition.kind === "release_used") {
    if (represented === null || represented > used)
      throw new PilotAccountingError("capacity_underflow");
    return {
      used: (used - represented).toString(),
      held: held.toString(),
    };
  }
  if (represented === null || represented > held)
    throw new PilotAccountingError("capacity_underflow");
  return {
    used: used.toString(),
    held: (held - represented).toString(),
  };
}

function bounded(value: string): bigint {
  return parsePilotUnits(value, {
    allowZero: true,
    maximum: MAX_PILOT_UNITS,
  });
}

function requireUuid(value: string): void {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new PilotAccountingError("invalid_transition_proof");
}
