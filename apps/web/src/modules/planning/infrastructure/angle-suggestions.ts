import "server-only";
import { createHash } from "node:crypto";
import { validateRelayOutput } from "../application/relay-worker";
import {
  canonicalJson,
  PlanningError,
  validateAngleName,
} from "../domain/contracts";
import type { PlanningSqlConnection } from "./postgres-repository";

type StatusRow = {
  id: string;
  actor_id: string;
  audience_id: string;
  state: string;
  version: number;
  attempt: number;
  error_code: string | null;
  created_at: string | Date;
  can_cancel?: boolean;
};

const statusProjection =
  "id,actor_id,audience_id,state,version,attempt,error_code,created_at";

// Once a worker has claimed the request, clearing its lease can strand a
// reservation or make an ambiguous dispatch disappear from reconciliation.
const unclaimed = `q.state='pending' AND q.error_code IS NULL
  AND q.lease_token IS NULL AND q.lease_expires_at IS NULL
  AND q.cancel_requested_at IS NULL AND q.provider_operation_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM planning_request_attempts a
    WHERE a.workspace_id=q.workspace_id AND a.request_id=q.id)
  AND NOT EXISTS (SELECT 1 FROM planning_suggestion_results s
    WHERE s.workspace_id=q.workspace_id AND s.request_id=q.id)
  AND NOT EXISTS (SELECT 1 FROM planning_billing_settlement_outbox o
    WHERE o.workspace_id=q.workspace_id AND o.request_id=q.id)`;

const publicCodes = new Set([
  "GATEWAY_UNAVAILABLE",
  "RUNNER_UNAVAILABLE",
  "ENTITLEMENT_DENIED",
  "DEPENDENCY_UNAVAILABLE",
  "BRAND_PROMOTION_EXPIRED",
  "BILLING_UNAVAILABLE",
  "PROVIDER_CONFIRMED_NO_EXECUTION",
  "PROVIDER_FAILED",
  "OUTCOME_UNKNOWN",
  "INVALID_PROVIDER_RESULT",
]);

function status(row: StatusRow, resultId: string | null) {
  return {
    id: row.id,
    kind: "angle_suggestion",
    audienceId: row.audience_id,
    state: row.state,
    version: row.version,
    attempt: row.attempt,
    errorCode:
      row.error_code && publicCodes.has(row.error_code) ? row.error_code : null,
    resultId,
    canRetry: false,
    canCancel: row.can_cancel === true,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export function parseSuggestionIndices(indices: unknown): number[] {
  if (
    !Array.isArray(indices) ||
    indices.length < 1 ||
    indices.length > 5 ||
    indices.some(
      (index) => !Number.isInteger(index) || index < 0 || index > 4,
    ) ||
    new Set(indices).size !== indices.length
  ) {
    throw new PlanningError(
      "INVALID_INPUT",
      "Choose one to five distinct suggestions.",
      422,
    );
  }
  return indices;
}

type SuggestionRow = {
  id: string;
  request_id: string;
  audience_id: string;
  adapter_id: string;
  model_id: string;
  input_hash: string;
  remote_operation_id: string;
  billing_reservation_id: string;
  delivery_reference: string;
  validated_output: unknown;
  suggestions: unknown;
};
type SavedAngle = {
  id: string;
  name: string;
  description: string;
  version: number;
  provenance: "provider" | "manual";
  audience_id: string;
  archived_at: Date | null;
};
type Scope = {
  workspaceId: string;
  actorId: string;
  resolveAudience(id: string): Promise<{ version: number }>;
};
function missing(): never {
  throw new PlanningError("NOT_FOUND", "Angle suggestion not found.", 404);
}

// The result table alone proves neither completion nor a successful delivery.
// Require the matching attempt and capture evidence produced in the same worker transaction.
const proof = `
 SELECT s.id,s.request_id,s.adapter_id,s.model_id,s.suggestions,
        q.audience_id,q.input_hash,a.remote_operation_id,a.billing_reservation_id,a.delivery_reference,a.validated_output
 FROM planning_suggestion_results s
 JOIN planning_requests q ON q.workspace_id=s.workspace_id AND q.id=s.request_id
 JOIN planning_request_attempts a ON a.workspace_id=q.workspace_id AND a.request_id=q.id
   AND a.ordinal=q.attempt
 WHERE s.workspace_id=$1 AND q.actor_id=$2 AND q.created_by=q.actor_id
   AND q.kind='angle_suggestion' AND q.state='succeeded'
   AND q.audience_id IS NOT NULL AND q.thread_id IS NULL AND q.pilot_protocol IS NULL
   AND q.input=jsonb_build_object('audienceId',q.audience_id::text)
   AND q.cancel_requested_at IS NULL AND q.error_code IS NULL
   AND q.lease_token IS NULL AND q.lease_expires_at IS NULL
   AND a.phase='completed' AND a.dispatch_marked_at IS NOT NULL
   AND a.completed_at IS NOT NULL AND a.ended_at IS NOT NULL
   AND a.remote_operation_id=q.provider_operation_id AND btrim(a.remote_operation_id)<>''
   AND btrim(a.billing_reservation_id)<>'' AND btrim(a.delivery_reference)<>''
   AND a.billable_units>=0 AND a.billable_units<'Infinity'::numeric AND a.settlement_state IN ('capture_pending','captured')
   AND btrim(s.adapter_id)<>'' AND btrim(s.model_id)<>''
   AND EXISTS(SELECT 1 FROM planning_billing_settlement_outbox o
       WHERE o.workspace_id=q.workspace_id AND o.request_id=q.id AND o.attempt_id=a.id
       AND o.action='capture' AND o.reservation_id=a.billing_reservation_id
       AND o.delivery_reference=a.delivery_reference AND o.units=a.billable_units)`;

function suggestionHash(audienceId: string) {
  return createHash("sha256")
    .update(canonicalJson({ audienceId }))
    .digest("hex");
}

function verifiedSuggestions(row: SuggestionRow) {
  if (
    row.input_hash !== suggestionHash(row.audience_id) ||
    ![
      row.adapter_id,
      row.model_id,
      row.remote_operation_id,
      row.billing_reservation_id,
      row.delivery_reference,
    ].every((value) => typeof value === "string" && value.trim().length > 0)
  )
    return null;
  try {
    const parsed = validateRelayOutput("angle_suggestion", {
      suggestions: row.suggestions,
    });
    if (
      parsed.kind === "angle_suggestion" &&
      canonicalJson(row.validated_output) === canonicalJson(parsed) &&
      canonicalJson(row.suggestions) === canonicalJson(parsed.suggestions)
    )
      return parsed.suggestions;
  } catch {
    // A malformed stored response never becomes a new editable angle.
  }
  return null;
}

export function angleSuggestions(
  connection: PlanningSqlConnection,
  scope: Scope,
) {
  const { workspaceId, actorId } = scope;
  async function verifiedId(row: StatusRow) {
    if (row.state !== "succeeded") return null;
    const {
      rows: [candidate],
    } = await connection.query<SuggestionRow>(proof + " AND q.id=$3", [
      workspaceId,
      actorId,
      row.id,
    ]);
    return candidate && verifiedSuggestions(candidate) ? candidate.id : null;
  }
  async function load(id: string, lock: boolean) {
    const {
      rows: [source],
    } = await connection.query<SuggestionRow>(
      proof + " AND s.id=$3" + (lock ? " FOR UPDATE OF s" : ""),
      [workspaceId, actorId, id],
    );
    if (!source) missing();
    const items = verifiedSuggestions(source);
    if (!items) missing();
    await scope.resolveAudience(source.audience_id);
    const { rows } = await connection.query<
      SavedAngle & { suggestion_index: number; actor_id: string }
    >(
      `SELECT x.suggestion_index,x.actor_id,a.id,a.audience_id,a.name,a.description,a.version,a.provenance,a.archived_at
       FROM planning_suggestion_acceptances x JOIN planning_angles a
         ON a.workspace_id=x.workspace_id AND a.id=x.angle_id
       WHERE x.workspace_id=$1 AND x.result_id=$2
       ORDER BY a.id` + (lock ? " FOR UPDATE OF a" : ""),
      [workspaceId, id],
    );
    if (
      rows.some(
        (angle) =>
          angle.audience_id !== source.audience_id ||
          angle.actor_id !== actorId,
      ) ||
      new Set(rows.map((angle) => angle.id)).size !== rows.length
    )
      missing();
    const saved = new Map(rows.map((row) => [row.suggestion_index, row]));
    return { source, items, saved };
  }
  return {
    async request(
      audienceId: string,
      audienceVersion: number,
      objectiveVersion: number | null,
    ) {
      // Pilot only admits general chat. Persist the request without enqueuing
      // a provider effect or storing private source text in an unavailable job.
      const input = { audienceId };
      const versions = {
        audience: audienceVersion,
        objective: objectiveVersion,
      };
      const digest = suggestionHash(audienceId);
      const {
        rows: [row],
      } = await connection.query<StatusRow>(
        `INSERT INTO planning_requests(workspace_id,actor_id,created_by,kind,audience_id,
          state,error_code,input,input_hash,context_versions)
         VALUES ($1,$2,$2,'angle_suggestion',$3,'unavailable','BILLING_UNAVAILABLE',$4::jsonb,$5,$6::jsonb)
         RETURNING ${statusProjection}`,
        [
          workspaceId,
          actorId,
          audienceId,
          JSON.stringify(input),
          digest,
          JSON.stringify(versions),
        ],
      );
      return status(row, null);
    },
    async history(audienceId: string) {
      await scope.resolveAudience(audienceId);
      const { rows } = await connection.query<StatusRow>(
        `SELECT ${statusProjection},(${unclaimed}) AS can_cancel FROM planning_requests q
         WHERE workspace_id=$1 AND actor_id=$2 AND created_by=actor_id AND audience_id=$3 AND kind='angle_suggestion'
           AND pilot_protocol IS NULL AND thread_id IS NULL
         ORDER BY created_at DESC,id DESC LIMIT 10`,
        [workspaceId, actorId, audienceId],
      );
      const items = [];
      for (const row of rows) items.push(status(row, await verifiedId(row)));
      return { items };
    },
    async requestStatus(requestId: string) {
      const {
        rows: [row],
      } = await connection.query<StatusRow & { valid_scope: boolean }>(
        `SELECT ${statusProjection}, (${unclaimed}) AS can_cancel,
           (pilot_protocol IS NULL AND thread_id IS NULL AND created_by=actor_id) AS valid_scope
          FROM planning_requests q
         WHERE workspace_id=$1 AND id=$2 AND kind='angle_suggestion'`,
        [workspaceId, requestId],
      );
      if (!row) return null;
      if (row.actor_id !== actorId || !row.audience_id || !row.valid_scope)
        missing();
      await scope.resolveAudience(row.audience_id);
      return status(row, await verifiedId(row));
    },
    async cancelPending(requestId: string) {
      const {
        rows: [row],
      } = await connection.query<StatusRow>(
        `UPDATE planning_requests q SET state='cancelled',cancel_requested_at=clock_timestamp(),
          version=version+1, updated_at=GREATEST(updated_at, clock_timestamp())
          WHERE workspace_id=$1 AND id=$2 AND actor_id=$3 AND created_by=actor_id
            AND kind='angle_suggestion' AND thread_id IS NULL AND pilot_protocol IS NULL
            AND ${unclaimed}
          RETURNING ${statusProjection}`,
        [workspaceId, requestId, actorId],
      );
      if (!row)
        throw new PlanningError(
          "INVALID_TRANSITION",
          "Only unclaimed pending suggestions can be cancelled.",
          409,
        );
      return status(row, null);
    },
    async detail(resultId: string) {
      const { source, items, saved } = await load(resultId, false);
      return {
        id: source.id,
        requestId: source.request_id,
        audienceId: source.audience_id,
        adapterId: source.adapter_id,
        modelId: source.model_id,
        suggestions: items.map(({ name, description }, index) => {
          const angle = saved.get(index);
          return {
            index,
            name,
            description,
            acceptedAngle: angle
              ? {
                  id: angle.id,
                  audienceId: angle.audience_id,
                  name: angle.name,
                  description: angle.description,
                  version: angle.version,
                  provenance: angle.provenance,
                  active: angle.archived_at === null,
                }
              : null,
          };
        }),
      };
    },
    async accept(resultId: string, indices: number[]) {
      const { source, items, saved } = await load(resultId, true);
      const created: string[] = [];
      let changed = false;
      const angleIds: string[] = [];
      for (const index of indices) {
        const earlier = saved.get(index);
        if (earlier) {
          angleIds.push(earlier.id);
          continue;
        }
        const { name, description } = items[index];
        const { normalizedName } = validateAngleName(name);
        const {
          rows: [inserted],
        } = await connection.query<{ id: string }>(
          `INSERT INTO planning_angles(workspace_id,created_by,audience_id,name,normalized_name,description,provenance,request_id)
           VALUES($1,$2,$3,$4,$5,$6,'provider',$7)
           ON CONFLICT (workspace_id,audience_id,normalized_name) WHERE archived_at IS NULL DO NOTHING RETURNING id`,
          [
            workspaceId,
            actorId,
            source.audience_id,
            name,
            normalizedName,
            description,
            source.request_id,
          ],
        );
        let angleId = inserted?.id;
        if (angleId) created.push(angleId);
        else {
          const {
            rows: [existing],
          } = await connection.query<{ id: string; description: string }>(
            `SELECT id,description FROM planning_angles WHERE workspace_id=$1 AND audience_id=$2
               AND normalized_name=$3 AND archived_at IS NULL FOR UPDATE`,
            [workspaceId, source.audience_id, normalizedName],
          );
          if (!existing || existing.description !== description) {
            throw new PlanningError(
              "VERSION_CONFLICT",
              "An angle with that name has a different description. Review the existing angle.",
              409,
            );
          }
          if ([...saved.values()].some((angle) => angle.id === existing.id))
            throw new PlanningError(
              "VERSION_CONFLICT",
              "This angle is already linked to another suggestion in this result.",
              409,
            );
          angleId = existing.id;
        }
        await connection.query(
          `INSERT INTO planning_suggestion_acceptances(workspace_id,result_id,suggestion_index,angle_id,actor_id)
           VALUES ($1,$2,$3,$4,$5)`,
          [workspaceId, resultId, index, angleId, actorId],
        );
        changed = true;
        angleIds.push(angleId);
      }
      return {
        result: { resultId, audienceId: source.audience_id, angleIds },
        created,
        changed,
      };
    },
  };
}
