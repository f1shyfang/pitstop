import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  GeneratedOutputEvidenceBinding,
  GeneratedOutputIntent,
  GeneratedOutputLocator,
} from "@/modules/billing/application/generated-output-quota";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const IMAGE_MAX = "10485760";
const VIDEO_MAX = "52428800";

function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : ((value as { rows?: T[] }).rows ?? []);
}

function fail(): never {
  throw new Error(
    "Persisted Creative generated-output job evidence is unavailable.",
  );
}

function limitFor(operation: string) {
  if (operation === "image" || operation === "persona_base") return IMAGE_MAX;
  if (operation === "video") return VIDEO_MAX;
  return fail();
}

type Job = {
  id: string;
  workspace_id: string;
  actor_id: string;
  input_hash: string;
  operation: string;
  execution_state: string;
  settlement_state: string;
  output_quota_reservation_id: string | null;
  output_quota_key: string | null;
  output_quota_bytes: string | null;
  output_quota_state: string;
};

export function generatedOutputBindingHash(input: {
  workspaceId: string;
  jobId: string;
  actorId: string;
  inputHash: string;
  operation: string;
  requestedBytes: string;
}) {
  return createHash("sha256")
    .update(
      [
        input.workspaceId,
        input.jobId,
        input.actorId,
        input.inputHash,
        input.operation,
        "1",
        input.requestedBytes,
      ].join("\n"),
    )
    .digest("hex");
}

async function lock(tx: AppTx, locator: GeneratedOutputLocator): Promise<Job> {
  if (!UUID.test(locator.workspaceId) || !UUID.test(locator.jobId))
    return fail();
  const [job] = rows<Job>(
    await tx.execute(sql`
    SELECT id,workspace_id,actor_id,input_hash,operation,execution_state,settlement_state,
           output_quota_reservation_id,output_quota_key,output_quota_bytes::text,output_quota_state
      FROM creative_jobs
     WHERE workspace_id=${locator.workspaceId} AND id=${locator.jobId}
     FOR UPDATE
  `),
  );
  if (!job) return fail();
  return job;
}

function project(
  job: Job,
  locator: GeneratedOutputLocator,
): GeneratedOutputIntent {
  if (
    job.id !== locator.jobId ||
    job.workspace_id !== locator.workspaceId ||
    !UUID.test(job.actor_id) ||
    !SHA256.test(job.input_hash)
  )
    return fail();
  limitFor(job.operation);
  return {
    workspaceId: job.workspace_id,
    jobId: job.id,
    actorId: job.actor_id,
    inputHash: job.input_hash,
    operation: job.operation as GeneratedOutputIntent["operation"],
    executionState: job.execution_state,
    settlementState: job.settlement_state,
    reservationId: job.output_quota_reservation_id,
    reservationKey: job.output_quota_key,
    reservationBytes: job.output_quota_bytes,
    quotaState: job.output_quota_state,
  };
}

export function createCreativePilotGeneratedOutputEvidenceBinding(): GeneratedOutputEvidenceBinding {
  return {
    async lockIntent(tx, locator) {
      return project(await lock(tx, locator), locator);
    },
    async attachReservation(tx, facts, reservationId, bytes) {
      if (
        !UUID.test(reservationId) ||
        bytes !== limitFor(facts.operation) ||
        facts.reservationId !== null ||
        facts.reservationKey !== null ||
        facts.quotaState !== "none"
      )
        return fail();
      const changed = rows(
        await tx.execute(sql`
        UPDATE creative_jobs
           SET output_quota_reservation_id=${reservationId},
               output_quota_key=${`creative:pilot-output:${facts.jobId}`},
               output_quota_bytes=${bytes}::bigint,
               output_quota_state='reserved',version=version+1,updated_at=clock_timestamp()
         WHERE workspace_id=${facts.workspaceId} AND id=${facts.jobId} AND actor_id=${facts.actorId}
           AND input_hash=${facts.inputHash} AND operation=${facts.operation}
           AND execution_state='queued' AND settlement_state='reserved'
           AND output_quota_state='none' AND output_quota_reservation_id IS NULL AND output_quota_key IS NULL
        RETURNING id
      `),
      );
      if (changed.length !== 1) return fail();
    },
  };
}
