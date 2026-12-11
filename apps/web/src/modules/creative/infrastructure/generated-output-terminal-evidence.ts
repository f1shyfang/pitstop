import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type { GeneratedOutputIntent } from "@/modules/billing/application/generated-output-quota";
import type {
  GeneratedOutputAccountingProof,
  GeneratedOutputClaim,
  GeneratedOutputTerminalEvidenceBinding,
  GeneratedOutputTerminalFunding,
  PilotCreativeTerminalFunding,
} from "@/modules/billing/application/generated-output-terminal";
import type { CreativeSqlTransaction } from "./postgres-creative-repository";

export type GenerationReceiptType =
  | "dispatch_intent"
  | "provider_observation"
  | "never_dispatched"
  | "output_rejected"
  | "output_put_intent"
  | "output_put_confirmed"
  | "output_put_failed"
  | "output_put_unknown"
  | "output_delete_intent"
  | "output_delete_confirmed"
  | "terminal_proof";

export type GenerationReceiptInsert = Readonly<{
  workspaceId: string;
  jobId: string;
  receiptType: GenerationReceiptType;
  claimFence: number;
  payload: Record<string, unknown>;
  attemptKey?: string;
  providerKey?: string;
  providerClientRef?: string;
  providerExternalId?: string;
  objectKey?: string;
  objectVersion?: string;
  providerRequestId?: string;
}>;

function stable(value: unknown): string {
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
    .join(",")}}`;
}

export function generationReceiptHash(input: GenerationReceiptInsert): string {
  const { payload, claimFence: _claimFence, ...binding } = input;
  const { leaseToken: _leaseToken, ...stableBinding } =
    binding as typeof binding & { leaseToken?: string };
  return createHash("sha256")
    .update(stable({ ...stableBinding, payload }))
    .digest("hex");
}

export function generationAggregateReceiptHash(
  payload: Record<string, unknown>,
): string {
  return createHash("sha256").update(stable(payload)).digest("hex");
}

/** Append a receipt only for the live token, expiry, and monotonic claim fence. */
export async function appendCreativeGenerationReceipt(
  tx: CreativeSqlTransaction,
  input: GenerationReceiptInsert & { leaseToken: string },
): Promise<{ id: string; receiptHash: string }> {
  if (!Number.isSafeInteger(input.claimFence) || input.claimFence < 1)
    throw new Error("Creative generation claim fence is invalid.");
  if (
    input.receiptType === "never_dispatched" &&
    (input.providerKey || input.providerExternalId || input.attemptKey)
  )
    throw new Error("Never-dispatched proof cannot contain provider identity.");
  const receiptHash = generationReceiptHash(input);
  const [job] = await tx.unsafe<{
    id: string;
    actor_id: string;
    input_hash: string;
    provider_key: string | null;
    provider_external_id: string | null;
    input_snapshot: Record<string, unknown>;
    capability_version: string | null;
    execution_state: string;
    settlement_state: string;
    output_quota_state: string;
    provider_client_ref: string;
    operation: string;
  }>(
    `SELECT j.id,j.actor_id,j.input_hash,j.input_snapshot,j.provider_key,j.provider_external_id,
        j.provider_client_ref,j.operation,j.execution_state,j.settlement_state,j.output_quota_state,
        q.capability_version
      FROM creative_jobs j JOIN creative_quotes q
        ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
      WHERE j.workspace_id=$1 AND j.id=$2
      AND j.lease_token=$3 AND j.lease_until IS NOT NULL AND j.lease_until>clock_timestamp() AND j.claim_fence=$4 FOR UPDATE OF j`,
    [input.workspaceId, input.jobId, input.leaseToken, input.claimFence],
  );
  if (!job) throw new Error("Creative generation claim is stale.");
  if (
    input.payload.workspaceId !== input.workspaceId ||
    input.payload.jobId !== input.jobId ||
    input.payload.actorId !== job.actor_id ||
    input.payload.inputHash !== job.input_hash ||
    input.payload.operation !== job.operation
  )
    throw new Error(
      "Creative generation receipt does not bind the original job snapshot.",
    );
  const [existing] = await tx.unsafe<{ id: string; receipt_hash: string }>(
    `SELECT id,receipt_hash FROM creative_generation_receipts
      WHERE workspace_id=$1 AND job_id=$2 AND receipt_type=$3
        AND attempt_key IS NOT DISTINCT FROM $4
      FOR UPDATE`,
    [
      input.workspaceId,
      input.jobId,
      input.receiptType,
      input.attemptKey ?? null,
    ],
  );
  if (existing) {
    if (existing.receipt_hash !== receiptHash)
      throw new Error(
        "Creative generation receipt conflicts with prior evidence.",
      );
    return { id: existing.id, receiptHash };
  }
  const prior = await tx.unsafe<{
    receipt_type: GenerationReceiptType;
    attempt_key: string | null;
    id: string;
    provider_key: string | null;
    provider_client_ref: string | null;
    provider_external_id: string | null;
    object_key: string | null;
    object_version: string | null;
    payload: Record<string, unknown>;
  }>(
    `SELECT id,receipt_type,attempt_key,provider_key,provider_client_ref,provider_external_id,
        object_key,object_version,payload FROM creative_generation_receipts
      WHERE workspace_id=$1 AND job_id=$2 ORDER BY receipt_sequence FOR UPDATE`,
    [input.workspaceId, input.jobId],
  );
  const has = (type: GenerationReceiptType) =>
    prior.some((row) => row.receipt_type === type);
  const dispatchRelated = [
    "dispatch_intent",
    "provider_observation",
    "output_put_intent",
    "output_put_confirmed",
    "output_put_failed",
    "output_put_unknown",
    "output_rejected",
  ].includes(input.receiptType);
  if (dispatchRelated && has("never_dispatched"))
    throw new Error(
      "Dispatch exclusion is terminal; no later provider or PUT effect is allowed.",
    );
  if (
    [
      "dispatch_intent",
      "provider_observation",
      "output_put_intent",
      "output_put_confirmed",
      "output_put_failed",
      "output_put_unknown",
      "output_rejected",
    ].includes(input.receiptType) &&
    ["captured", "released"].includes(job.settlement_state)
  )
    throw new Error(
      "Financially terminal Creative work cannot start or resolve a provider/PUT effect.",
    );
  if (input.receiptType === "never_dispatched") {
    if (
      has("dispatch_intent") ||
      has("provider_observation") ||
      has("output_put_intent") ||
      job.provider_key ||
      job.provider_external_id ||
      job.settlement_state !== "reserved"
    )
      throw new Error(
        "Never-dispatched proof conflicts with persisted provider work.",
      );
    if (
      input.payload.workspaceId !== input.workspaceId ||
      input.payload.jobId !== input.jobId ||
      input.payload.actorId !== job.actor_id ||
      input.payload.inputHash !== job.input_hash ||
      input.payload.operation !== job.operation
    )
      throw new Error(
        "Never-dispatched receipt does not bind the original Creative job.",
      );
  }
  if (input.receiptType === "dispatch_intent") {
    if (
      job.settlement_state !== "reserved" ||
      has("dispatch_intent") ||
      has("provider_observation") ||
      has("output_put_intent") ||
      !input.providerKey ||
      !input.providerClientRef
    )
      throw new Error(
        "Provider dispatch is not eligible or lacks its bound identity.",
      );
    if (
      input.payload.actorId !== job.actor_id ||
      input.payload.inputHash !== job.input_hash ||
      input.payload.operation !== job.operation ||
      typeof input.payload.modelVersion !== "string" ||
      !input.payload.modelVersion ||
      input.payload.modelVersion !== job.capability_version ||
      input.payload.model !== job.input_snapshot.model ||
      input.providerClientRef !== job.provider_client_ref ||
      input.payload.clientReference !== job.provider_client_ref
    )
      throw new Error(
        "Provider dispatch intent differs from the locked job snapshot.",
      );
  }
  if (input.receiptType === "provider_observation") {
    if (
      !input.attemptKey ||
      !has("dispatch_intent") ||
      !input.providerKey ||
      !input.providerClientRef ||
      !input.providerExternalId ||
      input.providerClientRef !== job.provider_client_ref ||
      typeof input.payload.modelVersion !== "string" ||
      !input.payload.modelVersion ||
      input.payload.modelVersion !== job.capability_version ||
      typeof input.payload.status !== "string" ||
      input.payload.authenticated !== true ||
      input.payload.actorId !== job.actor_id ||
      input.payload.inputHash !== job.input_hash ||
      input.payload.workspaceId !== input.workspaceId ||
      input.payload.jobId !== input.jobId ||
      input.payload.operation !== job.operation ||
      typeof input.payload.observedAt !== "string" ||
      !Number.isSafeInteger(input.payload.outputCount) ||
      Number(input.payload.outputCount) < 0 ||
      Number(input.payload.outputCount) > 100_000
    )
      throw new Error(
        "Provider observation lacks a stable ID or matching dispatch binding.",
      );
    if (job.provider_key && job.provider_key !== input.providerKey)
      throw new Error("Provider observation differs from the job provider.");
    if (
      job.provider_external_id &&
      job.provider_external_id !== input.providerExternalId
    )
      throw new Error(
        "Provider observation differs from the persisted provider operation.",
      );
  }
  if (input.receiptType === "output_rejected") {
    const observation = prior.find(
      (row) =>
        row.receipt_type === "provider_observation" &&
        row.id === input.payload.providerObservationReceiptId,
    );
    const allowedReasons = new Set([
      "OUTPUT_COUNT_INVALID",
      "OUTPUT_URL_INVALID",
      "OUTPUT_TOO_LARGE",
      "OUTPUT_MIME_UNSUPPORTED",
      "OUTPUT_VERIFICATION_FAILED",
      "OUTPUT_DIMENSIONS_INVALID",
      "OUTPUT_DURATION_INVALID",
      "OUTPUT_STORAGE_REJECTED",
    ]);
    if (
      !input.attemptKey ||
      !observation ||
      observation.payload.status !== "succeeded" ||
      observation.provider_key !== input.providerKey ||
      observation.provider_client_ref !== input.providerClientRef ||
      observation.provider_external_id !== input.providerExternalId ||
      observation.payload.modelVersion !== input.payload.modelVersion ||
      observation.payload.modelVersion !== job.capability_version ||
      observation.payload.outputCount !== input.payload.outputCount ||
      !allowedReasons.has(String(input.payload.reasonCode)) ||
      input.payload.providerObservationReceiptId !== observation.id ||
      prior.some(
        (row) =>
          row.receipt_type === "output_put_intent" &&
          !prior.some(
            (outcome) =>
              outcome.attempt_key === row.attempt_key &&
              ["output_put_confirmed", "output_put_failed"].includes(
                outcome.receipt_type,
              ),
          ),
      )
    )
      throw new Error(
        "Provider output rejection does not bind authenticated successful output evidence.",
      );
    for (const confirmed of prior.filter(
      (row) => row.receipt_type === "output_put_confirmed",
    )) {
      if (
        !prior.some(
          (row) =>
            row.receipt_type === "output_delete_confirmed" &&
            row.attempt_key === confirmed.attempt_key &&
            row.object_key === confirmed.object_key &&
            row.object_version === confirmed.object_version,
        )
      )
        throw new Error(
          "Rejected provider output still has a surviving stored object.",
        );
    }
  }
  if (input.receiptType === "output_put_intent") {
    if (has("output_rejected"))
      throw new Error(
        "A rejected provider output blocks every later generated-output PUT.",
      );
    if (
      prior.some(
        (row) =>
          row.receipt_type === "provider_observation" &&
          (row.payload.status === "failed" ||
            row.payload.status === "canceled" ||
            (row.payload.status === "succeeded" &&
              row.payload.outputCount === 0)),
      )
    )
      throw new Error(
        "Terminal provider no-output evidence blocks every generated-output PUT.",
      );
    if (
      !has("dispatch_intent") ||
      !input.attemptKey ||
      job.output_quota_state !== "reserved"
    )
      throw new Error(
        "Generated-output PUT requires a dispatched job with held capacity.",
      );
    const unresolved = await tx.unsafe<{ attempt_key: string }>(
      `SELECT i.attempt_key FROM creative_generation_receipts i
        WHERE i.workspace_id=$1 AND i.job_id=$2 AND i.receipt_type='output_put_intent'
          AND NOT EXISTS (
            SELECT 1 FROM creative_generation_receipts r
             WHERE r.workspace_id=i.workspace_id AND r.job_id=i.job_id AND r.attempt_key=i.attempt_key
               AND r.receipt_type IN ('output_put_confirmed','output_put_failed')
          )`,
      [input.workspaceId, input.jobId],
    );
    if (unresolved.length)
      throw new Error(
        "An earlier PUT attempt is unresolved; replacement PUT is blocked.",
      );
    if (
      !prior.some(
        (row) =>
          row.receipt_type === "provider_observation" &&
          row.payload.status === "succeeded",
      )
    )
      throw new Error(
        "Generated-output PUT requires an authenticated provider success observation.",
      );
    const maxBytes = job.operation === "video" ? 52_428_800 : 10_485_760;
    if (
      input.payload.workspaceId !== input.workspaceId ||
      input.payload.jobId !== input.jobId ||
      input.payload.actorId !== job.actor_id ||
      input.payload.inputHash !== job.input_hash ||
      input.payload.operation !== job.operation ||
      input.payload.writeAttemptKey !== input.attemptKey ||
      typeof input.payload.assetId !== "string" ||
      typeof input.payload.objectKey !== "string" ||
      typeof input.payload.checksumSha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(input.payload.checksumSha256) ||
      !Number.isSafeInteger(input.payload.byteSize) ||
      Number(input.payload.byteSize) < 1 ||
      Number(input.payload.byteSize) > maxBytes ||
      input.objectKey !== input.payload.objectKey
    )
      throw new Error(
        "Generated-output PUT intent is missing exact bounded job/object facts.",
      );
  }
  if (
    [
      "output_put_confirmed",
      "output_put_failed",
      "output_put_unknown",
    ].includes(input.receiptType)
  ) {
    if (
      !input.attemptKey ||
      !prior.some(
        (row) =>
          row.receipt_type === "output_put_intent" &&
          row.attempt_key === input.attemptKey,
      )
    )
      throw new Error(
        "PUT outcome is not linked to a persisted unique write intent.",
      );
    if (
      input.receiptType === "output_put_unknown" &&
      prior.some(
        (row) =>
          row.attempt_key === input.attemptKey &&
          (row.receipt_type === "output_put_confirmed" ||
            row.receipt_type === "output_put_failed"),
      )
    )
      throw new Error("PUT uncertainty cannot follow a definitive outcome.");
    const intent = prior.find(
      (row) =>
        row.receipt_type === "output_put_intent" &&
        row.attempt_key === input.attemptKey,
    );
    if (input.payload.intentReceiptId !== intent?.id)
      throw new Error(
        "PUT outcome receipt does not reference its exact write-intent receipt.",
      );
    if (
      input.receiptType === "output_put_failed" &&
      (input.payload.definitiveFailure !== true ||
        input.payload.outcome !== "failed")
    )
      throw new Error(
        "Failed PUT receipt must document a definitive no-write outcome.",
      );
    if (input.receiptType === "output_put_confirmed") {
      if (
        !input.objectKey ||
        !input.objectVersion ||
        input.objectKey !== intent?.object_key ||
        input.payload.assetId !== intent.payload.assetId ||
        input.payload.checksumSha256 !== intent.payload.checksumSha256 ||
        String(input.payload.byteSize) !== String(intent.payload.byteSize)
      )
        throw new Error(
          "Confirmed PUT receipt differs from exact intent facts.",
        );
      const unknowns = prior.filter(
        (row) =>
          row.receipt_type === "output_put_unknown" &&
          row.attempt_key === input.attemptKey,
      );
      if (unknowns.length) {
        const resolutions = Array.isArray(input.payload.resolvesReceiptIds)
          ? input.payload.resolvesReceiptIds
          : [];
        if (unknowns.some((row) => !resolutions.includes(row.id)))
          throw new Error(
            "Confirmed PUT receipt does not link prior unknown evidence.",
          );
      }
    }
  }
  if (
    input.receiptType === "output_delete_intent" ||
    input.receiptType === "output_delete_confirmed"
  ) {
    if (!input.attemptKey || !input.objectKey || !input.objectVersion)
      throw new Error(
        "Generation deletion must bind one exact object version.",
      );
    const hasExactObject = await tx.unsafe<{ id: string }>(
      `SELECT id FROM creative_generation_receipts WHERE workspace_id=$1 AND job_id=$2
        AND receipt_type='output_put_confirmed' AND attempt_key=$3 AND object_key=$4 AND object_version=$5
        FOR UPDATE`,
      [
        input.workspaceId,
        input.jobId,
        input.attemptKey,
        input.objectKey,
        input.objectVersion,
      ],
    );
    if (!hasExactObject.length)
      throw new Error("Generation delete has no exact confirmed PUT version.");
    if (
      input.receiptType === "output_delete_confirmed" &&
      !prior.some(
        (row) =>
          row.receipt_type === "output_delete_intent" &&
          row.attempt_key === input.attemptKey &&
          row.id === input.payload.deleteIntentReceiptId &&
          row.object_key === input.objectKey &&
          row.object_version === input.objectVersion,
      )
    )
      throw new Error(
        "Generation delete receipt has no persisted delete intent.",
      );
    if (
      input.receiptType === "output_delete_confirmed" &&
      (!input.providerRequestId || input.payload.outcome !== "deleted")
    )
      throw new Error(
        "Generation delete receipt lacks definitive provider confirmation.",
      );
  }
  const [inserted] = await tx.unsafe<{ id: string }>(
    `INSERT INTO creative_generation_receipts
      (workspace_id,job_id,receipt_type,attempt_key,claim_fence,claim_token,provider_key,
       provider_client_ref,provider_external_id,object_key,object_version,
       provider_request_id,payload,receipt_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)
     RETURNING id`,
    [
      input.workspaceId,
      input.jobId,
      input.receiptType,
      input.attemptKey ?? null,
      input.claimFence,
      input.leaseToken,
      input.providerKey ?? null,
      input.providerClientRef ?? null,
      input.providerExternalId ?? null,
      input.objectKey ?? null,
      input.objectVersion ?? null,
      input.providerRequestId ?? null,
      JSON.stringify(input.payload),
      receiptHash,
    ],
  );
  if (!inserted)
    throw new Error("Creative generation receipt was not persisted.");
  return { id: inserted.id, receiptHash };
}

type PersistedReceipt = {
  id: string;
  receipt_type: GenerationReceiptType;
  attempt_key: string | null;
  claim_fence: number | string;
  provider_key: string | null;
  provider_client_ref: string | null;
  provider_external_id: string | null;
  object_key: string | null;
  object_version: string | null;
  provider_request_id: string | null;
  payload: Record<string, unknown>;
  receipt_hash: string;
  receipt_sequence: number | string;
};

type LockedJobBinding = Readonly<{
  actorId: string;
  inputHash: string;
  operation: GeneratedOutputIntent["operation"];
  capabilityVersion: string;
  providerKey: string | null;
  providerClientRef: string;
  providerExternalId: string | null;
  settlementState: string;
  outputQuotaState: string;
  resultManifest: Record<string, unknown> | null;
}>;

function terminalProof(
  intent: GeneratedOutputIntent,
  claim: GeneratedOutputClaim,
  rows: PersistedReceipt[],
  outcome: "capture" | "release",
  funding: GeneratedOutputTerminalFunding,
  job: LockedJobBinding,
): GeneratedOutputAccountingProof {
  const ordered = [...rows].sort(
    (a, b) => Number(a.receipt_sequence) - Number(b.receipt_sequence),
  );
  const dispatchRows = ordered.filter(
    (row) => row.receipt_type === "dispatch_intent",
  );
  const dispatchRow = dispatchRows[0];
  const dispatch = Boolean(dispatchRow);
  const neverRows = ordered.filter(
    (row) => row.receipt_type === "never_dispatched",
  );
  const never = neverRows.at(-1);
  if (dispatchRows.length > 1 || (dispatch && never))
    throw new Error("Conflicting or repeated dispatch exclusion evidence.");
  const puts = ordered.filter(
    (row) => row.receipt_type === "output_put_intent",
  );
  const deleteIntents = ordered.filter(
    (row) => row.receipt_type === "output_delete_intent",
  );
  const deleteConfirmed = ordered.filter(
    (row) => row.receipt_type === "output_delete_confirmed",
  );
  if (neverRows.length > 1)
    throw new Error("Conflicting never-dispatched receipts.");
  if (
    never &&
    (dispatch ||
      ordered.some(
        (row) =>
          row.receipt_type === "provider_observation" ||
          row.receipt_type === "output_rejected" ||
          row.receipt_type === "output_put_intent",
      ))
  )
    throw new Error(
      "Never-dispatched evidence conflicts with a provider or write effect.",
    );
  if (
    puts.some((put) =>
      ordered.some(
        (row) =>
          row.receipt_type === "output_put_intent" &&
          row.id !== put.id &&
          row.attempt_key === put.attempt_key,
      ),
    )
  )
    throw new Error("Generated-output write attempt key was reused.");
  const deleteFor = (write: PersistedReceipt) => {
    const deletion = deleteConfirmed.find(
      (row) =>
        row.attempt_key === write.attempt_key &&
        row.object_key === write.object_key &&
        row.object_version === write.object_version &&
        typeof row.provider_request_id === "string" &&
        deleteIntents.some(
          (intentRow) =>
            intentRow.id === row.payload.deleteIntentReceiptId &&
            intentRow.attempt_key === row.attempt_key &&
            intentRow.object_key === row.object_key &&
            intentRow.object_version === row.object_version,
        ),
    );
    return deletion;
  };
  if (
    deleteIntents.some(
      (deleteIntent) =>
        !deleteConfirmed.some(
          (deleted) =>
            deleted.payload.deleteIntentReceiptId === deleteIntent.id &&
            deleted.attempt_key === deleteIntent.attempt_key &&
            deleted.object_key === deleteIntent.object_key &&
            deleted.object_version === deleteIntent.object_version,
        ),
    )
  )
    throw new Error("A generated-output deletion attempt remains unresolved.");
  const resolvedWrites: Array<{
    intent: PersistedReceipt;
    outcome: PersistedReceipt;
    finalType: GenerationReceiptType;
  }> = [];
  for (const put of puts) {
    const outcomes = ordered.filter(
      (row) =>
        row.attempt_key === put.attempt_key &&
        [
          "output_put_confirmed",
          "output_put_failed",
          "output_put_unknown",
        ].includes(row.receipt_type),
    );
    const finals = outcomes.filter(
      (row) => row.receipt_type !== "output_put_unknown",
    );
    const final = finals.at(-1);
    const intentPayload = put.payload;
    if (!final || outcomes.at(-1)?.receipt_type === "output_put_unknown")
      throw new Error("A generated-output PUT attempt remains unresolved.");
    if (
      finals.some((row) => row.receipt_type === "output_put_confirmed") &&
      finals.some((row) => row.receipt_type === "output_put_failed")
    )
      throw new Error(
        "A generated-output PUT attempt has conflicting definitive outcomes.",
      );
    if (final.receipt_type === "output_put_confirmed") {
      if (
        final.payload.intentReceiptId !== put.id ||
        final.object_key !== put.object_key ||
        final.object_key !== intentPayload.objectKey ||
        final.object_version == null ||
        final.payload.assetId !== intentPayload.assetId ||
        final.payload.checksumSha256 !== intentPayload.checksumSha256 ||
        String(final.payload.byteSize) !== String(intentPayload.byteSize) ||
        intentPayload.inputHash !== intent.inputHash ||
        intentPayload.actorId !== intent.actorId ||
        intentPayload.workspaceId !== intent.workspaceId ||
        intentPayload.jobId !== intent.jobId ||
        intentPayload.operation !== intent.operation ||
        intentPayload.writeAttemptKey !== put.attempt_key
      )
        throw new Error(
          "PUT confirmation differs from its immutable write intent/job binding.",
        );
    }
    const missingResolutions = outcomes.filter(
      (row) => row.receipt_type === "output_put_unknown",
    );
    if (
      missingResolutions.length &&
      final.receipt_type !== "output_put_unknown"
    ) {
      const resolved = Array.isArray(final.payload.resolvesReceiptIds)
        ? final.payload.resolvesReceiptIds
        : [];
      if (missingResolutions.some((row) => !resolved.includes(row.id)))
        throw new Error(
          "Definitive PUT outcome does not link every prior unknown receipt.",
        );
    }
    resolvedWrites.push({
      intent: put,
      outcome: final,
      finalType: final.receipt_type,
    });
  }
  const dispatchPayload = dispatchRow?.payload;
  if (
    dispatchRow &&
    (dispatchRow.provider_key !== job.providerKey ||
      dispatchRow.provider_client_ref !== job.providerClientRef ||
      dispatchPayload?.clientReference !== job.providerClientRef ||
      dispatchPayload?.actorId !== intent.actorId ||
      dispatchPayload?.inputHash !== intent.inputHash ||
      dispatchPayload?.workspaceId !== intent.workspaceId ||
      dispatchPayload?.jobId !== intent.jobId ||
      dispatchPayload?.operation !== intent.operation ||
      typeof dispatchPayload?.modelVersion !== "string" ||
      dispatchPayload.modelVersion !== job.capabilityVersion)
  )
    throw new Error(
      "Persisted dispatch intent does not bind the original Creative job.",
    );
  const providerRows = ordered.filter(
    (row) => row.receipt_type === "provider_observation",
  );
  const rejectedRows = ordered.filter(
    (row) => row.receipt_type === "output_rejected",
  );
  if (rejectedRows.length > 1)
    throw new Error("Conflicting provider output rejection receipts.");
  const rejected = rejectedRows[0];
  if (providerRows.some((row) => !row.attempt_key))
    throw new Error("Provider observation receipt identity is missing.");
  if (
    providerRows.some(
      (row) =>
        !dispatchRow ||
        row.provider_key !== dispatchRow.provider_key ||
        row.provider_client_ref !== job.providerClientRef ||
        row.provider_external_id !== job.providerExternalId ||
        row.payload.modelVersion !== dispatchPayload?.modelVersion ||
        row.payload.modelVersion !== job.capabilityVersion ||
        row.payload.authenticated !== true ||
        row.payload.actorId !== intent.actorId ||
        row.payload.inputHash !== intent.inputHash ||
        row.payload.workspaceId !== intent.workspaceId ||
        row.payload.jobId !== intent.jobId ||
        row.payload.operation !== intent.operation,
    )
  )
    throw new Error(
      "Provider observation does not match the original dispatch binding.",
    );
  if (rejected) {
    const rejectionSource = providerRows.find(
      (row) => row.id === rejected.payload.providerObservationReceiptId,
    );
    if (
      !rejectionSource ||
      rejectionSource.payload.status !== "succeeded" ||
      rejectionSource.provider_key !== rejected.provider_key ||
      rejectionSource.provider_client_ref !== rejected.provider_client_ref ||
      rejectionSource.provider_external_id !== rejected.provider_external_id ||
      rejectionSource.payload.modelVersion !== rejected.payload.modelVersion ||
      rejectionSource.payload.outputCount !== rejected.payload.outputCount
    )
      throw new Error("Provider output rejection lost its source observation.");
  }
  const latestProvider = providerRows.at(-1);
  const providerRow =
    latestProvider &&
    ["succeeded", "failed", "canceled"].includes(
      String(latestProvider.payload.status),
    )
      ? latestProvider
      : undefined;
  const proofForProvider = () => {
    if (
      !providerRow?.provider_key ||
      !providerRow.provider_external_id ||
      !providerRow.provider_client_ref ||
      typeof providerRow.payload.modelVersion !== "string"
    )
      throw new Error("Authenticated terminal provider receipt is missing.");
    return {
      provider: providerRow.provider_key,
      providerJobId: providerRow.provider_external_id,
      clientReference: providerRow.provider_client_ref,
      modelVersion: providerRow.payload.modelVersion,
      receiptId: providerRow.id,
      receiptHash: providerRow.receipt_hash,
    };
  };
  const objectFrom = (row: PersistedReceipt) => {
    const payload = row.payload;
    if (
      !row.attempt_key ||
      !row.object_key ||
      !row.object_version ||
      typeof payload.assetId !== "string" ||
      typeof payload.checksumSha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(payload.checksumSha256) ||
      !Number.isSafeInteger(payload.byteSize) ||
      Number(payload.byteSize) < 1
    )
      throw new Error("Verified generated-output object receipt is invalid.");
    return {
      assetId: payload.assetId,
      objectKey: row.object_key,
      objectVersion: row.object_version,
      checksumSha256: payload.checksumSha256,
      byteSize: String(payload.byteSize),
      writeReceiptId: row.id,
    };
  };
  const confirmed = resolvedWrites
    .filter((item) => item.finalType === "output_put_confirmed")
    .map((item) => item.outcome);
  const surviving = confirmed.filter((row) => !deleteFor(row));
  const receiptIds = ordered.map((row) => row.id).sort();
  const receiptId = ordered.at(-1)?.id;
  if (!receiptId)
    throw new Error("Creative terminal receipt evidence is missing.");
  const receiptHash = createHash("sha256")
    .update(receiptIds.join("\n"))
    .digest("hex");
  const receiptFence = Math.max(
    ...ordered.map((row) => Number(row.claim_fence)),
  );
  const base = {
    intent,
    claim,
    ...funding,
    receiptId,
    receiptHash,
    receiptFence,
  };
  if (outcome === "capture") {
    if (
      surviving.length !== 1 ||
      !providerRow ||
      providerRow.payload.status !== "succeeded" ||
      confirmed.length !== 1
    )
      throw new Error(
        "Capture requires one surviving object and provider success proof.",
      );
    const maxBytes = intent.operation === "video" ? 52_428_800 : 10_485_760;
    const object = objectFrom(surviving[0]!);
    if (Number(object.byteSize) > maxBytes)
      throw new Error("Verified object exceeds the bounded Pilot output size.");
    return {
      ...base,
      kind: "captured_output",
      provider: proofForProvider(),
      object,
    };
  }
  if (job.settlementState === "captured") {
    const manifestObjects = job.resultManifest?.objects;
    if (
      surviving.length !== 0 ||
      confirmed.length !== 1 ||
      !Array.isArray(manifestObjects) ||
      manifestObjects.length !== 1
    )
      throw new Error(
        "Used generated storage can only be released for its one captured, now-deleted object.",
      );
    const object = objectFrom(confirmed[0]!);
    const captured = manifestObjects[0] as Record<string, unknown>;
    if (
      captured.assetId !== object.assetId ||
      captured.objectKey !== object.objectKey ||
      captured.objectVersion !== object.objectVersion ||
      captured.checksumSha256 !== object.checksumSha256 ||
      String(captured.byteSize) !== object.byteSize
    )
      throw new Error("Deletion does not match the original captured output.");
    const deletionIds = confirmed.map((row) => deleteFor(row)?.id);
    if (deletionIds.some((id) => !id))
      throw new Error("Captured output deletion receipt is missing.");
    return {
      ...base,
      kind: "deleted_output",
      provider: proofForProvider(),
      object,
      deletionReceiptIds: deletionIds as string[],
    };
  }
  if (surviving.length > 0)
    throw new Error(
      "Output must be version-specifically deleted before release.",
    );
  if (!dispatch) {
    if (!never)
      throw new Error("Never-dispatched exclusion receipt is missing.");
    if (
      never.payload.workspaceId !== intent.workspaceId ||
      never.payload.jobId !== intent.jobId ||
      never.payload.actorId !== intent.actorId ||
      never.payload.inputHash !== intent.inputHash ||
      never.payload.operation !== intent.operation
    )
      throw new Error(
        "Never-dispatched exclusion receipt has invalid job binding.",
      );
    return {
      ...base,
      kind: "never_dispatched",
      dispatchExclusionReceiptId: never.id,
    };
  }
  if (
    !providerRow ||
    (!["failed", "canceled"].includes(String(providerRow.payload.status)) &&
      !(
        providerRow.payload.status === "succeeded" &&
        (providerRow.payload.outputCount === 0 ||
          confirmed.length > 0 ||
          rejected !== undefined)
      ))
  )
    throw new Error(
      "Authenticated terminal no-output provider receipt is missing.",
    );
  if (confirmed.some((row) => !deleteFor(row)))
    throw new Error(
      "A successful output version has no confirmed delete receipt.",
    );
  return {
    ...base,
    kind: "terminal_no_output",
    provider: proofForProvider(),
    deletionReceiptIds: confirmed.map((row) => deleteFor(row)!.id).sort(),
  };
}

function terminalAggregatePayload(
  proof: GeneratedOutputAccountingProof,
  outcome: "captured" | "released" | "storage_deleted",
  receipts: PersistedReceipt[],
): Record<string, unknown> {
  const provider = "provider" in proof ? proof.provider : undefined;
  const object = "object" in proof ? proof.object : undefined;
  const dispatch = receipts.find(
    (row) => row.receipt_type === "dispatch_intent",
  );
  const putReceiptId = object?.writeReceiptId ?? null;
  return {
    outcome,
    kind: proof.kind,
    workspaceId: proof.intent.workspaceId,
    jobId: proof.intent.jobId,
    actorId: proof.intent.actorId,
    inputHash: proof.intent.inputHash,
    operation: proof.intent.operation,
    ...(proof.authority === "creative_generated_output_receipt_v1"
      ? { billingOperationId: proof.billingOperationId }
      : { authority: proof.authority, pilotFunding: proof.pilotFunding }),
    outputReservationId: proof.intent.reservationId,
    dispatchReceiptId: dispatch?.id ?? null,
    providerReceiptId: provider?.receiptId ?? null,
    outputRejectedReceiptId:
      receipts.find((row) => row.receipt_type === "output_rejected")?.id ??
      null,
    outputReceiptId: putReceiptId,
    provider: provider ?? null,
    providerKey: provider?.provider ?? null,
    providerJobId: provider?.providerJobId ?? null,
    clientReference: provider?.clientReference ?? null,
    modelVersion: provider?.modelVersion ?? null,
    dispatchExclusionReceiptId:
      proof.kind === "never_dispatched"
        ? proof.dispatchExclusionReceiptId
        : null,
    deletionReceiptIds:
      "deletionReceiptIds" in proof ? [...proof.deletionReceiptIds] : [],
    sourceReceiptIds: receipts.map((row) => row.id),
    sourceReceiptHashes: receipts.map((row) => row.receipt_hash),
    object: object ?? null,
  };
}

async function appendTerminalProof(
  tx: AppTx,
  claim: GeneratedOutputClaim,
  payload: Record<string, unknown>,
): Promise<{ id: string; receiptHash: string }> {
  const kind = String(payload.kind);
  const outcome = String(payload.outcome);
  const attemptKey = `terminal:${outcome}:${kind}`;
  const receiptHash = generationAggregateReceiptHash(payload);
  const provider = payload.provider as Record<string, unknown> | null;
  const object = payload.object as Record<string, unknown> | null;
  const [existing] = rows<{
    id: string;
    receipt_hash: string;
    payload: Record<string, unknown>;
  }>(
    await tx.execute(sql`SELECT id,receipt_hash,payload FROM creative_generation_receipts
      WHERE workspace_id=${claim.workspaceId} AND job_id=${claim.jobId}
        AND receipt_type='terminal_proof' AND attempt_key=${attemptKey} FOR UPDATE`),
  );
  if (existing) {
    if (
      existing.receipt_hash !== receiptHash ||
      stable(existing.payload) !== stable(payload)
    )
      throw new Error(
        "Creative aggregate terminal receipt conflicts with existing evidence.",
      );
    return { id: existing.id, receiptHash };
  }
  const [inserted] = rows<{ id: string }>(
    await tx.execute(sql`INSERT INTO creative_generation_receipts
      (workspace_id,job_id,receipt_type,attempt_key,claim_fence,claim_token,provider_key,
       provider_client_ref,provider_external_id,object_key,object_version,payload,receipt_hash)
      VALUES (${claim.workspaceId},${claim.jobId},'terminal_proof',${attemptKey},${claim.fence},${claim.leaseToken},
        ${typeof provider?.provider === "string" ? provider.provider : null},
        ${typeof provider?.clientReference === "string" ? provider.clientReference : null},
        ${typeof provider?.providerJobId === "string" ? provider.providerJobId : null},
        ${typeof object?.objectKey === "string" ? object.objectKey : null},
        ${typeof object?.objectVersion === "string" ? object.objectVersion : null},
        ${JSON.stringify(payload)}::jsonb,${receiptHash}) RETURNING id`),
  );
  if (!inserted)
    throw new Error("Creative aggregate terminal receipt was not persisted.");
  return { id: inserted.id, receiptHash };
}

/** Billing calls this from its same-AppTx terminal coordinator after account locks. */
type PilotProofScope = {
  tx: AppTx;
  capability: ServiceCapability;
  claimKey: string;
  transactionId: string;
  active: boolean;
  proofs: Set<object>;
};
const pilotProofScopes = new WeakMap<AppTx, PilotProofScope>();
const issuedPilotProofs = new WeakMap<object, PilotProofScope>();
const claimKey = (claim: GeneratedOutputClaim) =>
  [claim.workspaceId, claim.jobId, claim.leaseToken, claim.fence].join("\n");
function freezeOwnedProof<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) freezeOwnedProof(item);
    Object.freeze(value);
  }
  return value;
}
function requirePilotProofScope(
  tx: AppTx,
  capability: ServiceCapability,
  claim: GeneratedOutputClaim,
) {
  const scope = pilotProofScopes.get(tx);
  if (
    !scope?.active ||
    scope.tx !== tx ||
    scope.capability !== capability ||
    scope.claimKey !== claimKey(claim)
  )
    throw new Error("Pilot terminal scope is expired or foreign.");
  return scope;
}
async function assertPilotTransaction(scope: PilotProofScope) {
  if (!scope.active || pilotProofScopes.get(scope.tx) !== scope)
    throw new Error("Pilot terminal scope is expired.");
  const [identity] = await scope.tx.execute(
    sql`SELECT txid_current()::text AS transaction_id`,
  );
  if (!scope.active || identity?.transaction_id !== scope.transactionId)
    throw new Error(
      "Pilot terminal evidence requires the exact active transaction.",
    );
}
function assertPilotProofOwner(
  tx: AppTx,
  proof: GeneratedOutputAccountingProof,
) {
  if (proof.authority !== "creative_generated_output_receipt_v2") return;
  const scope = issuedPilotProofs.get(proof);
  if (
    !scope?.active ||
    scope.tx !== tx ||
    pilotProofScopes.get(tx) !== scope ||
    scope.claimKey !== claimKey(proof.claim)
  )
    throw new Error(
      "Pilot terminal evidence was not issued in this live transaction scope.",
    );
}
export async function withCreativePilotTerminalProofScope<T>(
  tx: AppTx,
  capability: ServiceCapability,
  claim: GeneratedOutputClaim,
  run: () => Promise<T>,
): Promise<T> {
  assertServiceCapability(capability, "creative.jobs.run");
  claim = Object.freeze({
    workspaceId: claim.workspaceId,
    jobId: claim.jobId,
    leaseToken: claim.leaseToken,
    fence: claim.fence,
  });
  const existing = pilotProofScopes.get(tx);
  if (existing) {
    requirePilotProofScope(tx, capability, claim);
    return run();
  }
  const [identity] = await tx.execute(
    sql`SELECT txid_current()::text AS transaction_id`,
  );
  if (typeof identity?.transaction_id !== "string")
    throw new Error("Pilot terminal transaction identity is unavailable.");
  const scope: PilotProofScope = {
    tx,
    capability,
    claimKey: claimKey(claim),
    transactionId: identity.transaction_id,
    active: true,
    proofs: new Set(),
  };
  pilotProofScopes.set(tx, scope);
  try {
    return await run();
  } finally {
    scope.active = false;
    for (const proof of scope.proofs) issuedPilotProofs.delete(proof);
    pilotProofScopes.delete(tx);
  }
}

export function createCreativeGeneratedOutputTerminalEvidenceBinding(): GeneratedOutputTerminalEvidenceBinding<GeneratedOutputAccountingProof> {
  return {
    async lockTerminal(tx, capability: ServiceCapability, claim, outcome) {
      assertServiceCapability(capability, "creative.jobs.run");
      claim = Object.freeze({
        workspaceId: claim.workspaceId,
        jobId: claim.jobId,
        leaseToken: claim.leaseToken,
        fence: claim.fence,
      });
      const initialScope = pilotProofScopes.get(tx);
      if (initialScope)
        await assertPilotTransaction(
          requirePilotProofScope(tx, capability, claim),
        );
      if (!Number.isSafeInteger(claim.fence) || claim.fence < 1)
        throw new Error("Creative terminal claim fence is invalid.");
      const [job] = rows<{
        id: string;
        workspace_id: string;
        actor_id: string;
        input_hash: string;
        operation: GeneratedOutputIntent["operation"];
        capability_version: string | null;
        execution_state: string;
        settlement_state: string;
        reservation_id: string | null;
        quote_id: string;
        generation_funding_protocol: string | null;
        pilot_action_operation_id: string | null;
        output_quota_reservation_id: string | null;
        output_quota_key: string | null;
        output_quota_bytes: string | null;
        output_quota_state: string;
        lease_token: string | null;
        lease_until: Date | string | null;
        claim_fence: number;
        provider_key: string | null;
        provider_client_ref: string;
        provider_external_id: string | null;
        input_snapshot: Record<string, unknown>;
        result_manifest: Record<string, unknown> | null;
      }>(
        await tx.execute(sql`SELECT j.id,j.workspace_id,j.actor_id,j.input_hash,j.operation,j.execution_state,j.settlement_state,
            reservation_id,q.id AS quote_id,to_jsonb(q)->>'generation_funding_protocol' AS generation_funding_protocol,
            to_jsonb(j)->>'pilot_action_operation_id' AS pilot_action_operation_id,output_quota_reservation_id,output_quota_key,output_quota_bytes::text,output_quota_state,
            j.lease_token,j.lease_until,j.claim_fence,j.provider_key,j.provider_client_ref,j.provider_external_id,
            j.input_snapshot,j.result_manifest,q.capability_version
          FROM creative_jobs j JOIN creative_quotes q
            ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
          WHERE j.workspace_id=${claim.workspaceId} AND j.id=${claim.jobId}
            AND j.lease_token=${claim.leaseToken} AND j.lease_until IS NOT NULL
            AND j.lease_until>clock_timestamp() AND j.claim_fence=${claim.fence} FOR UPDATE OF j`),
      );
      if (
        !job ||
        (!job.reservation_id &&
          job.generation_funding_protocol !== "pilot_creative_v1") ||
        !job.output_quota_reservation_id ||
        !job.output_quota_key ||
        !job.output_quota_bytes ||
        !job.capability_version ||
        ![
          "reserved",
          "commit_pending",
          "committed",
          "release_pending",
          "released",
          "unknown",
        ].includes(job.output_quota_state)
      )
        throw new Error(
          "Creative generated-output hold or current claim is unavailable.",
        );
      const receiptRows = rows<PersistedReceipt>(
        await tx.execute(sql`SELECT id,receipt_type,attempt_key,claim_fence,provider_key,provider_client_ref,
            provider_external_id,object_key,object_version,provider_request_id,payload,receipt_hash,receipt_sequence
          FROM creative_generation_receipts WHERE workspace_id=${claim.workspaceId} AND job_id=${claim.jobId}
          ORDER BY receipt_sequence FOR UPDATE`),
      );
      const intent: GeneratedOutputIntent = {
        workspaceId: job.workspace_id,
        jobId: job.id,
        actorId: job.actor_id,
        inputHash: job.input_hash,
        operation: job.operation,
        executionState: job.execution_state,
        settlementState: job.settlement_state,
        reservationId: job.output_quota_reservation_id,
        reservationKey: job.output_quota_key,
        reservationBytes: job.output_quota_bytes,
        quotaState: job.output_quota_state,
      };
      const sourceReceiptRows = receiptRows.filter(
        (row) => row.receipt_type !== "terminal_proof",
      );
      const hasDispatchEvidence = sourceReceiptRows.some(
        (row) => row.receipt_type === "dispatch_intent",
      );
      if (
        !hasDispatchEvidence &&
        (job.provider_key || job.provider_external_id)
      )
        throw new Error(
          "Provider identity exists without persisted dispatch intent.",
        );
      let funding: GeneratedOutputTerminalFunding;
      if (job.generation_funding_protocol === "pilot_creative_v1") {
        requirePilotProofScope(tx, capability, claim);
        if (job.reservation_id !== null || !job.pilot_action_operation_id)
          throw new Error("Pilot funding cannot carry a credit operation.");
        const [operation] = rows<{
          id: string;
          reservation_id: string;
          quote_id: string;
          grant_id: string;
          action: "creative.static" | "creative.video";
          policy_version: "mvp-free-pilot-v1";
          policy_hash: string;
          valid: boolean;
        }>(
          await tx.execute(sql`SELECT id,reservation_id,quote_id,grant_id,action,policy_version,policy_hash,
          billing_pilot_creative_assert_bound(workspace_id,id) AS valid FROM billing_pilot_creative_operations
          WHERE workspace_id=${claim.workspaceId}::uuid AND job_id=${claim.jobId}::uuid AND id=${job.pilot_action_operation_id}::uuid`),
        );
        if (
          !operation ||
          operation.valid !== true ||
          operation.quote_id !== job.quote_id
        )
          throw new Error("Original Pilot action binding changed.");
        const pilotFunding: PilotCreativeTerminalFunding = Object.freeze({
          protocol: "pilot_creative_v1",
          operationId: operation.id,
          reservationId: operation.reservation_id,
          quoteId: operation.quote_id,
          grantId: operation.grant_id,
          action: operation.action,
          policyVersion: operation.policy_version,
          policyHash: operation.policy_hash,
        });
        funding = {
          authority: "creative_generated_output_receipt_v2",
          pilotFunding,
        };
      } else {
        if (
          !job.reservation_id ||
          job.generation_funding_protocol !== null ||
          job.pilot_action_operation_id !== null
        )
          throw new Error(
            "Original Creative credit reservation is unavailable.",
          );
        funding = {
          authority: "creative_generated_output_receipt_v1",
          billingOperationId: job.reservation_id,
        };
      }
      const jobBinding: LockedJobBinding = {
        actorId: job.actor_id,
        inputHash: job.input_hash,
        operation: job.operation,
        capabilityVersion: job.capability_version,
        providerKey: job.provider_key,
        providerClientRef: job.provider_client_ref,
        providerExternalId: job.provider_external_id,
        settlementState: job.settlement_state,
        outputQuotaState: job.output_quota_state,
        resultManifest: job.result_manifest,
      };
      const classified = terminalProof(
        intent,
        claim,
        sourceReceiptRows,
        outcome,
        funding,
        jobBinding,
      );
      const proofOutcome =
        classified.kind === "captured_output"
          ? "captured"
          : classified.kind === "deleted_output"
            ? "storage_deleted"
            : "released";
      const payload = terminalAggregatePayload(
        classified,
        proofOutcome,
        sourceReceiptRows,
      );
      if (classified.authority === "creative_generated_output_receipt_v2")
        await assertPilotTransaction(
          requirePilotProofScope(tx, capability, claim),
        );
      const receipt = await appendTerminalProof(tx, claim, payload);
      const proof: GeneratedOutputAccountingProof = {
        ...classified,
        receiptId: receipt.id,
        receiptHash: receipt.receiptHash,
      };
      if (proof.authority === "creative_generated_output_receipt_v2") {
        const scope = requirePilotProofScope(tx, capability, claim);
        await assertPilotTransaction(scope);
        freezeOwnedProof(proof);
        issuedPilotProofs.set(proof, scope);
        scope.proofs.add(proof);
      }
      return proof;
    },
    async projectTerminal(tx, proof, state) {
      assertPilotProofOwner(tx, proof);
      const allocationState = state === "committed" ? "used" : "released";
      const effectKind =
        state === "committed"
          ? "capture"
          : proof.kind === "deleted_output"
            ? "release_used"
            : "release_held";
      const changed = rows<{ id: string }>(
        await tx.execute(sql`UPDATE creative_jobs j SET output_quota_state=${state},version=version+1,updated_at=clock_timestamp()
          WHERE j.workspace_id=${proof.claim.workspaceId} AND j.id=${proof.claim.jobId}
            AND j.lease_token=${proof.claim.leaseToken} AND j.lease_until IS NOT NULL
            AND j.lease_until>clock_timestamp() AND j.claim_fence=${proof.claim.fence}
            AND j.output_quota_reservation_id=${proof.intent.reservationId}
            AND EXISTS (
              SELECT 1 FROM billing_pilot_generated_output_allocations a
              JOIN billing_pilot_generated_output_effects e
                ON e.id=a.current_effect_id AND e.allocation_id=a.id
              JOIN creative_generation_receipts terminal_receipt
                ON terminal_receipt.workspace_id=a.workspace_id AND terminal_receipt.job_id=a.job_id
                AND terminal_receipt.id=e.terminal_receipt_id AND terminal_receipt.receipt_type='terminal_proof'
                AND terminal_receipt.receipt_hash=e.terminal_receipt_hash
                AND terminal_receipt.claim_fence <= ${proof.claim.fence}
              WHERE a.reservation_id::text=j.output_quota_reservation_id
                AND a.workspace_id=j.workspace_id AND a.job_id=j.id
                AND a.actor_id=j.actor_id AND a.input_hash=j.input_hash
                AND a.state=${allocationState} AND e.kind=${effectKind}
                AND e.terminal_receipt_id=${proof.receiptId}
                AND e.terminal_receipt_hash=${proof.receiptHash}
                AND e.job_fence <= ${proof.claim.fence}
            ) RETURNING j.id`),
      );
      if (!changed.length)
        throw new Error(
          "Creative Pilot quota projection does not match its terminal effect and receipt.",
        );
    },
  };
}

/** `rows` helper kept local so the binding accepts Drizzle and postgres-js row envelopes. */
function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : ((value as { rows?: T[] }).rows ?? []);
}

/** Final visibility/projection hook called inside Billing's same AppTx. */
export async function finalizeCreativeGeneratedOutputTerminalInTransaction(
  tx: AppTx,
  proof: GeneratedOutputAccountingProof,
  result: "captured" | "released" | "storage_deleted",
): Promise<void> {
  assertPilotProofOwner(tx, proof);
  const execute: AppTx["execute"] = (query) => {
    assertPilotProofOwner(tx, proof);
    return tx.execute(query);
  };
  if (
    ![
      "creative_generated_output_receipt_v1",
      "creative_generated_output_receipt_v2",
    ].includes(proof.authority) ||
    proof.intent.workspaceId !== proof.claim.workspaceId ||
    proof.intent.jobId !== proof.claim.jobId ||
    proof.receiptFence > proof.claim.fence
  )
    throw new Error("Creative terminal proof binding is invalid.");
  const [terminal] = rows<{
    receipt_hash: string;
    payload: Record<string, unknown>;
  }>(
    await execute(sql`SELECT receipt_hash,payload FROM creative_generation_receipts
      WHERE workspace_id=${proof.claim.workspaceId} AND job_id=${proof.claim.jobId}
        AND id=${proof.receiptId} AND receipt_type='terminal_proof'`),
  );
  const expectedOutcome =
    result === "captured"
      ? "captured"
      : result === "released"
        ? "released"
        : "storage_deleted";
  const sourceIds = terminal?.payload.sourceReceiptIds;
  const sourceHashes = terminal?.payload.sourceReceiptHashes;
  if (
    !terminal ||
    terminal.receipt_hash !== proof.receiptHash ||
    terminal.receipt_hash !==
      createHash("sha256").update(stable(terminal.payload)).digest("hex") ||
    terminal.payload.outcome !== expectedOutcome ||
    terminal.payload.kind !== proof.kind ||
    (proof.authority === "creative_generated_output_receipt_v1"
      ? terminal.payload.billingOperationId !== proof.billingOperationId
      : terminal.payload.authority !== proof.authority ||
        stable(terminal.payload.pilotFunding) !== stable(proof.pilotFunding) ||
        Object.hasOwn(terminal.payload, "billingOperationId")) ||
    terminal.payload.outputReservationId !== proof.intent.reservationId ||
    terminal.payload.workspaceId !== proof.intent.workspaceId ||
    terminal.payload.jobId !== proof.intent.jobId ||
    terminal.payload.actorId !== proof.intent.actorId ||
    terminal.payload.inputHash !== proof.intent.inputHash ||
    terminal.payload.operation !== proof.intent.operation ||
    !Array.isArray(sourceIds) ||
    !Array.isArray(sourceHashes) ||
    sourceIds.length !== sourceHashes.length ||
    !sourceIds.length
  )
    throw new Error(
      "Creative aggregate receipt does not bind the supplied terminal proof.",
    );
  for (let index = 0; index < sourceIds.length; index += 1) {
    const [source] = rows<{ receipt_hash: string }>(
      await execute(sql`SELECT receipt_hash FROM creative_generation_receipts
        WHERE workspace_id=${proof.claim.workspaceId} AND job_id=${
          proof.claim.jobId
        } AND id=${String(sourceIds[index])} AND receipt_type<>'terminal_proof'`),
    );
    if (!source || source.receipt_hash !== sourceHashes[index])
      throw new Error(
        "Creative aggregate receipt references missing or changed source evidence.",
      );
  }
  const expectedObject = "object" in proof ? proof.object : null;
  const expectedProvider = "provider" in proof ? proof.provider : null;
  const expectedDeletionIds =
    "deletionReceiptIds" in proof ? [...proof.deletionReceiptIds] : [];
  if (stable(terminal.payload.object ?? null) !== stable(expectedObject))
    throw new Error(
      "Creative aggregate receipt object differs from terminal proof.",
    );
  if (
    stable(terminal.payload.provider ?? null) !== stable(expectedProvider) ||
    stable(terminal.payload.deletionReceiptIds ?? []) !==
      stable(expectedDeletionIds) ||
    terminal.payload.outputReceiptId !==
      (expectedObject?.writeReceiptId ?? null) ||
    terminal.payload.providerReceiptId !==
      (expectedProvider?.receiptId ?? null) ||
    terminal.payload.dispatchExclusionReceiptId !==
      (proof.kind === "never_dispatched"
        ? proof.dispatchExclusionReceiptId
        : null)
  )
    throw new Error(
      "Creative aggregate receipt causal references differ from terminal proof.",
    );
  const [job] = rows<{
    workspace_id: string;
    actor_id: string;
    input_hash: string;
    operation: string;
    capability_version: string | null;
    reservation_id: string | null;
    pilot_action_operation_id: string | null;
    generation_funding_protocol: string | null;
    execution_state: string;
    settlement_state: string;
    output_quota_reservation_id: string | null;
    output_quota_state: string;
    result_manifest: Record<string, unknown> | null;
    input_snapshot: Record<string, unknown>;
  }>(
    await execute(sql`SELECT j.workspace_id,j.actor_id,j.input_hash,j.operation,j.reservation_id,
        to_jsonb(j)->>'pilot_action_operation_id' AS pilot_action_operation_id,to_jsonb(q)->>'generation_funding_protocol' AS generation_funding_protocol,j.execution_state,j.settlement_state,
        j.output_quota_reservation_id,j.output_quota_state,j.result_manifest,j.input_snapshot,q.capability_version
      FROM creative_jobs j JOIN creative_quotes q
        ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
      WHERE j.workspace_id=${proof.claim.workspaceId} AND j.id=${proof.claim.jobId}
        AND j.lease_token=${proof.claim.leaseToken} AND j.lease_until IS NOT NULL
        AND j.lease_until>clock_timestamp() AND j.claim_fence=${proof.claim.fence} FOR UPDATE OF j`),
  );
  if (
    !job ||
    job.actor_id !== proof.intent.actorId ||
    job.input_hash !== proof.intent.inputHash ||
    job.operation !== proof.intent.operation ||
    !job.capability_version ||
    (expectedProvider &&
      expectedProvider.modelVersion !== job.capability_version) ||
    terminal.payload.modelVersion !==
      (expectedProvider?.modelVersion ?? null) ||
    (proof.authority === "creative_generated_output_receipt_v1"
      ? job.reservation_id !== proof.billingOperationId ||
        job.generation_funding_protocol !== null ||
        job.pilot_action_operation_id !== null
      : job.reservation_id !== null ||
        job.generation_funding_protocol !== "pilot_creative_v1" ||
        job.pilot_action_operation_id !== proof.pilotFunding.operationId) ||
    job.output_quota_reservation_id !== proof.intent.reservationId
  )
    throw new Error("Creative terminal job changed before final projection.");
  if (result === "captured") {
    if (
      proof.kind !== "captured_output" ||
      job.output_quota_state !== "committed"
    )
      throw new Error(
        "Creative output capture lacks committed Pilot capacity.",
      );
    const objects = job.result_manifest?.objects;
    if (!Array.isArray(objects) || objects.length !== 1)
      throw new Error(
        "Pilot generated output must contain exactly one object.",
      );
    const item = objects[0] as Record<string, unknown>;
    if (
      item.assetId !== proof.object.assetId ||
      item.sourceJobId !== proof.claim.jobId ||
      item.reservationId !== proof.intent.reservationId ||
      item.objectKey !== proof.object.objectKey ||
      item.objectVersion !== proof.object.objectVersion ||
      item.checksumSha256 !== proof.object.checksumSha256 ||
      String(item.byteSize) !== proof.object.byteSize ||
      typeof item.mime !== "string" ||
      !Number.isSafeInteger(item.width) ||
      !Number.isSafeInteger(item.height)
    )
      throw new Error(
        "Creative output manifest differs from persisted terminal proof.",
      );
    const actualBytes = Number(proof.object.byteSize);
    const maxBytes =
      proof.intent.operation === "video" ? 52_428_800 : 10_485_760;
    if (
      !Number.isSafeInteger(actualBytes) ||
      actualBytes < 1 ||
      actualBytes > maxBytes
    )
      throw new Error(
        "Creative output bytes exceed the Pilot one-object bound.",
      );
    const inserted = rows<{ id: string }>(
      await execute(sql`INSERT INTO creative_media
          (workspace_id,created_by,id,object_key,storage_version,source_job_id,reservation_id,
           quota_ledger_family,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,
           duration_ms,status,upload_state,quota_state,multipart_state,expires_at)
        VALUES (${proof.claim.workspaceId},${job.actor_id},${item.assetId},${item.objectKey},${item.objectVersion},
          ${proof.claim.jobId},${proof.intent.reservationId},'generated','generated_output',${actualBytes},${actualBytes},
          ${item.mime},${item.checksumSha256},${item.width},${item.height},${item.durationMs ?? null},
          'ready','complete','committed','complete',clock_timestamp()+interval '100 years')
        ON CONFLICT (workspace_id,id) DO NOTHING RETURNING id`),
    );
    if (!inserted.length) {
      const [existing] = rows<{
        object_key: string;
        storage_version: string;
        checksum_sha256: string;
        source_job_id: string;
        quota_ledger_family: string;
      }>(
        await execute(sql`SELECT object_key,storage_version,checksum_sha256,source_job_id,quota_ledger_family
          FROM creative_media WHERE workspace_id=${proof.claim.workspaceId} AND id=${item.assetId} FOR UPDATE`),
      );
      if (
        existing?.object_key !== proof.object.objectKey ||
        existing.storage_version !== proof.object.objectVersion ||
        existing.checksum_sha256 !== proof.object.checksumSha256 ||
        existing.source_job_id !== proof.claim.jobId ||
        existing.quota_ledger_family !== "generated"
      )
        throw new Error(
          "Generated media identity conflicts with an existing asset.",
        );
    }
    const changed = rows<{ id: string }>(
      await execute(sql`UPDATE creative_jobs SET settlement_state='captured',version=version+1,updated_at=clock_timestamp()
        WHERE workspace_id=${proof.claim.workspaceId} AND id=${proof.claim.jobId}
          AND lease_token=${proof.claim.leaseToken} AND lease_until>clock_timestamp()
          AND claim_fence=${proof.claim.fence} AND execution_state='output_verified'
          AND settlement_state IN ('capture_pending','reconciling') RETURNING id`),
    );
    if (!changed.length && job.settlement_state !== "captured")
      throw new Error("Creative output capture projection was not applied.");
    if (typeof job.input_snapshot.variantId === "string") {
      const variant = rows<{ id: string }>(
        await execute(sql`UPDATE creative_variants SET lifecycle='ready',result_manifest=${JSON.stringify(job.result_manifest)}::jsonb,
            version=version+1,updated_at=clock_timestamp()
          WHERE workspace_id=${proof.claim.workspaceId} AND id=${job.input_snapshot.variantId}
            AND created_by=${job.actor_id} AND input_hash=${job.input_hash}
            AND submitted_input=${JSON.stringify(job.input_snapshot)}::jsonb
            AND lifecycle IN ('queued','running') RETURNING id`),
      );
      if (!variant.length) {
        const [alreadyReady] = rows<{ id: string }>(
          await execute(sql`SELECT id FROM creative_variants
            WHERE workspace_id=${proof.claim.workspaceId} AND id=${job.input_snapshot.variantId}
              AND created_by=${job.actor_id} AND input_hash=${job.input_hash}
              AND submitted_input=${JSON.stringify(job.input_snapshot)}::jsonb
              AND lifecycle='ready' AND result_manifest=${JSON.stringify(job.result_manifest)}::jsonb
            FOR UPDATE`),
        );
        if (alreadyReady) return;
        throw new Error("Approved Creative variant snapshot changed.");
      }
    }
    return;
  }
  if (result === "released") {
    if (!["never_dispatched", "terminal_no_output"].includes(proof.kind))
      throw new Error(
        "Creative financial release lacks definitive no-output proof.",
      );
    const changed = rows<{ id: string }>(
      await execute(sql`UPDATE creative_jobs SET settlement_state='released',output_quota_state='released',
          version=version+1,updated_at=clock_timestamp()
        WHERE workspace_id=${proof.claim.workspaceId} AND id=${proof.claim.jobId}
          AND lease_token=${proof.claim.leaseToken} AND lease_until>clock_timestamp()
          AND claim_fence=${proof.claim.fence} AND settlement_state IN ('release_pending','reconciling')
          RETURNING id`),
    );
    if (!changed.length && job.settlement_state !== "released")
      throw new Error("Creative release projection was not applied.");
    return;
  }
  if (proof.kind !== "deleted_output")
    throw new Error("Storage release requires exact deleted-output proof.");
  const [media] = rows<{ id: string }>(
    await execute(sql`UPDATE creative_media SET status='archived',quota_state='deleted',
        version=version+1,updated_at=clock_timestamp()
      WHERE workspace_id=${proof.claim.workspaceId} AND id=${proof.object.assetId}
        AND source_job_id=${proof.claim.jobId} AND reservation_id=${proof.intent.reservationId}
        AND quota_ledger_family='generated' AND object_key=${proof.object.objectKey}
        AND storage_version=${proof.object.objectVersion} AND checksum_sha256=${proof.object.checksumSha256}
        AND byte_size=${Number(proof.object.byteSize)} AND quota_state='committed'
        AND (status='ready' OR (status='archived'
          AND creative_generated_output_deletion_is_bound(workspace_id,source_job_id))) RETURNING id`),
  );
  if (!media) {
    const [alreadyDeleted] = rows<{ id: string }>(
      await execute(sql`SELECT id FROM creative_media
        WHERE workspace_id=${proof.claim.workspaceId} AND id=${proof.object.assetId}
          AND source_job_id=${proof.claim.jobId} AND reservation_id=${proof.intent.reservationId}
          AND quota_ledger_family='generated' AND object_key=${proof.object.objectKey}
          AND storage_version=${proof.object.objectVersion} AND checksum_sha256=${proof.object.checksumSha256}
          AND byte_size=${Number(proof.object.byteSize)} AND status='archived' AND quota_state='deleted' FOR UPDATE`),
    );
    if (!alreadyDeleted)
      throw new Error(
        "Generated media deletion projection does not match exact object version.",
      );
  }
  const changed = rows<{ id: string }>(
    await execute(sql`UPDATE creative_jobs SET output_quota_state='released',version=version+1,updated_at=clock_timestamp()
      WHERE workspace_id=${proof.claim.workspaceId} AND id=${proof.claim.jobId}
        AND lease_token=${proof.claim.leaseToken} AND lease_until>clock_timestamp()
        AND claim_fence=${proof.claim.fence} AND settlement_state='captured' RETURNING id`),
  );
  if (!changed.length)
    throw new Error("Creative storage deletion projection was not applied.");
}
