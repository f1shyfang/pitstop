import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { validateRelayOutput } from "../application/relay-worker";
import {
  canonicalJson,
  canonicalJsonBytes,
  isUuid,
  PlanningError,
} from "../domain/contracts";
import type { PlanningCampaignAuditRecorder } from "./audit-actions";
import type { PlanningSqlConnection } from "./postgres-repository";

const uuid = z
  .string()
  .refine(isUuid)
  .transform((value) => value.toLowerCase());
const text = z.string().refine(
  (value) =>
    value.isWellFormed() &&
    [...value].length <= 2000 &&
    [...value].every((character) => {
      const code = character.codePointAt(0) ?? 0;
      return (
        code === 9 ||
        code === 10 ||
        code === 13 ||
        (code >= 32 && (code < 127 || code > 159))
      );
    }),
);
const draftSchema = z
  .strictObject({
    objectiveText: text.optional(),
    audienceId: uuid.optional(),
    angleIds: z
      .array(uuid)
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
  })
  .refine((draft) => !draft.angleIds?.length || draft.audienceId !== undefined);
export type ProposalDraft = z.infer<typeof draftSchema>;
const decisionSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2147483647),
  reviewedDraft: draftSchema.optional(),
});
export function parseProposalDecision(
  value: unknown,
  action: "accept" | "reject",
) {
  const parsed = (
    action === "accept"
      ? decisionSchema
      : decisionSchema.omit({ reviewedDraft: true })
  ).safeParse(value);
  if (!parsed.success || canonicalJsonBytes(value) > 32768)
    throw new PlanningError(
      "INVALID_INPUT",
      "Review a valid proposal version and bounded replacement draft. A supplied draft replaces every source field.",
      422,
    );
  return parsed.data as {
    expectedVersion: number;
    reviewedDraft?: ProposalDraft;
  };
}
type Row = {
  id: string;
  thread_id: string;
  request_id: string;
  message_id: string;
  version: number;
  state: "proposed" | "accepted" | "rejected" | "superseded";
  schema_version: number;
  accepted_campaign_id: string | null;
  draft_payload: unknown;
  validated_output: unknown;
  message_text: string;
  prompt_text: string;
  prompt_intent: "general" | "campaign";
  input_hash: string;
  brand_knowledge_revision: number | null;
  remote_operation_id: string;
  billing_reservation_id: string;
  delivery_reference: string;
};
type Scope = {
  workspaceId: string;
  actorId: string;
  resolveAudience(id: string): Promise<{ name: string; version: number }>;
  campaignAudit: PlanningCampaignAuditRecorder;
  audit(action: "accepted" | "rejected", id: string): Promise<void>;
};
export type ProposalDecisionResult = {
  proposalId: string;
  state: "accepted" | "rejected";
  version: number;
  campaignId: string | null;
};
// The existing HTTP capacity contract checks the newly created campaign's
// ID and initial version in the same transaction. The proposal has its own
// version, which is the one the decision API returns.
const receiptSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("accepted"),
    id: uuid,
    version: z.literal(1),
    proposalId: uuid,
    proposalVersion: z.number().int().positive(),
  }),
  z.strictObject({
    state: z.literal("rejected"),
    proposalId: uuid,
    version: z.number().int().positive(),
    campaignId: z.null(),
  }),
]);
function missing(): never {
  throw new PlanningError("NOT_FOUND", "Campaign proposal not found.", 404);
}
function conflict(
  message = "The proposal changed. Reload its current state before deciding.",
): never {
  throw new PlanningError("VERSION_CONFLICT", message, 409);
}

// The worker dispatches the earliest user message for the request. Require
// exactly that prompt and one later assistant reply in the original thread.
const proof = `SELECT p.id,p.thread_id,p.request_id,p.message_id,p.version,p.state,p.schema_version,p.accepted_campaign_id,p.draft_payload,
 a.validated_output,m.text AS message_text,u.text AS prompt_text,u.intent AS prompt_intent,
 q.input_hash,q.brand_knowledge_revision,a.remote_operation_id,a.billing_reservation_id,a.delivery_reference
 FROM planning_proposals p
 JOIN planning_requests q ON q.workspace_id=p.workspace_id AND q.id=p.request_id AND q.thread_id=p.thread_id
 JOIN planning_messages m ON m.workspace_id=p.workspace_id AND m.id=p.message_id AND m.thread_id=p.thread_id AND m.request_id=q.id
 JOIN planning_messages u ON u.workspace_id=q.workspace_id AND u.request_id=q.id AND u.thread_id=q.thread_id
  AND u.role='user' AND u.created_by=q.actor_id AND u.sequence<m.sequence
 JOIN planning_request_attempts a ON a.workspace_id=q.workspace_id AND a.request_id=q.id AND a.ordinal=q.attempt
 WHERE p.workspace_id=$1 AND q.actor_id=$2 AND q.created_by=q.actor_id AND p.created_by=q.actor_id AND m.created_by=q.actor_id
 AND q.kind='chat' AND q.audience_id IS NULL AND q.state='succeeded' AND q.pilot_protocol IS NULL
 AND q.cancel_requested_at IS NULL AND q.error_code IS NULL AND q.lease_token IS NULL AND q.lease_expires_at IS NULL
 AND q.input_hash ~ '^[a-f0-9]{64}$' AND q.input->>'intent' IN ('general','campaign')
 AND q.input=jsonb_build_object('intent',u.intent,'messageId',u.id::text)
 AND m.role='assistant' AND m.intent='general'
 AND (SELECT count(*) FROM planning_messages sibling WHERE sibling.workspace_id=q.workspace_id AND sibling.request_id=q.id)=2
 AND a.brand_snapshot IS NOT DISTINCT FROM q.brand_snapshot
 AND a.brand_snapshot_hash IS NOT DISTINCT FROM q.brand_snapshot_hash
 AND a.brand_knowledge_revision IS NOT DISTINCT FROM q.brand_knowledge_revision
 AND CASE
  WHEN q.brand_snapshot IS NULL THEN q.brand_snapshot_hash IS NULL AND q.brand_knowledge_revision IS NULL
  WHEN jsonb_typeof(q.brand_snapshot)='object' THEN
    q.brand_snapshot_hash IS NOT NULL AND q.brand_knowledge_revision IS NOT NULL
    AND q.brand_snapshot @> jsonb_build_object('schemaVersion',2,'workspaceId',q.workspace_id::text,
      'knowledgeRevision',q.brand_knowledge_revision,'contentHash',q.brand_snapshot_hash)
    -- Brand v2 hashes the canonical content independently of its capture time.
    -- Check both stored copies without projecting private context into history.
    AND encode(sha256(convert_to(planning_canonical_jsonb(q.brand_snapshot - 'capturedAt' - 'contentHash'),'UTF8')),'hex')=q.brand_snapshot_hash
  ELSE false END
 AND NOT EXISTS(SELECT 1 FROM planning_messages linked JOIN planning_message_media ref ON ref.workspace_id=linked.workspace_id AND ref.message_id=linked.id
  WHERE linked.workspace_id=q.workspace_id AND linked.request_id=q.id)
 AND (SELECT count(*) FROM planning_proposals sibling WHERE sibling.workspace_id=p.workspace_id AND sibling.request_id=p.request_id)=1
 AND a.phase='completed' AND a.dispatch_marked_at IS NOT NULL AND a.completed_at IS NOT NULL AND a.ended_at IS NOT NULL
 AND a.remote_operation_id=q.provider_operation_id AND btrim(a.remote_operation_id)<>''
 AND btrim(a.billing_reservation_id)<>'' AND btrim(a.delivery_reference)<>''
 AND a.billable_units>=0 AND a.billable_units<'Infinity'::numeric AND a.settlement_state IN ('capture_pending','captured')
 AND EXISTS(SELECT 1 FROM planning_billing_settlement_outbox o WHERE o.workspace_id=q.workspace_id AND o.request_id=q.id AND o.attempt_id=a.id
  AND o.action='capture' AND o.reservation_id=a.billing_reservation_id AND o.delivery_reference=a.delivery_reference AND o.units=a.billable_units)`;
// appendMessage used JSON.stringify in this exact field order. Older
// unbranded messages predate the optional Brand reference.
function matchesPrompt(row: Row) {
  if (!row.prompt_text.trim()) return false;
  const hash = (value: unknown) =>
    createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const message = { text: row.prompt_text, intent: row.prompt_intent };
  const revision = row.brand_knowledge_revision;
  if (revision === null && hash(message) === row.input_hash) return true;
  const brandReference =
    revision === null
      ? null
      : { kind: "current", expectedKnowledgeRevision: revision };
  return hash({ ...message, brandReference }) === row.input_hash;
}
function verified(row: Row): ProposalDraft | null {
  if (
    !matchesPrompt(row) ||
    ![
      row.remote_operation_id,
      row.billing_reservation_id,
      row.delivery_reference,
    ].every((value) => typeof value === "string" && !!value.trim()) ||
    row.schema_version !== 1 ||
    !Number.isSafeInteger(row.version) ||
    row.version < 1 ||
    !["proposed", "accepted", "rejected", "superseded"].includes(row.state) ||
    (row.state === "accepted"
      ? !isUuid(row.accepted_campaign_id)
      : row.accepted_campaign_id !== null)
  )
    return null;
  const draft = draftSchema.safeParse(row.draft_payload);
  if (!draft.success || canonicalJsonBytes(row.draft_payload) > 32768)
    return null;
  try {
    const output = validateRelayOutput("chat", row.validated_output);
    if (
      output.kind !== "chat" ||
      output.proposal === undefined ||
      output.text !== row.message_text ||
      canonicalJson(output) !== canonicalJson(row.validated_output) ||
      canonicalJson(output.proposal) !== canonicalJson(row.draft_payload)
    )
      return null;
  } catch {
    return null;
  }
  return draft.data;
}
export function campaignProposals(
  connection: PlanningSqlConnection,
  scope: Scope,
) {
  const { workspaceId, actorId } = scope;
  async function load(id: string, lock = false) {
    const {
      rows: [row],
    } = await connection.query<Row>(
      `${proof} AND p.id=$3${lock ? " FOR UPDATE OF p" : ""}`,
      [workspaceId, actorId, id],
    );
    if (!row) missing();
    const draft = verified(row);
    if (!draft) missing();
    return { row, draft };
  }
  function receipt(value: unknown, id: string, action: "accept" | "reject") {
    const parsed = receiptSchema.safeParse(value);
    if (
      !parsed.success ||
      parsed.data.proposalId !== id ||
      parsed.data.state !== (action === "accept" ? "accepted" : "rejected")
    )
      conflict("The earlier proposal receipt could not be verified.");
    const stored = parsed.data;
    return stored.state === "accepted"
      ? {
          proposalId: stored.proposalId,
          state: stored.state,
          version: stored.proposalVersion,
          campaignId: stored.id,
        }
      : stored;
  }
  return {
    async detail(id: string) {
      const { row, draft } = await load(id);
      return {
        id: row.id,
        threadId: row.thread_id,
        requestId: row.request_id,
        messageId: row.message_id,
        version: row.version,
        state: row.state,
        draft,
        acceptedCampaignId: row.accepted_campaign_id,
      };
    },
    async withPointers(messages: Record<string, unknown>[]) {
      if (messages.length > 50)
        throw new PlanningError(
          "DEPENDENCY_UNAVAILABLE",
          "Proposal message projection is unavailable for this page.",
          503,
        );
      const candidates = messages.filter(
        (row) => row.role === "assistant" && isUuid(row.id),
      );
      if (!candidates.length) return messages;
      const { rows } = await connection.query<Row>(
        `${proof} AND p.message_id=ANY($3::uuid[]) ORDER BY p.id`,
        [workspaceId, actorId, candidates.map((row) => row.id)],
      );
      const ids = new Map(
        rows
          .filter((row) => verified(row) !== null)
          .map((row) => [row.message_id, row.id]),
      );
      return messages.map((message) =>
        ids.has(String(message.id))
          ? { ...message, proposalId: ids.get(String(message.id)) }
          : message,
      );
    },
    async decide(
      id: string,
      action: "accept" | "reject",
      command: { expectedVersion: number; reviewedDraft?: ProposalDraft },
      key: string,
    ): Promise<ProposalDecisionResult> {
      const operation =
          action === "accept" ? "campaign.create" : "proposal.reject",
        digest = createHash("sha256")
          .update(
            canonicalJson({
              workspaceId,
              actorId,
              proposalId: id,
              action,
              expectedVersion: command.expectedVersion,
              reviewedDraft: command.reviewedDraft ?? null,
            }),
          )
          .digest("hex");
      const { rows: claimed } = await connection.query<{ id: string }>(
        `INSERT INTO planning_idempotency(workspace_id,actor_id,operation,key,input_hash,expires_at)
    VALUES($1,$2,$3,$4,$5,'infinity'::timestamptz) ON CONFLICT(workspace_id,actor_id,operation,key) DO NOTHING RETURNING id`,
        [workspaceId, actorId, operation, key, digest],
      );
      if (!claimed.length) {
        const {
          rows: [prior],
        } = await connection.query<{ input_hash: string; result: unknown }>(
          "SELECT input_hash,result FROM planning_idempotency WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4",
          [workspaceId, actorId, operation, key],
        );
        if (prior?.input_hash !== digest)
          throw new PlanningError(
            "IDEMPOTENCY_CONFLICT",
            "This key was already used for a different proposal decision.",
            409,
          );
        return receipt(prior.result, id, action);
      }
      const { row, draft } = await load(id, true);
      const save = async (result: ProposalDecisionResult) => {
        await connection.query(
          "UPDATE planning_idempotency SET result=$6::text::jsonb WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4 AND input_hash=$5",
          [
            workspaceId,
            actorId,
            operation,
            key,
            digest,
            JSON.stringify(
              result.state === "accepted"
                ? {
                    id: result.campaignId,
                    version: 1,
                    proposalId: result.proposalId,
                    state: result.state,
                    proposalVersion: result.version,
                  }
                : result,
            ),
          ],
        );
        return result;
      };
      if (row.state !== "proposed") {
        if (row.state !== (action === "accept" ? "accepted" : "rejected"))
          conflict(
            "This proposal already has a different decision. Its saved campaign was not changed.",
          );
        const {
          rows: [earlier],
        } = await connection.query<{ input_hash: string; result: unknown }>(
          `SELECT input_hash,result FROM planning_idempotency WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND result->>'proposalId'=$4 ORDER BY created_at,id LIMIT 1`,
          [workspaceId, actorId, operation, id],
        );
        if (earlier?.input_hash === digest) {
          const original = receipt(earlier.result, id, action);
          if (
            original.version !== row.version ||
            original.campaignId !== row.accepted_campaign_id
          )
            conflict();
          return save(original);
        }
        conflict(
          "This proposal already has a different decision. Its saved campaign was not changed.",
        );
      }
      if (row.version !== command.expectedVersion) conflict();
      let campaignId: string | null = null;
      if (action === "accept") {
        const selected = command.reviewedDraft ?? draft;
        const audience = selected.audienceId
          ? await scope.resolveAudience(selected.audienceId)
          : null;
        const {
          rows: [created],
        } = await connection.query<{ id: string; version: number }>(
          `INSERT INTO planning_campaigns(workspace_id,created_by,objective_text,objective_version,audience_id,audience_snapshot,current_step)
     VALUES($1,$2,$3,NULL,$4,$5::text::jsonb,1) RETURNING id,version`,
          [
            workspaceId,
            actorId,
            selected.objectiveText?.trim() || null,
            selected.audienceId ?? null,
            JSON.stringify(
              audience
                ? { label: audience.name, version: audience.version }
                : null,
            ),
          ],
        );
        if (created?.version !== 1)
          throw Error("PROPOSAL_CAMPAIGN_INSERT_FAILED");
        campaignId = created.id;
        const angles = selected.angleIds ?? [];
        if (angles.length) {
          const { rows } = await connection.query<{
            id: string;
            audience_id: string;
            archived_at: Date | null;
          }>(
            "SELECT id,audience_id,archived_at FROM planning_angles WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE",
            [workspaceId, [...angles].sort()],
          );
          if (rows.length !== angles.length)
            throw new PlanningError(
              "NOT_FOUND",
              "Selected Planning references are unavailable.",
              404,
            );
          if (
            rows.some(
              (angle) =>
                angle.archived_at !== null ||
                angle.audience_id !== selected.audienceId,
            )
          )
            conflict(
              "Selected angles changed. Review the current audience and angles.",
            );
        }
        for (const [position, angleId] of angles.entries())
          await connection.query(
            "INSERT INTO planning_campaign_angles(workspace_id,campaign_id,angle_id,position) VALUES($1,$2,$3,$4)",
            [workspaceId, campaignId, angleId, position],
          );
        await scope.campaignAudit("created", campaignId, {
          source: "http",
          key,
          digest,
        });
      }
      const state = action === "accept" ? "accepted" : "rejected";
      await connection.query(
        "UPDATE planning_proposals SET state=$3,version=version+1,accepted_campaign_id=$4,updated_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2",
        [workspaceId, id, state, campaignId],
      );
      await scope.audit(state, id);
      return save({
        proposalId: id,
        state,
        version: row.version + 1,
        campaignId,
      });
    },
  };
}
