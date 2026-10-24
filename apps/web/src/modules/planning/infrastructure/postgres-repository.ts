import "server-only";
import { createHash } from "node:crypto";
import { PlanningError } from "../domain/contracts";
import type {
  CampaignChannel,
  CampaignDraft,
  CampaignFormat,
  CampaignPace,
} from "../domain/model";

/** Thin adapter target for the shared Identity AppTx. The caller owns BEGIN/COMMIT. */
export interface PlanningSqlConnection {
  query<T>(
    statement: string,
    parameters?: readonly unknown[],
  ): Promise<{ rows: T[]; rowCount?: number }>;
}

export type ObjectiveRow = {
  id: string;
  workspace_id: string;
  text: string;
  version: number;
  created_at: Date;
  updated_at: Date;
};
export type CampaignRow = {
  id: string;
  workspace_id: string;
  version: number;
  state: CampaignDraft["state"];
  audience_id: string | null;
  objective_text: string | null;
  objective_version: number | null;
  audience_snapshot: { label: string; version: number } | null;
  channel: CampaignDraft["channel"];
  format: CampaignDraft["format"];
  pace: CampaignDraft["pace"];
  spoken_captions: boolean | null;
  current_step: number;
  review_brief_id: string | null;
  archived_at: Date | null;
  created_at?: Date;
};

function hash(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export class PlanningPostgresRepository {
  constructor(private readonly connection: PlanningSqlConnection) {}

  async getObjective(workspaceId: string): Promise<ObjectiveRow | null> {
    const result = await this.connection.query<ObjectiveRow>(
      "SELECT id,workspace_id,text,version,created_at,updated_at FROM planning_objectives WHERE workspace_id=$1 LIMIT 1",
      [workspaceId],
    );
    return result.rows[0] ?? null;
  }

  async saveObjective(input: {
    workspaceId: string;
    actorId: string;
    text: string;
    expectedVersion: number | null;
    idempotencyKey: string;
  }): Promise<ObjectiveRow> {
    const operation = "objective.patch";
    const digest = hash({
      text: input.text,
      expectedVersion: input.expectedVersion,
    });
    const claimed = await this.claimIdempotency(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
    );
    if (!claimed)
      return this.replayObjective(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      );
    let row: ObjectiveRow | undefined;
    if (input.expectedVersion === null) {
      const inserted = await this.connection.query<ObjectiveRow>(
        `INSERT INTO planning_objectives(workspace_id,created_by,text) VALUES($1,$2,$3)
         ON CONFLICT (workspace_id) DO NOTHING RETURNING id,workspace_id,text,version,created_at,updated_at`,
        [input.workspaceId, input.actorId, input.text],
      );
      row = inserted.rows[0];
    } else {
      const updated = await this.connection.query<ObjectiveRow>(
        `UPDATE planning_objectives SET text=$3,version=version+1,updated_at=now()
         WHERE workspace_id=$1 AND id=(SELECT id FROM planning_objectives WHERE workspace_id=$1)
           AND version=$2 RETURNING id,workspace_id,text,version,created_at,updated_at`,
        [input.workspaceId, input.expectedVersion, input.text],
      );
      row = updated.rows[0];
    }
    if (!row)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "The goal changed. Reload and try again.",
        409,
      );
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      row.id,
    );
    return row;
  }

  async createCampaign(input: {
    workspaceId: string;
    actorId: string;
    idempotencyKey: string;
  }): Promise<CampaignRow> {
    const operation = "campaign.create";
    const digest = hash({});
    const claimed = await this.claimIdempotency(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
    );
    if (!claimed) {
      const prior = await this.findIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
      );
      if (prior?.input_hash !== digest)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This create key was already used.",
          409,
        );
      if (prior?.result_id) {
        const replay = await this.getCampaign(
          input.workspaceId,
          prior.result_id,
        );
        if (replay) return replay;
      }
      throw new PlanningError(
        "VERSION_CONFLICT",
        "The earlier create is still being reconciled.",
        409,
      );
    }
    const inserted = await this.connection.query<CampaignRow>(
      `INSERT INTO planning_campaigns(workspace_id,created_by) VALUES($1,$2)
       RETURNING id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at`,
      [input.workspaceId, input.actorId],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error("CAMPAIGN_INSERT_FAILED");
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      row.id,
    );
    return row;
  }

  async getCampaign(
    workspaceId: string,
    campaignId: string,
  ): Promise<CampaignRow | null> {
    const result = await this.connection.query<CampaignRow>(
      `SELECT c.id,c.workspace_id,c.version,c.state,c.audience_id,c.objective_text,c.objective_version,c.audience_snapshot,
       c.channel,c.format,c.pace,c.spoken_captions,c.current_step,c.review_brief_id,c.archived_at
       FROM planning_campaigns c WHERE c.workspace_id=$1 AND c.id=$2`,
      [workspaceId, campaignId],
    );
    return result.rows[0] ?? null;
  }

  async listCampaigns(
    workspaceId: string,
    cursor: { createdAt: Date; id: string } | null,
    limit = 25,
  ): Promise<CampaignRow[]> {
    const bounded = Math.max(1, Math.min(limit, 100));
    const result = await this.connection.query<CampaignRow>(
      `SELECT id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at,created_at
       FROM planning_campaigns WHERE workspace_id=$1 AND ($2::timestamptz IS NULL OR (created_at,id)<($2,$3::uuid))
       ORDER BY created_at DESC,id DESC LIMIT $4`,
      [workspaceId, cursor?.createdAt ?? null, cursor?.id ?? null, bounded + 1],
    );
    return result.rows;
  }

  async patchCampaign(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    patch: {
      audienceId?: string | null;
      objectiveText?: string | null;
      objectiveVersion?: number | null;
      channel?: CampaignChannel | null;
      format?: CampaignFormat | null;
      pace?: CampaignPace | null;
      spokenCaptions?: boolean | null;
      currentStep?: number;
      angleIds?: string[];
      accountRefs?: Array<{
        kind: "organic" | "paid";
        id: string;
        sourceVersion: string;
      }>;
    };
  }): Promise<CampaignRow> {
    // Caller holds the workspace mutation lock; campaign lock serializes state and joins.
    const locked = await this.connection.query<CampaignRow>(
      `SELECT id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at
       FROM planning_campaigns WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [input.workspaceId, input.campaignId],
    );
    const current = locked.rows[0];
    if (!current)
      throw new PlanningError("NOT_FOUND", "Campaign not found.", 404);
    if (current.state !== "draft")
      throw new PlanningError(
        "INVALID_TRANSITION",
        "Only a draft campaign can be edited.",
        409,
      );
    if (current.version !== input.expectedVersion)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Campaign changed. Reload to keep both edits.",
        409,
      );
    const patch = input.patch;
    if (
      patch.angleIds !== undefined &&
      (patch.angleIds.length > 50 ||
        new Set(patch.angleIds).size !== patch.angleIds.length)
    ) {
      throw new PlanningError(
        "INVALID_INPUT",
        "Select up to 50 unique angles.",
        422,
      );
    }
    const audienceId =
      patch.audienceId === undefined ? current.audience_id : patch.audienceId;
    if (patch.angleIds?.length && !audienceId)
      throw new PlanningError(
        "INVALID_INPUT",
        "Choose an audience before adding angles.",
        422,
      );
    const updated = await this.connection.query<CampaignRow>(
      `UPDATE planning_campaigns SET audience_id=$3,objective_text=$4,objective_version=$5,channel=$6,format=$7,pace=$8,
       spoken_captions=$9,current_step=$10,version=version+1,updated_at=now()
       WHERE workspace_id=$1 AND id=$2 AND version=$11 AND state='draft'
       RETURNING id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at`,
      [
        input.workspaceId,
        input.campaignId,
        audienceId,
        patch.objectiveText === undefined
          ? current.objective_text
          : patch.objectiveText,
        patch.objectiveVersion === undefined
          ? current.objective_version
          : patch.objectiveVersion,
        patch.channel === undefined ? current.channel : patch.channel,
        patch.format === undefined ? current.format : patch.format,
        patch.pace === undefined ? current.pace : patch.pace,
        patch.spokenCaptions === undefined
          ? current.spoken_captions
          : patch.spokenCaptions,
        patch.currentStep ?? current.current_step,
        input.expectedVersion,
      ],
    );
    const result = updated.rows[0];
    if (!result)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Campaign changed. Reload to keep both edits.",
        409,
      );
    if (patch.angleIds !== undefined) {
      // Lock selected angles in stable UUID order before validating or replacing joins.
      const selected = [...patch.angleIds].sort();
      if (selected.length) {
        const angles = await this.connection.query<{
          id: string;
          audience_id: string;
          archived_at: Date | null;
        }>(
          "SELECT id,audience_id,archived_at FROM planning_angles WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE",
          [input.workspaceId, selected],
        );
        if (
          angles.rows.length !== selected.length ||
          angles.rows.some(
            (angle) => angle.archived_at || angle.audience_id !== audienceId,
          )
        ) {
          throw new PlanningError(
            "INVALID_INPUT",
            "Some selected angles are no longer available for this audience.",
            422,
          );
        }
      }
      await this.connection.query(
        "DELETE FROM planning_campaign_angles WHERE workspace_id=$1 AND campaign_id=$2",
        [input.workspaceId, input.campaignId],
      );
      for (const [position, angleId] of selected.entries()) {
        await this.connection.query(
          "INSERT INTO planning_campaign_angles(workspace_id,campaign_id,angle_id,position) VALUES($1,$2,$3,$4)",
          [input.workspaceId, input.campaignId, angleId, position],
        );
      }
    }
    if (patch.accountRefs !== undefined) {
      if (patch.accountRefs.length > 20)
        throw new PlanningError(
          "INVALID_INPUT",
          "Choose up to 20 accounts.",
          422,
        );
      await this.connection.query(
        "DELETE FROM planning_campaign_accounts WHERE workspace_id=$1 AND campaign_id=$2",
        [input.workspaceId, input.campaignId],
      );
      for (const account of patch.accountRefs) {
        await this.connection.query(
          "INSERT INTO planning_campaign_accounts(workspace_id,campaign_id,kind,account_id,source_version) VALUES($1,$2,$3,$4,$5)",
          [
            input.workspaceId,
            input.campaignId,
            account.kind,
            account.id,
            account.sourceVersion,
          ],
        );
      }
    }
    return result;
  }

  async createThread(input: {
    workspaceId: string;
    actorId: string;
    title?: string;
    campaignId?: string | null;
    idempotencyKey: string;
  }): Promise<{
    id: string;
    workspace_id: string;
    title: string;
    version: number;
  }> {
    const operation = "thread.create";
    const digest = hash({
      title: input.title ?? "New chat",
      campaignId: input.campaignId ?? null,
    });
    const claimed = await this.claimIdempotency(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
    );
    if (!claimed) {
      const prior = await this.findIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
      );
      if (prior?.input_hash !== digest)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This create key was already used.",
          409,
        );
      const existing = prior?.result_id
        ? await this.connection.query<{
            id: string;
            workspace_id: string;
            title: string;
            version: number;
          }>(
            "SELECT id,workspace_id,title,version FROM planning_threads WHERE workspace_id=$1 AND id=$2",
            [input.workspaceId, prior.result_id],
          )
        : null;
      if (existing?.rows[0]) return existing.rows[0];
      throw new PlanningError(
        "VERSION_CONFLICT",
        "The earlier create is still being reconciled.",
        409,
      );
    }
    const result = await this.connection.query<{
      id: string;
      workspace_id: string;
      title: string;
      version: number;
    }>(
      "INSERT INTO planning_threads(workspace_id,created_by,title,campaign_id) VALUES($1,$2,$3,$4) RETURNING id,workspace_id,title,version",
      [
        input.workspaceId,
        input.actorId,
        (input.title ?? "New chat").slice(0, 120),
        input.campaignId ?? null,
      ],
    );
    const thread = result.rows[0];
    if (!thread) throw new Error("THREAD_INSERT_FAILED");
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      thread.id,
    );
    return thread;
  }

  async appendMessage(input: {
    workspaceId: string;
    actorId: string;
    threadId: string;
    text: string;
    intent: "general" | "campaign" | "image" | "video" | "script";
    idempotencyKey: string;
  }): Promise<{
    message: Record<string, unknown>;
    request: Record<string, unknown>;
  }> {
    const operation = `thread.${input.threadId}.message.create`;
    const digest = hash({ text: input.text, intent: input.intent });
    const claimed = await this.claimIdempotency(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
    );
    if (!claimed) {
      const prior = await this.findIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
      );
      if (prior?.input_hash !== digest || !prior.result_id)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This send key was already used.",
          409,
        );
      const rows = await this.connection.query<Record<string, unknown>>(
        `SELECT m.id,m.workspace_id,m.thread_id,m.sequence,m.role,m.text,m.intent,m.request_id,m.created_at,r.state,r.error_code
         FROM planning_messages m JOIN planning_requests r ON r.workspace_id=m.workspace_id AND r.id=m.request_id
         WHERE m.workspace_id=$1 AND m.id=$2`,
        [input.workspaceId, prior.result_id],
      );
      if (rows.rows[0]) return { message: rows.rows[0], request: rows.rows[0] };
    }
    const thread = await this.connection.query<{
      id: string;
      next_sequence: string;
    }>(
      "SELECT id,next_sequence FROM planning_threads WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
      [input.workspaceId, input.threadId],
    );
    const current = thread.rows[0];
    if (!current) throw new PlanningError("NOT_FOUND", "Chat not found.", 404);
    const sequence = Number(current.next_sequence);
    const request = await this.connection.query<{ id: string; state: string }>(
      `INSERT INTO planning_requests(workspace_id,created_by,actor_id,kind,thread_id,state,input,input_hash)
       VALUES($1,$2,$2,'chat',$3,$4,$5::jsonb,$6) RETURNING id,state`,
      [
        input.workspaceId,
        input.actorId,
        input.threadId,
        ["image", "video", "script"].includes(input.intent)
          ? "unavailable"
          : "pending",
        JSON.stringify({ intent: input.intent }),
        digest,
      ],
    );
    const requestRow = request.rows[0];
    if (!requestRow) throw new Error("REQUEST_INSERT_FAILED");
    const message = await this.connection.query<Record<string, unknown>>(
      `INSERT INTO planning_messages(workspace_id,thread_id,sequence,role,text,intent,request_id,created_by)
       VALUES($1,$2,$3,'user',$4,$5,$6,$7) RETURNING id,workspace_id,thread_id,sequence,role,text,intent,request_id,created_at`,
      [
        input.workspaceId,
        input.threadId,
        sequence,
        input.text,
        input.intent,
        requestRow.id,
        input.actorId,
      ],
    );
    const messageRow = message.rows[0];
    if (!messageRow) throw new Error("MESSAGE_INSERT_FAILED");
    await this.connection.query(
      "UPDATE planning_threads SET next_sequence=next_sequence+1,version=version+1,updated_at=now() WHERE workspace_id=$1 AND id=$2",
      [input.workspaceId, input.threadId],
    );
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      String(messageRow.id),
    );
    return { message: messageRow, request: requestRow };
  }

  async renameThread(input: {
    workspaceId: string;
    threadId: string;
    expectedVersion: number;
    title: string;
  }): Promise<void> {
    const result = await this.connection.query<{ id: string }>(
      "UPDATE planning_threads SET title=$4,version=version+1,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND version=$3 RETURNING id",
      [
        input.workspaceId,
        input.threadId,
        input.expectedVersion,
        input.title.trim().slice(0, 120),
      ],
    );
    if (!result.rows[0])
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Chat changed. Reload before renaming.",
        409,
      );
  }

  private async findIdempotency(
    workspaceId: string,
    actorId: string,
    operation: string,
    key: string,
  ): Promise<{ input_hash: string; result_id: string | null } | null> {
    const result = await this.connection.query<{
      input_hash: string;
      result_id: string | null;
    }>(
      "SELECT input_hash,result->>'id' AS result_id FROM planning_idempotency WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4 AND expires_at>now()",
      [workspaceId, actorId, operation, key],
    );
    return result.rows[0] ?? null;
  }

  private async claimIdempotency(
    workspaceId: string,
    actorId: string,
    operation: string,
    key: string,
    inputHash: string,
  ): Promise<boolean> {
    const result = await this.connection.query<{ id: string }>(
      `INSERT INTO planning_idempotency(workspace_id,actor_id,operation,key,input_hash,expires_at)
       VALUES($1,$2,$3,$4,$5,now()+interval '24 hours') ON CONFLICT(workspace_id,actor_id,operation,key) DO NOTHING RETURNING id`,
      [workspaceId, actorId, operation, key, inputHash],
    );
    return Boolean(result.rows[0]);
  }

  private async setIdempotencyResult(
    workspaceId: string,
    actorId: string,
    operation: string,
    key: string,
    inputHash: string,
    resultId: string,
  ): Promise<void> {
    await this.connection.query(
      "UPDATE planning_idempotency SET result=jsonb_build_object('id',$6) WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4 AND input_hash=$5",
      [workspaceId, actorId, operation, key, inputHash, resultId],
    );
  }

  private async replayObjective(
    workspaceId: string,
    actorId: string,
    operation: string,
    key: string,
    inputHash: string,
  ): Promise<ObjectiveRow> {
    const prior = await this.findIdempotency(
      workspaceId,
      actorId,
      operation,
      key,
    );
    if (prior?.input_hash !== inputHash)
      throw new PlanningError(
        "IDEMPOTENCY_CONFLICT",
        "This save key was already used for different content.",
        409,
      );
    const row = await this.getObjective(workspaceId);
    if (row) return row;
    throw new PlanningError(
      "VERSION_CONFLICT",
      "The earlier save is still being reconciled.",
      409,
    );
  }
}
