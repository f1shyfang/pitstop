import type { CreativeExistingEffect } from "../infrastructure/postgres-creative-repository";
import type {
  ExistingEffectJob,
  ExistingEffectWork,
} from "./existing-effect-policy";

/** Pure policy only; AppCreativeSql supplies the locked persisted binding, not an API flag. */
export function pilotExistingEffectIsEligible(
  job: ExistingEffectJob,
  work: ExistingEffectWork,
  effect: CreativeExistingEffect,
): boolean {
  if (
    job.generation_funding_protocol !== "pilot_creative_v1" ||
    job.reservation_id !== null ||
    !job.pilot_action_operation_id ||
    job.has_pilot_action_binding !== true
  )
    return false;
  const operation = (name: string) =>
    work.operation_key === `creative:${job.id}:${name}`;
  const reconciliation = (name: string) =>
    work.operation_key === `creative:${job.id}:reconcile:${name}`;
  const settlementKey =
    (work.kind === "capture" && operation("capture")) ||
    (work.kind === "release" && operation("release")) ||
    (work.kind === "reconcile" && reconciliation("settlement"));
  const settlement =
    settlementKey &&
    ((job.execution_state === "output_verified" &&
      ["capture_pending", "captured", "reconciling"].includes(
        job.settlement_state,
      )) ||
      (["failed_definitive", "cancelled_confirmed"].includes(
        job.execution_state,
      ) &&
        ["release_pending", "released", "reconciling"].includes(
          job.settlement_state,
        )));
  const queued =
    job.execution_state === "queued" &&
    job.settlement_state === "reserved" &&
    work.kind === "dispatch" &&
    operation("dispatch");
  const provider =
    ["submitting", "running", "materializing", "reconciling"].includes(
      job.execution_state,
    ) &&
    Boolean(job.provider_key || job.provider_external_id) &&
    ["dispatch", "reconcile"].includes(work.kind) &&
    (operation("dispatch") ||
      reconciliation("provider") ||
      reconciliation("settlement"));
  const cleanup =
    work.kind === "cleanup" &&
    work.operation_key === `creative:${job.id}:output-cleanup` &&
    ((job.has_captured_output_deletion === true &&
      job.execution_state === "output_verified" &&
      job.settlement_state === "captured" &&
      ["pending", "complete"].includes(
        String(job.materialization_intents?.["0"]?.cleanupState),
      )) ||
      (["failed_definitive", "cancelled_confirmed"].includes(
        job.execution_state,
      ) &&
        Object.values(job.materialization_intents ?? {}).some(
          (intent) =>
            intent.cleanupState === "pending" ||
            intent.cleanupState === "complete",
        )));
  const terminalCompletion =
    job.has_terminal_failure_receipt === true &&
    job.execution_state === "failed_definitive" &&
    job.settlement_state === "release_pending" &&
    ["dispatch", "reconcile"].includes(work.kind) &&
    (operation("dispatch") ||
      reconciliation("provider") ||
      reconciliation("settlement"));
  if (effect === "provider_result") return provider;
  if (effect === "settlement") return settlement;
  if (effect === "terminal_failure") return queued || provider || settlement;
  if (effect === "output_cleanup") return cleanup;
  if (
    effect === "worker_read" ||
    effect === "claim_existing_work" ||
    effect === "outbox_complete"
  )
    return queued || provider || settlement || cleanup || terminalCompletion;
  return false;
}
