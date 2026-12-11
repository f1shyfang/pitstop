import type { CreativeExistingEffect } from "../infrastructure/postgres-creative-repository";
import { pilotExistingEffectIsEligible } from "./pilot-existing-effect-policy";

export type ExistingEffectJob = {
  id: string;
  execution_state: string;
  settlement_state: string;
  provider_key: string | null;
  provider_external_id: string | null;
  reservation_id: string | null;
  generation_funding_protocol?: string | null;
  pilot_action_operation_id?: string | null;
  has_pilot_action_binding?: boolean;
  has_captured_output_deletion?: boolean;
  reserve_intent_at: Date | string | null;
  materialization_intents: Record<string, Record<string, unknown>>;
  output_quota_key?: string | null;
  output_quota_reservation_id?: string | null;
  output_quota_state?: string;
  has_terminal_failure_receipt?: boolean;
};

export type ExistingEffectWork = { kind: string; operation_key: string };

/** Only persisted, fenced work may use the internal completion path after membership revocation. */
export function existingEffectIsEligible(
  job: ExistingEffectJob,
  work: ExistingEffectWork,
  effect: CreativeExistingEffect,
) {
  if (
    job.generation_funding_protocol != null ||
    job.pilot_action_operation_id != null
  )
    return pilotExistingEffectIsEligible(job, work, effect);
  const operation = (name: string) =>
    work.operation_key === `creative:${job.id}:${name}`;
  const reconciliation = (name: string) =>
    work.operation_key === `creative:${job.id}:reconcile:${name}`;
  const providerEffect =
    ["submitting", "running", "materializing", "reconciling"].includes(
      job.execution_state,
    ) &&
    Boolean(job.provider_key || job.provider_external_id) &&
    ["dispatch", "reconcile"].includes(work.kind) &&
    (operation("dispatch") ||
      reconciliation("provider") ||
      reconciliation("settlement"));
  const settlementOperation =
    (work.kind === "capture" && operation("capture")) ||
    (work.kind === "release" && operation("release")) ||
    (work.kind === "reconcile" && reconciliation("settlement"));
  const financialEffect =
    Boolean(job.reservation_id) &&
    ((((job.execution_state === "output_verified" &&
      ["capture_pending", "reconciling"].includes(job.settlement_state)) ||
      (["failed_definitive", "cancelled_confirmed"].includes(
        job.execution_state,
      ) &&
        ["release_pending", "reconciling"].includes(job.settlement_state))) &&
      settlementOperation) ||
      (job.execution_state === "queued" &&
        job.settlement_state === "reserved" &&
        work.kind === "dispatch" &&
        operation("dispatch")));
  const settlementRecorded =
    Boolean(job.reservation_id) &&
    ((job.settlement_state === "captured" &&
      job.execution_state === "output_verified" &&
      settlementOperation) ||
      (job.settlement_state === "released" &&
        ["failed_definitive", "cancelled_confirmed"].includes(
          job.execution_state,
        ) &&
        settlementOperation));
  const reserveEffect =
    Boolean(job.reserve_intent_at) &&
    ["reserve_pending", "reconciling"].includes(job.settlement_state) &&
    ["reserve", "reconcile"].includes(work.kind) &&
    (operation("reserve") || reconciliation("reserve"));
  const deniedReserve =
    !job.reservation_id &&
    job.execution_state === "failed_definitive" &&
    job.settlement_state === "none" &&
    ["reserve", "reconcile"].includes(work.kind) &&
    Boolean(job.reserve_intent_at) &&
    (operation("reserve") || reconciliation("reserve"));
  const reserveRecorded =
    Boolean(job.reservation_id && job.reserve_intent_at) &&
    job.settlement_state === "reserved" &&
    work.kind === "reserve" &&
    operation("reserve");
  const capturedCleanup =
    job.has_captured_output_deletion === true &&
    job.execution_state === "output_verified" &&
    job.settlement_state === "captured" &&
    ["pending", "complete"].includes(
      String(job.materialization_intents?.["0"]?.cleanupState),
    );
  const cleanupEffect =
    work.kind === "cleanup" &&
    work.operation_key === `creative:${job.id}:output-cleanup` &&
    (capturedCleanup ||
      (["failed_definitive", "cancelled_confirmed"].includes(
        job.execution_state,
      ) &&
        (Object.values(job.materialization_intents ?? {}).some(
          (intent) =>
            intent.cleanupState === "pending" ||
            intent.cleanupState === "complete",
        ) ||
          (["release_pending", "unknown"].includes(
            job.output_quota_state ?? "",
          ) &&
            job.output_quota_key === `creative:output:${job.id}`))));
  const queuedReservation =
    Boolean(job.reservation_id) &&
    job.execution_state === "queued" &&
    job.settlement_state === "reserved" &&
    work.kind === "dispatch" &&
    operation("dispatch");
  const terminalDecisionCompletion =
    job.has_terminal_failure_receipt === true &&
    job.execution_state === "failed_definitive" &&
    ["release_pending", "none"].includes(job.settlement_state) &&
    ["dispatch", "reconcile"].includes(work.kind) &&
    (operation("dispatch") ||
      reconciliation("provider") ||
      reconciliation("settlement"));

  if (effect === "provider_result") return providerEffect;
  if (effect === "reserve_result")
    return (
      (reserveEffect || deniedReserve) &&
      ["reserve", "reconcile"].includes(work.kind)
    );
  if (effect === "settlement")
    return (financialEffect || settlementRecorded) && settlementOperation;
  if (effect === "terminal_failure")
    return (
      providerEffect ||
      reserveEffect ||
      deniedReserve ||
      financialEffect ||
      queuedReservation
    );
  if (effect === "output_cleanup") return cleanupEffect;
  if (effect === "output_quota_result")
    return (
      job.output_quota_key === `creative:output:${job.id}` &&
      [
        "reserve_pending",
        "unknown",
        "reserved",
        "commit_pending",
        "committed",
      ].includes(job.output_quota_state ?? "") &&
      ["dispatch", "reconcile"].includes(work.kind) &&
      (operation("dispatch") || reconciliation("output-quota"))
    );
  if (effect === "claim_existing_work")
    return (
      providerEffect ||
      financialEffect ||
      settlementRecorded ||
      reserveEffect ||
      deniedReserve ||
      reserveRecorded ||
      cleanupEffect ||
      queuedReservation ||
      terminalDecisionCompletion
    );
  if (effect === "outbox_complete")
    return (
      providerEffect ||
      financialEffect ||
      settlementRecorded ||
      reserveEffect ||
      deniedReserve ||
      reserveRecorded ||
      cleanupEffect ||
      queuedReservation ||
      terminalDecisionCompletion
    );
  return (
    providerEffect ||
    financialEffect ||
    settlementRecorded ||
    reserveEffect ||
    deniedReserve ||
    reserveRecorded ||
    cleanupEffect ||
    queuedReservation ||
    terminalDecisionCompletion
  );
}
