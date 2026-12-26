import "server-only";
import { createHash } from "node:crypto";
import { PlanningError } from "../domain/contracts";
import { type ProposalDraft, relayProposal } from "../domain/relay-proposal";
import type { PlanningSqlConnection } from "./postgres-repository";

// Pilot Relay admits general chat only. A saved legacy campaign proposal
// must match its user message, assistant reply and completed paid attempt.
// Never treat a general response or a standalone proposal row as authority.
export async function readRelayProposal(
  connection: PlanningSqlConnection,
  workspaceId: string,
  actorId: string,
  selector: { requestId: string } | { decisionId: string },
) {
  const decide = "decisionId" in selector;
  const [row] = (
    await connection.query<{
      id: string;
      version: number;
      state: string;
      accepted_campaign_id: string | null;
      draft_payload: unknown;
      request_id: string;
      request_version: number;
      input_hash: string;
      text: string;
    }>(
      `SELECT p.id,p.version,p.state,p.accepted_campaign_id,p.draft_payload,p.request_id,r.version AS request_version,r.input_hash,u.text
      FROM planning_proposals p
      JOIN planning_requests r ON r.workspace_id=p.workspace_id AND r.id=p.request_id AND r.thread_id=p.thread_id
      JOIN planning_messages m ON m.workspace_id=p.workspace_id AND m.id=p.message_id AND m.thread_id=p.thread_id AND m.request_id=p.request_id
      JOIN planning_messages u ON u.workspace_id=p.workspace_id AND u.thread_id=p.thread_id AND u.request_id=p.request_id AND u.role='user'
      JOIN planning_request_attempts a ON a.workspace_id=r.workspace_id AND a.request_id=r.id AND a.ordinal=r.attempt
      WHERE p.workspace_id=$1 AND p.created_by=$2 AND r.actor_id=$2 AND r.created_by=$2 AND m.created_by=$2 AND u.created_by=$2
        AND m.role='assistant' AND u.intent='campaign' AND m.sequence>u.sequence
        AND r.input=jsonb_build_object('intent','campaign','messageId',u.id::text)
        AND r.kind='chat' AND r.state='succeeded' AND r.cancel_requested_at IS NULL AND r.error_code IS NULL
        AND r.lease_token IS NULL AND r.lease_expires_at IS NULL AND r.pilot_protocol IS NULL AND r.brand_snapshot IS NULL
        AND a.phase='completed' AND a.dispatch_marked_at IS NOT NULL AND a.completed_at IS NOT NULL AND a.ended_at IS NOT NULL
        AND a.remote_operation_id=r.provider_operation_id AND btrim(a.remote_operation_id)<>''
        AND btrim(a.billing_reservation_id)<>'' AND btrim(a.delivery_reference)<>''
        AND a.billable_units>=0 AND a.billable_units<'Infinity'::numeric
        AND a.validated_output=jsonb_build_object('kind','chat','text',m.text,'proposal',p.draft_payload)
        AND EXISTS(SELECT 1 FROM planning_billing_settlement_outbox o
          WHERE o.workspace_id=r.workspace_id AND o.request_id=r.id AND o.attempt_id=a.id AND o.action='capture'
            AND o.reservation_id=a.billing_reservation_id AND o.delivery_reference=a.delivery_reference AND o.units=a.billable_units
            -- The completed answer remains valid when capture reconciliation
            -- is uncertain. A draft decision never retries that capture.
            AND ((a.settlement_state='capture_pending' AND o.state IN ('pending','running'))
              OR (a.settlement_state='captured' AND o.state='succeeded')
              OR (a.settlement_state='unknown' AND o.state='unknown' AND o.attempts>0)))
        AND NOT EXISTS(SELECT 1 FROM planning_proposals other
          WHERE other.workspace_id=p.workspace_id AND other.request_id=p.request_id AND other.id<>p.id)
        ${decide ? "AND p.id=$3 FOR UPDATE OF p" : "AND p.request_id=$3"}`,
      [workspaceId, actorId, decide ? selector.decisionId : selector.requestId],
    )
  ).rows;
  if (
    !row ||
    row.input_hash !==
      createHash("sha256")
        .update(
          JSON.stringify({
            text: row.text,
            intent: "campaign",
            brandReference: null,
          }),
        )
        .digest("hex")
  )
    return null;
  try {
    return {
      requestId: row.request_id,
      requestVersion: row.request_version,
      proposal: relayProposal({
        id: row.id,
        version: row.version,
        state: row.state,
        acceptedCampaignId: row.accepted_campaign_id,
        draft: row.draft_payload,
      }),
    };
  } catch {
    return null;
  }
}

type ResolveAudience = (
  id: string,
) => Promise<{ name: string; version: number }>;

async function readSelection(
  connection: PlanningSqlConnection,
  workspaceId: string,
  draft: ProposalDraft,
  resolveAudience: ResolveAudience,
  lock: boolean,
) {
  const audience = draft.audienceId
    ? await resolveAudience(draft.audienceId).catch((error) => {
        if (
          error instanceof PlanningError &&
          (error.code === "NOT_FOUND" ||
            (!lock && error.code === "DEPENDENCY_UNAVAILABLE"))
        )
          return null;
        throw error;
      })
    : null;
  const ids = draft.angleIds ?? [];
  const rows =
    audience && ids.length
      ? (
          await connection.query<{ id: string; name: string }>(
            `SELECT id,name FROM planning_angles WHERE workspace_id=$1 AND audience_id=$2
      AND archived_at IS NULL AND id=ANY($3::uuid[]) ORDER BY id ${lock ? "FOR UPDATE" : ""}`,
            [workspaceId, draft.audienceId, ids],
          )
        ).rows
      : [];
  const names = new Map(rows.map((row) => [row.id, row.name]));
  return { audience, angleNames: ids.map((id) => names.get(id) ?? null) };
}

// Read labels from their current owners, never from model output or a receipt.
export async function proposalSelection(
  connection: PlanningSqlConnection,
  workspaceId: string,
  draft: ProposalDraft,
  resolveAudience: ResolveAudience,
) {
  const { audience, angleNames } = await readSelection(
    connection,
    workspaceId,
    draft,
    resolveAudience,
    false,
  );
  return { audienceName: audience?.name ?? null, angleNames };
}

export async function resolveProposalDraft(
  connection: PlanningSqlConnection,
  workspaceId: string,
  draft: ProposalDraft,
  resolveAudience: ResolveAudience,
) {
  const { audience, angleNames } = await readSelection(
    connection,
    workspaceId,
    draft,
    resolveAudience,
    true,
  );
  if ((draft.audienceId && !audience) || angleNames.includes(null))
    throw new PlanningError(
      "INVALID_INPUT",
      "The proposed audience or angles are no longer available.",
      422,
    );
  return {
    objectiveText: draft.objectiveText ?? null,
    objectiveVersion: null,
    audienceId: draft.audienceId ?? null,
    audienceSnapshot: audience
      ? { label: audience.name, version: audience.version }
      : null,
    angleIds: draft.angleIds ?? [],
  };
}
