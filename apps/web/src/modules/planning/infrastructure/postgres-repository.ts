import "server-only";
import { createHash } from "node:crypto";
import type { BrandConsumerSnapshotV2 } from "@/modules/brand/domain/consumer-snapshot";
import type { CurrentBrandKitReference } from "../application/brand-snapshot";
import {
  canonicalJson,
  normalizedText,
  PlanningError,
} from "../domain/contracts";
import type {
  BriefSnapshot,
  CampaignChannel,
  CampaignDraft,
  CampaignFormat,
  CampaignPace,
} from "../domain/model";
import type {
  PlanningCampaignAuditRecorder,
  PlanningCampaignCapacityCommand,
} from "./audit-actions";
import type { MessageReference } from "./message-media";
import { requestHasMedia } from "./message-media-sql";
import type { PilotRelayAdmission } from "./pilot-relay-admission";

/** Thin adapter target for the shared Identity AppTx. The caller owns BEGIN/COMMIT. */
export interface PlanningSqlConnection {
  /** Present only for connections composed directly from Identity's AppTx. */
  appTx?: import("@/lib/db").AppTx;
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
export type AngleRow = {
  id: string;
  workspace_id: string;
  audience_id: string;
  version: number;
  name: string;
  description: string;
  normalized_name: string;
  provenance: "manual" | "provider";
  request_id: string | null;
  archived_at: Date | null;
  created_at: string;
  updated_at: Date;
};
type CampaignAccountRef = {
  kind: "organic" | "paid";
  id: string;
  sourceVersion: string;
};

function hash(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function isActiveAngleNameConflict(error: unknown): boolean {
  const seen = new Set<object>();
  let candidate = error;
  while (candidate && typeof candidate === "object" && !seen.has(candidate)) {
    seen.add(candidate);
    const databaseError = candidate as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (
      databaseError.code === "23505" &&
      databaseError.constraint === "planning_angles_active_name_unique"
    )
      return true;
    candidate = databaseError.cause;
  }
  return false;
}

export type ReviewQueueView = "default" | "calendar";
export type ReviewQueueKey = Readonly<{
  createdAt: string;
  updatedAt: string;
  id: string;
}>;

export class PlanningPostgresRepository {
  constructor(
    private readonly connection: PlanningSqlConnection,
    private readonly recordCampaignAudit?: PlanningCampaignAuditRecorder,
  ) {}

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
      row,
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
      if (prior?.result) return prior.result as CampaignRow;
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
    await this.recordCampaignAudit?.("created", row.id, {
      source: "http",
      key: input.idempotencyKey,
      digest,
    });
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      row,
    );
    return row;
  }

  async createRecommendationDraft(input: {
    workspaceId: string;
    actorId: string;
    objectiveText: string | null;
    objectiveVersion: number | null;
    audienceId: string | null;
    audienceSnapshot: { label: string; version: number } | null;
    angleIds: string[];
    capacityCommand: PlanningCampaignCapacityCommand;
  }): Promise<{ id: string }> {
    const inserted = await this.connection.query<{ id: string }>(
      `INSERT INTO planning_campaigns
         (workspace_id,created_by,objective_text,objective_version,audience_id,audience_snapshot,current_step)
       VALUES($1,$2,$3,$4,$5,$6::text::jsonb,1) RETURNING id`,
      [
        input.workspaceId,
        input.actorId,
        input.objectiveText,
        input.objectiveVersion,
        input.audienceId,
        JSON.stringify(input.audienceSnapshot),
      ],
    );
    const id = inserted.rows[0]?.id;
    if (!id) throw new Error("RECOMMENDATION_CAMPAIGN_INSERT_FAILED");
    for (const [position, angleId] of input.angleIds.entries()) {
      await this.connection.query(
        `INSERT INTO planning_campaign_angles(workspace_id,campaign_id,angle_id,position)
         VALUES($1,$2,$3,$4)`,
        [input.workspaceId, id, angleId, position],
      );
    }
    await this.recordCampaignAudit?.("created", id, input.capacityCommand);
    return { id };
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

  async listAngles(
    workspaceId: string,
    audienceId: string,
    cursor: { createdAt: string; id: string } | null,
    limit = 25,
  ): Promise<AngleRow[]> {
    const bounded = Math.max(1, Math.min(limit, 100));
    const result = await this.connection.query<AngleRow>(
      `SELECT id,workspace_id,audience_id,version,name,description,normalized_name,provenance,request_id,archived_at,created_at::text AS created_at,updated_at
       FROM planning_angles
       WHERE workspace_id=$1 AND audience_id=$2 AND archived_at IS NULL
         AND ($3::timestamptz IS NULL OR (created_at,id)<($3,$4::uuid))
       ORDER BY planning_angles.created_at DESC,planning_angles.id DESC LIMIT $5`,
      [
        workspaceId,
        audienceId,
        cursor?.createdAt ?? null,
        cursor?.id ?? null,
        bounded + 1,
      ],
    );
    return result.rows;
  }

  async insertManualAngle(input: {
    workspaceId: string;
    actorId: string;
    audienceId: string;
    name: string;
    normalizedName: string;
    description: string;
  }): Promise<{ angle: AngleRow | null; existingAngleId?: string }> {
    const inserted = await this.connection.query<AngleRow>(
      `INSERT INTO planning_angles(workspace_id,created_by,audience_id,name,normalized_name,description,provenance,request_id)
       VALUES($1,$2,$3,$4,$5,$6,'manual',NULL)
       ON CONFLICT (workspace_id,audience_id,normalized_name) WHERE archived_at IS NULL
       DO NOTHING
       RETURNING id,workspace_id,audience_id,version,name,description,normalized_name,provenance,request_id,archived_at,created_at::text AS created_at,updated_at`,
      [
        input.workspaceId,
        input.actorId,
        input.audienceId,
        input.name,
        input.normalizedName,
        input.description,
      ],
    );
    const angle = inserted.rows[0];
    if (angle) return { angle };
    const existing = await this.connection.query<{ id: string }>(
      `SELECT id FROM planning_angles
       WHERE workspace_id=$1 AND audience_id=$2 AND normalized_name=$3
         AND archived_at IS NULL
       LIMIT 1`,
      [input.workspaceId, input.audienceId, input.normalizedName],
    );
    return { angle: null, existingAngleId: existing.rows[0]?.id };
  }

  async getAngleLifecycleTarget(
    workspaceId: string,
    angleId: string,
  ): Promise<AngleRow | null> {
    const result = await this.connection.query<AngleRow>(
      `SELECT id,workspace_id,audience_id,version,name,description,normalized_name,provenance,request_id,archived_at,created_at::text AS created_at,updated_at
       FROM planning_angles WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, angleId],
    );
    return result.rows[0] ?? null;
  }

  async updateAngleLifecycle(input: {
    workspaceId: string;
    angleId: string;
    audienceId: string;
    expectedVersion: number;
    name?: string;
    description?: string;
  }): Promise<
    | { kind: "updated"; angle: AngleRow }
    | {
        kind: "missing" | "audience_changed" | "archived" | "version_conflict";
      }
    | { kind: "duplicate_name"; existingAngleId?: string }
  > {
    const current = await this.lockAngleLifecycleTarget(input);
    const state = this.validateAngleLifecycleTarget(current, input);
    if (state) return { kind: state };

    const name = input.name;
    const normalizedName =
      name === undefined ? undefined : normalizedText(name);
    const values: unknown[] = [input.workspaceId, input.angleId];
    const assignments: string[] = [];
    if (name !== undefined) {
      values.push(name, normalizedName);
      assignments.push(
        `name=$${values.length - 1}`,
        `normalized_name=$${values.length}`,
      );
    }
    if (input.description !== undefined) {
      values.push(input.description);
      assignments.push(`description=$${values.length}`);
    }
    values.push(input.expectedVersion, input.audienceId);
    assignments.push("version=version+1", "updated_at=now()");
    const versionParameter = values.length - 1;
    const audienceParameter = values.length;
    const statement = `UPDATE planning_angles SET ${assignments.join(",")}
       WHERE workspace_id=$1 AND id=$2 AND audience_id=$${audienceParameter}
         AND version=$${versionParameter} AND archived_at IS NULL
       RETURNING id,workspace_id,audience_id,version,name,description,normalized_name,provenance,request_id,archived_at,created_at::text AS created_at,updated_at`;

    await this.connection.query("SAVEPOINT planning_angle_update");
    try {
      const updated = await this.connection.query<AngleRow>(statement, values);
      await this.connection.query("RELEASE SAVEPOINT planning_angle_update");
      if (updated.rows[0]) return { kind: "updated", angle: updated.rows[0] };
      return { kind: "version_conflict" };
    } catch (error) {
      if (!isActiveAngleNameConflict(error)) throw error;
      await this.connection.query(
        "ROLLBACK TO SAVEPOINT planning_angle_update",
      );
      await this.connection.query("RELEASE SAVEPOINT planning_angle_update");
      if (normalizedName === undefined)
        throw new Error("UNEXPECTED_PLANNING_ANGLE_NAME_CONFLICT");
      const existing = await this.connection.query<{ id: string }>(
        `SELECT id FROM planning_angles
         WHERE workspace_id=$1 AND audience_id=$2 AND normalized_name=$3
           AND archived_at IS NULL AND id<>$4 LIMIT 1`,
        [input.workspaceId, input.audienceId, normalizedName, input.angleId],
      );
      return { kind: "duplicate_name", existingAngleId: existing.rows[0]?.id };
    }
  }

  async archiveAngleLifecycle(input: {
    workspaceId: string;
    angleId: string;
    audienceId: string;
    expectedVersion: number;
  }): Promise<
    | { kind: "archived"; angle: AngleRow }
    | {
        kind:
          | "missing"
          | "audience_changed"
          | "already_archived"
          | "version_conflict";
      }
  > {
    const current = await this.lockAngleLifecycleTarget(input);
    const state = this.validateAngleLifecycleTarget(current, input);
    if (state)
      return { kind: state === "archived" ? "already_archived" : state };
    const result = await this.connection.query<AngleRow>(
      `UPDATE planning_angles SET archived_at=now(),version=version+1,updated_at=now()
       WHERE workspace_id=$1 AND id=$2 AND audience_id=$3 AND version=$4
         AND archived_at IS NULL
       RETURNING id,workspace_id,audience_id,version,name,description,normalized_name,provenance,request_id,archived_at,created_at::text AS created_at,updated_at`,
      [
        input.workspaceId,
        input.angleId,
        input.audienceId,
        input.expectedVersion,
      ],
    );
    return result.rows[0]
      ? { kind: "archived", angle: result.rows[0] }
      : { kind: "version_conflict" };
  }

  private async lockAngleLifecycleTarget(input: {
    workspaceId: string;
    angleId: string;
  }): Promise<AngleRow | null> {
    const result = await this.connection.query<AngleRow>(
      `SELECT id,workspace_id,audience_id,version,name,description,normalized_name,provenance,request_id,archived_at,created_at::text AS created_at,updated_at
       FROM planning_angles WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [input.workspaceId, input.angleId],
    );
    return result.rows[0] ?? null;
  }

  private validateAngleLifecycleTarget(
    current: AngleRow | null,
    input: { audienceId: string; expectedVersion: number },
  ): "missing" | "audience_changed" | "archived" | "version_conflict" | null {
    if (!current) return "missing";
    if (current.audience_id !== input.audienceId) return "audience_changed";
    if (current.version !== input.expectedVersion) return "version_conflict";
    if (current.archived_at) return "archived";
    return null;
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

  async getBrief(
    workspaceId: string,
    briefId: string,
  ): Promise<Record<string, unknown> | null> {
    const result = await this.connection.query<{
      id: string;
      campaign_id: string;
      revision: number;
      source_campaign_version: number;
      schema_version: number;
      snapshot: BriefSnapshot;
      brand_snapshot: BrandConsumerSnapshotV2 | null;
      brand_snapshot_hash: string | null;
      brand_knowledge_revision: number | null;
      created_at: Date;
    }>(
      `SELECT id,campaign_id,revision,source_campaign_version,schema_version,snapshot,brand_snapshot,brand_snapshot_hash,brand_knowledge_revision,created_at
         FROM planning_briefs WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, briefId],
    );
    const brief = result.rows[0];
    return brief
      ? {
          id: brief.id,
          campaignId: brief.campaign_id,
          revision: brief.revision,
          sourceCampaignVersion: brief.source_campaign_version,
          schemaVersion: brief.schema_version,
          snapshot: brief.snapshot,
          brandSnapshot: brief.brand_snapshot,
          brandSnapshotHash: brief.brand_snapshot_hash,
          brandKnowledgeRevision: brief.brand_knowledge_revision,
          createdAt: brief.created_at,
        }
      : null;
  }

  async getCampaignBrief(
    workspaceId: string,
    campaignId: string,
  ): Promise<Record<string, unknown> | null> {
    const campaign = await this.getCampaign(workspaceId, campaignId);
    if (!campaign?.review_brief_id) return null;
    return this.getBrief(workspaceId, campaign.review_brief_id);
  }

  async listReviewQueue(
    workspaceId: string,
    limit = 25,
  ): Promise<Array<Record<string, unknown>>> {
    return (await this.listReviewQueuePage(workspaceId, "default", limit, null))
      .items;
  }

  async listReviewQueuePage(
    workspaceId: string,
    view: ReviewQueueView,
    limit: number,
    cursor: ReviewQueueKey | null,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    nextKey: ReviewQueueKey | null;
  }> {
    const bounded = Math.max(1, Math.min(limit, 100));
    const calendar = view === "calendar";
    const predicate = !cursor
      ? ""
      : calendar
        ? "AND (b.created_at,b.id) < ($3::timestamptz,$4::uuid)"
        : "AND (c.updated_at,b.created_at,b.id) < ($3::timestamptz,$4::timestamptz,$5::uuid)";
    const parameters = [
      workspaceId,
      bounded + 1,
      ...(cursor
        ? calendar
          ? [cursor.createdAt, cursor.id]
          : [cursor.updatedAt, cursor.createdAt, cursor.id]
        : []),
    ];
    const result = await this.connection.query<{
      id: string;
      campaign_id: string;
      revision: number;
      source_campaign_version: number;
      schema_version: number;
      snapshot: BriefSnapshot;
      brand_snapshot: BrandConsumerSnapshotV2 | null;
      brand_snapshot_hash: string | null;
      brand_knowledge_revision: number | null;
      created_at: Date;
      queue_created_at: string;
      queue_updated_at: string;
    }>(
      `SELECT b.id,b.campaign_id,b.revision,b.source_campaign_version,b.schema_version,b.snapshot,b.brand_snapshot,b.brand_snapshot_hash,b.brand_knowledge_revision,b.created_at,
              b.created_at::text AS queue_created_at,c.updated_at::text AS queue_updated_at
         FROM planning_briefs b JOIN planning_campaigns c
           ON c.workspace_id=b.workspace_id AND c.id=b.campaign_id
         WHERE b.workspace_id=$1 AND c.state='review' AND c.review_brief_id=b.id AND c.archived_at IS NULL
         ${predicate}
         ORDER BY ${calendar ? "b.created_at DESC,b.id DESC" : "c.updated_at DESC,b.created_at DESC,b.id DESC"} LIMIT $2`,
      parameters,
    );
    const page = result.rows.slice(0, bounded);
    const last = page.at(-1);
    return {
      items: page.map((brief) =>
        calendar
          ? {
              id: brief.id,
              campaignId: brief.campaign_id,
              revision: brief.revision,
              title:
                typeof brief.snapshot.objective?.text === "string"
                  ? brief.snapshot.objective.text
                  : "Untitled campaign",
            }
          : {
              id: brief.id,
              campaignId: brief.campaign_id,
              revision: brief.revision,
              sourceCampaignVersion: brief.source_campaign_version,
              schemaVersion: brief.schema_version,
              snapshot: brief.snapshot,
              brandSnapshot: brief.brand_snapshot,
              brandSnapshotHash: brief.brand_snapshot_hash,
              brandKnowledgeRevision: brief.brand_knowledge_revision,
              createdAt: brief.created_at,
            },
      ),
      nextKey:
        result.rows.length > bounded && last
          ? {
              id: last.id,
              createdAt: last.queue_created_at,
              updatedAt: last.queue_updated_at,
            }
          : null,
    };
  }

  async getCampaignDetails(
    workspaceId: string,
    campaignId: string,
  ): Promise<Record<string, unknown> | null> {
    const campaign = await this.getCampaign(workspaceId, campaignId);
    if (!campaign) return null;
    const [angles, accounts] = await Promise.all([
      this.connection.query<{ id: string }>(
        "SELECT angle_id AS id FROM planning_campaign_angles WHERE workspace_id=$1 AND campaign_id=$2 ORDER BY position",
        [workspaceId, campaignId],
      ),
      this.connection.query<{
        kind: "organic" | "paid";
        id: string;
        source_version: string;
      }>(
        "SELECT kind,account_id AS id,source_version FROM planning_campaign_accounts WHERE workspace_id=$1 AND campaign_id=$2 ORDER BY kind,account_id",
        [workspaceId, campaignId],
      ),
    ]);
    return {
      id: campaign.id,
      version: campaign.version,
      state: campaign.state,
      audienceId: campaign.audience_id,
      objectiveText: campaign.objective_text,
      objectiveVersion: campaign.objective_version,
      audienceSnapshot: campaign.audience_snapshot,
      channel: campaign.channel,
      format: campaign.format,
      pace: campaign.pace,
      spokenCaptions: campaign.spoken_captions,
      currentStep: campaign.current_step,
      reviewBriefId: campaign.review_brief_id,
      angleIds: angles.rows.map((item) => item.id),
      accountRefs: accounts.rows.map((row) => ({
        kind: row.kind,
        id: row.id,
        sourceVersion: row.source_version,
      })),
    };
  }

  async patchCampaign(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    idempotencyKey: string;
    expectedVersion: number;
    requestDigest?: unknown;
    resolveAudience?: (audienceId: string) => Promise<{
      id: string;
      name: string;
      version: number;
    }>;
    resolveObjectiveVersion?: () => Promise<number | null>;
    resolveOrganicAccounts?: (
      references: CampaignAccountRef[],
    ) => Promise<void>;
    onApplied?: (result: CampaignRow) => Promise<void>;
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
      accountRefs?: CampaignAccountRef[];
    };
  }): Promise<CampaignRow> {
    const operation = `campaign.${input.campaignId}.patch`;
    const canonicalAccountRefs = input.patch.accountRefs?.map((reference) => ({
      ...reference,
      id: reference.id.toLowerCase(),
    }));
    if (canonicalAccountRefs?.length) {
      if (canonicalAccountRefs.some((reference) => reference.kind === "paid"))
        throw new PlanningError(
          "DEPENDENCY_UNAVAILABLE",
          "Paid account bindings are not available through Planning.",
          503,
        );
      const keys = canonicalAccountRefs.map(
        (reference) => `${reference.kind}:${reference.id}`,
      );
      if (new Set(keys).size !== keys.length)
        throw new PlanningError(
          "INVALID_INPUT",
          "accountRefs must not contain duplicate accounts.",
          422,
          { accountRefs: ["Remove duplicate account references."] },
        );
    }
    const patch = canonicalAccountRefs?.length
      ? { ...input.patch, accountRefs: canonicalAccountRefs }
      : input.patch;
    const digest =
      input.requestDigest === undefined
        ? hash({
            expectedVersion: input.expectedVersion,
            patch,
          })
        : createHash("sha256")
            .update(canonicalJson(input.requestDigest))
            .digest("hex");
    if (
      !(await this.claimIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ))
    ) {
      const prior = await this.findIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
      );
      if (prior?.input_hash !== digest)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This campaign save key was already used for different values.",
          409,
        );
      if (prior?.result) return prior.result as CampaignRow;
      throw new PlanningError(
        "VERSION_CONFLICT",
        "The earlier campaign save is still being reconciled.",
        409,
      );
    }
    const requestedAudienceId =
      input.patch.audienceId === undefined || input.patch.audienceId === null
        ? input.patch.audienceId
        : input.patch.audienceId.toLowerCase();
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
    const audienceId =
      requestedAudienceId === undefined
        ? current.audience_id
        : requestedAudienceId;
    let resolvedAudience: { id: string; name: string; version: number } | null =
      null;
    if (audienceId !== null) {
      if (!input.resolveAudience)
        throw new PlanningError(
          "DEPENDENCY_UNAVAILABLE",
          "Audience validation is unavailable. The draft was not changed.",
          503,
        );
      resolvedAudience = await input.resolveAudience(audienceId);
      if (resolvedAudience.id.toLowerCase() !== audienceId)
        throw new PlanningError("NOT_FOUND", "Audience not found.", 404);
    }
    if (
      patch.angleIds !== undefined &&
      (patch.angleIds.length > 50 ||
        new Set(patch.angleIds.map((id) => id.toLowerCase())).size !==
          patch.angleIds.length)
    ) {
      throw new PlanningError(
        "INVALID_INPUT",
        "Select up to 50 unique angles.",
        422,
      );
    }
    const audienceChanged = audienceId !== current.audience_id;
    if (patch.angleIds?.length && !audienceId)
      throw new PlanningError(
        "INVALID_INPUT",
        "Choose an audience before adding angles.",
        422,
      );
    if (audienceChanged) {
      if (patch.angleIds?.length)
        throw new PlanningError(
          "INVALID_INPUT",
          "Choose an audience before selecting its angles.",
          422,
        );
      if (patch.currentStep !== undefined && patch.currentStep > 1)
        throw new PlanningError(
          "INVALID_INPUT",
          "Changing the audience resets the campaign to step 1.",
          422,
        );
    }

    const requestedAngleIds = patch.angleIds?.map((id) => id.toLowerCase());
    const retainedAngleRows =
      requestedAngleIds === undefined && !audienceChanged
        ? await this.connection.query<{ angle_id: string }>(
            "SELECT angle_id FROM planning_campaign_angles WHERE workspace_id=$1 AND campaign_id=$2 ORDER BY position",
            [input.workspaceId, input.campaignId],
          )
        : null;
    const selectedInRequest = audienceChanged
      ? []
      : (requestedAngleIds ??
        retainedAngleRows?.rows.map((row) => row.angle_id) ??
        []);
    const sortedSelectedIds = [...selectedInRequest].sort();
    let selectedAngles: Array<{
      id: string;
      audience_id: string;
      normalized_name: string;
      description: string;
      archived_at: Date | null;
    }> = [];
    if (sortedSelectedIds.length) {
      const selectedResult = await this.connection.query<{
        id: string;
        audience_id: string;
        normalized_name: string;
        description: string;
        archived_at: Date | null;
      }>(
        "SELECT id,audience_id,normalized_name,description,archived_at FROM planning_angles WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE",
        [input.workspaceId, sortedSelectedIds],
      );
      selectedAngles = selectedResult.rows;
      if (
        selectedAngles.length !== sortedSelectedIds.length ||
        selectedAngles.some(
          (angle) => angle.archived_at || angle.audience_id !== audienceId,
        )
      )
        throw new PlanningError(
          "INVALID_INPUT",
          "Some selected angles are no longer available for this audience.",
          422,
        );
      if (
        new Set(selectedAngles.map((angle) => angle.normalized_name)).size !==
        selectedAngles.length
      )
        throw new PlanningError(
          "INVALID_INPUT",
          "Select angles with distinct names.",
          422,
        );
    }
    if (patch.accountRefs?.length) {
      const storedResult = await this.connection.query<{
        kind: "organic" | "paid";
        id: string;
        source_version: string;
      }>(
        "SELECT kind,account_id AS id,source_version FROM planning_campaign_accounts WHERE workspace_id=$1 AND campaign_id=$2 ORDER BY kind,account_id",
        [input.workspaceId, input.campaignId],
      );
      const referenceKey = (reference: CampaignAccountRef) =>
        `${reference.kind}:${reference.id.toLowerCase()}:${reference.sourceVersion}`;
      const requestedKeys = patch.accountRefs.map(referenceKey).sort();
      const storedKeys = storedResult.rows
        .map((reference) =>
          referenceKey({
            kind: reference.kind,
            id: reference.id,
            sourceVersion: reference.source_version,
          }),
        )
        .sort();
      const retainedExactSet =
        requestedKeys.length === storedKeys.length &&
        requestedKeys.every((key, index) => key === storedKeys[index]);
      if (!retainedExactSet) {
        if (!input.resolveOrganicAccounts)
          throw new PlanningError(
            "DEPENDENCY_UNAVAILABLE",
            "Publishing account verification is not available. The draft was not changed.",
            503,
          );
        await input.resolveOrganicAccounts(patch.accountRefs);
      }
    }
    const targetStep = audienceChanged
      ? 1
      : (patch.currentStep ?? current.current_step);
    if (
      targetStep >= 2 &&
      (selectedInRequest.length < 5 ||
        selectedAngles.some((angle) => !angle.description.trim()))
    )
      throw new PlanningError(
        "INVALID_INPUT",
        "Choose at least five active angles with descriptions before continuing.",
        422,
      );

    const objectiveVersion =
      patch.objectiveText !== undefined && input.resolveObjectiveVersion
        ? await input.resolveObjectiveVersion()
        : patch.objectiveVersion === undefined
          ? current.objective_version
          : patch.objectiveVersion;
    const audienceSnapshot = audienceChanged
      ? resolvedAudience
        ? { label: resolvedAudience.name, version: resolvedAudience.version }
        : null
      : current.audience_snapshot;
    const updated = await this.connection.query<CampaignRow>(
      `UPDATE planning_campaigns SET audience_id=$3,audience_snapshot=$4::text::jsonb,objective_text=$5,objective_version=$6,channel=$7,format=$8,pace=$9,
       spoken_captions=$10,current_step=$11,version=version+1,updated_at=now()
       WHERE workspace_id=$1 AND id=$2 AND version=$12 AND state='draft'
       RETURNING id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at`,
      [
        input.workspaceId,
        input.campaignId,
        audienceId,
        JSON.stringify(audienceSnapshot),
        patch.objectiveText === undefined
          ? current.objective_text
          : patch.objectiveText,
        objectiveVersion,
        patch.channel === undefined ? current.channel : patch.channel,
        patch.format === undefined ? current.format : patch.format,
        patch.pace === undefined ? current.pace : patch.pace,
        patch.spokenCaptions === undefined
          ? current.spoken_captions
          : patch.spokenCaptions,
        targetStep,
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
    if (audienceChanged) {
      // The caller holds Identity then Intelligence before entering this mutation.
      // Returning to the old audience cannot revive the previously selected use.
      await this.connection.query(
        `UPDATE planning_campaign_research_uses AS u SET state='stale',
         invalidated_generation=GREATEST(u.source_generation,COALESCE(u.invalidated_generation,0),s.generation)
         FROM intelligence_workspace_state s
         WHERE u.workspace_id=$1 AND u.campaign_id=$2 AND u.is_current AND u.state='current'
           AND s.workspace_id=u.workspace_id`,
        [input.workspaceId, input.campaignId],
      );
    }
    if (patch.angleIds !== undefined || audienceChanged) {
      const selected = audienceChanged ? [] : (requestedAngleIds ?? []);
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
    await input.onApplied?.(result);
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      result,
    );
    return result;
  }

  async transitionCampaign(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    idempotencyKey: string;
    action: "revise" | "archive";
  }): Promise<CampaignRow> {
    const operation = `campaign.${input.campaignId}.${input.action}`;
    const digest = hash({
      action: input.action,
      expectedVersion: input.expectedVersion,
    });
    if (
      !(await this.claimIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ))
    ) {
      const prior = await this.findIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
      );
      if (prior?.input_hash !== digest)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This transition key was already used for different values.",
          409,
        );
      if (prior?.result) return prior.result as CampaignRow;
      throw new PlanningError(
        "VERSION_CONFLICT",
        "The earlier campaign transition is still being reconciled.",
        409,
      );
    }
    const locked = await this.connection.query<CampaignRow>(
      `SELECT id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at
       FROM planning_campaigns WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [input.workspaceId, input.campaignId],
    );
    const campaign = locked.rows[0];
    if (!campaign)
      throw new PlanningError("NOT_FOUND", "Campaign not found.", 404);
    if (campaign.version !== input.expectedVersion)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Campaign changed. Reload before continuing.",
        409,
      );
    if (input.action === "archive") {
      if (campaign.state === "archived")
        throw new PlanningError(
          "INVALID_TRANSITION",
          "Campaign is already archived.",
          409,
        );
      if (campaign.review_brief_id)
        await this.connection.query(
          "INSERT INTO planning_brief_events(workspace_id,brief_id,kind,actor_id,campaign_version) VALUES($1,$2,'archived',$3,$4)",
          [
            input.workspaceId,
            campaign.review_brief_id,
            input.actorId,
            input.expectedVersion + 1,
          ],
        );
      const archived = await this.connection.query<CampaignRow>(
        `UPDATE planning_campaigns SET state='archived',archived_at=now(),version=version+1,updated_at=now()
         WHERE workspace_id=$1 AND id=$2 AND version=$3 RETURNING id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at`,
        [input.workspaceId, input.campaignId, input.expectedVersion],
      );
      const result = archived.rows[0];
      if (!result)
        throw new PlanningError(
          "VERSION_CONFLICT",
          "Campaign changed. Reload before continuing.",
          409,
        );
      await this.recordCampaignAudit?.("archived", result.id, {
        source: "http",
        key: input.idempotencyKey,
        digest,
      });
      await this.setIdempotencyResult(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
        result,
      );
      return result;
    }
    if (campaign.state !== "review" && campaign.state !== "approved")
      throw new PlanningError(
        "INVALID_TRANSITION",
        "Only reviewed or approved campaigns can be revised.",
        409,
      );
    if (!campaign.review_brief_id)
      throw new PlanningError(
        "INVALID_TRANSITION",
        "Campaign has no current brief to revise.",
        409,
      );
    const briefResult = await this.connection.query<{
      snapshot: BriefSnapshot;
    }>(
      "SELECT snapshot FROM planning_briefs WHERE workspace_id=$1 AND id=$2 FOR SHARE",
      [input.workspaceId, campaign.review_brief_id],
    );
    const brief = briefResult.rows[0]?.snapshot;
    if (!brief)
      throw new PlanningError(
        "DEPENDENCY_UNAVAILABLE",
        "The saved brief snapshot is unavailable.",
        503,
      );
    await this.connection.query(
      "INSERT INTO planning_brief_events(workspace_id,brief_id,kind,actor_id,campaign_version) VALUES($1,$2,'superseded',$3,$4)",
      [
        input.workspaceId,
        campaign.review_brief_id,
        input.actorId,
        input.expectedVersion + 1,
      ],
    );
    await this.connection.query(
      "DELETE FROM planning_campaign_angles WHERE workspace_id=$1 AND campaign_id=$2",
      [input.workspaceId, input.campaignId],
    );
    for (const [position, angle] of brief.angles.entries()) {
      await this.connection.query(
        "INSERT INTO planning_campaign_angles(workspace_id,campaign_id,angle_id,position) VALUES($1,$2,$3,$4)",
        [input.workspaceId, input.campaignId, angle.id, position],
      );
    }
    await this.connection.query(
      "DELETE FROM planning_campaign_accounts WHERE workspace_id=$1 AND campaign_id=$2",
      [input.workspaceId, input.campaignId],
    );
    for (const account of brief.accounts) {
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
    const revised = await this.connection.query<CampaignRow>(
      `UPDATE planning_campaigns SET state='draft',review_brief_id=NULL,audience_id=$4,objective_text=$5,objective_version=$6,channel=$7,format=$8,pace=$9,spoken_captions=$10,version=version+1,updated_at=now()
       WHERE workspace_id=$1 AND id=$2 AND version=$3 RETURNING id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at`,
      [
        input.workspaceId,
        input.campaignId,
        input.expectedVersion,
        brief.audience.id,
        brief.objective.text,
        brief.objective.version,
        brief.channel,
        brief.format,
        brief.pace,
        brief.spokenCaptions,
      ],
    );
    const result = revised.rows[0];
    if (!result)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Campaign changed. Reload before continuing.",
        409,
      );
    await this.recordCampaignAudit?.("revised", result.id);
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      result,
    );
    return result;
  }

  async submitCampaignReview(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    idempotencyKey: string;
    snapshot: BriefSnapshot;
    brandSnapshot: BrandConsumerSnapshotV2;
    brandReference: CurrentBrandKitReference;
  }): Promise<{ campaign: CampaignRow; briefId: string }> {
    const operation = `campaign.${input.campaignId}.review`;
    const digest = hash({
      expectedVersion: input.expectedVersion,
      brandReference: input.brandReference,
    });
    if (
      !(await this.claimIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ))
    ) {
      const prior = await this.findIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
      );
      if (prior?.input_hash !== digest)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This review key was already used for different content.",
          409,
        );
      if (prior?.result)
        return prior.result as { campaign: CampaignRow; briefId: string };
      throw new PlanningError(
        "VERSION_CONFLICT",
        "The earlier review is still being reconciled.",
        409,
      );
    }
    const locked = await this.connection.query<CampaignRow>(
      `SELECT id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at
         FROM planning_campaigns WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [input.workspaceId, input.campaignId],
    );
    const campaign = locked.rows[0];
    if (!campaign)
      throw new PlanningError("NOT_FOUND", "Campaign not found.", 404);
    if (campaign.version !== input.expectedVersion)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Campaign changed. Reload before continuing.",
        409,
      );
    if (campaign.state !== "draft")
      throw new PlanningError(
        "INVALID_TRANSITION",
        "Only a draft campaign can be submitted for review.",
        409,
      );
    const snapshot = input.snapshot;
    if (
      snapshot.schemaVersion !== 1 ||
      !campaign.audience_id ||
      snapshot.audience.id !== campaign.audience_id ||
      snapshot.objective.text !== campaign.objective_text ||
      snapshot.objective.version !== campaign.objective_version ||
      snapshot.channel !== campaign.channel ||
      snapshot.format !== campaign.format ||
      snapshot.pace !== campaign.pace ||
      snapshot.spokenCaptions !== campaign.spoken_captions ||
      snapshot.angles.length < 5
    )
      throw new PlanningError(
        "INVALID_TRANSITION",
        "The verified brief snapshot no longer matches this campaign draft.",
        409,
      );
    const campaignAngles = await this.connection.query<{ angle_id: string }>(
      `SELECT angle_id FROM planning_campaign_angles
        WHERE workspace_id=$1 AND campaign_id=$2 ORDER BY position`,
      [input.workspaceId, input.campaignId],
    );
    if (
      campaignAngles.rows.length !== snapshot.angles.length ||
      campaignAngles.rows.some(
        (row, index) => row.angle_id !== snapshot.angles[index]?.id,
      )
    )
      throw new PlanningError(
        "INVALID_TRANSITION",
        "The verified angles no longer match this campaign draft.",
        409,
      );
    const revision = await this.connection.query<{ next_revision: number }>(
      `SELECT COALESCE(MAX(revision),0)+1 AS next_revision
         FROM planning_briefs WHERE workspace_id=$1 AND campaign_id=$2`,
      [input.workspaceId, input.campaignId],
    );
    const nextRevision = revision.rows[0]?.next_revision ?? 1;
    const brief = await this.connection.query<{ id: string }>(
      `INSERT INTO planning_briefs(workspace_id,campaign_id,revision,source_campaign_version,snapshot,brand_snapshot,brand_snapshot_hash,brand_knowledge_revision,created_by)
       VALUES($1,$2,$3,$4,$5::text::jsonb,$6::text::jsonb,$7,$8,$9) RETURNING id`,
      [
        input.workspaceId,
        input.campaignId,
        nextRevision,
        input.expectedVersion,
        JSON.stringify(snapshot),
        JSON.stringify(input.brandSnapshot),
        input.brandSnapshot.contentHash,
        input.brandSnapshot.knowledgeRevision,
        input.actorId,
      ],
    );
    const briefId = brief.rows[0]?.id;
    if (!briefId) throw new Error("PLANNING_BRIEF_INSERT_FAILED");
    const updated = await this.connection.query<CampaignRow>(
      `UPDATE planning_campaigns SET state='review',review_brief_id=$4,audience_snapshot=$5::text::jsonb,
           version=version+1,updated_at=now()
         WHERE workspace_id=$1 AND id=$2 AND version=$3
         RETURNING id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at`,
      [
        input.workspaceId,
        input.campaignId,
        input.expectedVersion,
        briefId,
        JSON.stringify({
          label: snapshot.audience.label,
          version: snapshot.audience.version,
        }),
      ],
    );
    const reviewed = updated.rows[0];
    if (!reviewed)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Campaign changed. Reload before continuing.",
        409,
      );
    await this.connection.query(
      `INSERT INTO planning_brief_events(workspace_id,brief_id,kind,actor_id,campaign_version)
       VALUES($1,$2,'submitted',$3,$4)`,
      [input.workspaceId, briefId, input.actorId, reviewed.version],
    );
    const result = { campaign: reviewed, briefId };
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      result,
    );
    return result;
  }

  async replayCampaignReview(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    idempotencyKey: string;
    brandReference: CurrentBrandKitReference;
  }): Promise<{ campaign: Record<string, unknown>; briefId: string } | null> {
    const operation = `campaign.${input.campaignId}.review`;
    const digest = hash({
      expectedVersion: input.expectedVersion,
      brandReference: input.brandReference,
    });
    const prior = await this.findIdempotency(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
    );
    if (!prior) return null;
    if (prior.input_hash !== digest)
      throw new PlanningError(
        "IDEMPOTENCY_CONFLICT",
        "This review key was already used for different content.",
        409,
      );
    if (prior.result)
      return prior.result as {
        campaign: Record<string, unknown>;
        briefId: string;
      };
    throw new PlanningError(
      "VERSION_CONFLICT",
      "The earlier review is still being reconciled.",
      409,
    );
  }

  async replayCampaignApproval(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    briefId: string;
    idempotencyKey: string;
  }): Promise<CampaignRow | null> {
    const operation = `campaign.${input.campaignId}.approve`;
    const digest = hash({
      expectedVersion: input.expectedVersion,
      briefId: input.briefId,
    });
    const prior = await this.findIdempotency(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
    );
    if (!prior) return null;
    if (prior.input_hash !== digest)
      throw new PlanningError(
        "IDEMPOTENCY_CONFLICT",
        "This approval key was already used for different content.",
        409,
      );
    if (prior.result) return prior.result as CampaignRow;
    throw new PlanningError(
      "VERSION_CONFLICT",
      "The earlier approval is still being reconciled.",
      409,
    );
  }

  async approveCampaign(input: {
    workspaceId: string;
    campaignId: string;
    actorId: string;
    expectedVersion: number;
    briefId: string;
    idempotencyKey: string;
  }): Promise<CampaignRow> {
    const operation = `campaign.${input.campaignId}.approve`;
    const digest = hash({
      expectedVersion: input.expectedVersion,
      briefId: input.briefId,
    });
    if (
      !(await this.claimIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ))
    ) {
      const prior = await this.findIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
      );
      if (prior?.input_hash !== digest)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This approval key was already used for different content.",
          409,
        );
      if (prior?.result) return prior.result as CampaignRow;
      throw new PlanningError(
        "VERSION_CONFLICT",
        "The earlier approval is still being reconciled.",
        409,
      );
    }
    const locked = await this.connection.query<CampaignRow>(
      `SELECT id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at
         FROM planning_campaigns WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [input.workspaceId, input.campaignId],
    );
    const campaign = locked.rows[0];
    if (!campaign)
      throw new PlanningError("NOT_FOUND", "Campaign not found.", 404);
    if (
      campaign.version !== input.expectedVersion ||
      campaign.state !== "review" ||
      campaign.review_brief_id !== input.briefId
    )
      throw new PlanningError(
        "INVALID_TRANSITION",
        "The reviewed campaign or brief changed. Reload before approving.",
        409,
      );
    const brief = await this.connection.query<{ id: string }>(
      `SELECT id FROM planning_briefs
        WHERE workspace_id=$1 AND campaign_id=$2 AND id=$3 FOR SHARE`,
      [input.workspaceId, input.campaignId, input.briefId],
    );
    if (!brief.rows[0])
      throw new PlanningError("NOT_FOUND", "Brief not found.", 404);
    const updated = await this.connection.query<CampaignRow>(
      `UPDATE planning_campaigns SET state='approved',version=version+1,updated_at=now()
         WHERE workspace_id=$1 AND id=$2 AND version=$3
         RETURNING id,workspace_id,version,state,audience_id,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,current_step,review_brief_id,archived_at`,
      [input.workspaceId, input.campaignId, input.expectedVersion],
    );
    const approved = updated.rows[0];
    if (!approved)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Campaign changed. Reload before approving.",
        409,
      );
    await this.connection.query(
      `INSERT INTO planning_brief_events(workspace_id,brief_id,kind,actor_id,campaign_version)
       VALUES($1,$2,'approved',$3,$4)`,
      [input.workspaceId, input.briefId, input.actorId, approved.version],
    );
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      approved,
    );
    return approved;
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
    changed: boolean;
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
      if (prior?.result)
        return {
          ...(prior.result as {
            id: string;
            workspace_id: string;
            title: string;
            version: number;
          }),
          changed: false,
        };
      if (existing?.rows[0]) return { ...existing.rows[0], changed: false };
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
      thread,
    );
    return { ...thread, changed: true };
  }

  async listThreads(
    workspaceId: string,
    limit = 25,
    cursor: { createdAt: string; id: string } | null = null,
  ) {
    // A Date loses PostgreSQL microseconds. Keep the wire date for display,
    // but sign an exact boundary, including when two rows share an instant.
    const result = await this.connection.query<{
      id: string;
      title: string;
      version: number;
      created_at: Date;
      cursor_created_at: string;
    }>(
      `SELECT id,title,version,created_at,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at
       FROM planning_threads
       WHERE workspace_id=$1 AND ($2::timestamptz IS NULL OR (created_at,id)<(
          COALESCE((
            SELECT anchor.created_at FROM planning_threads anchor
            WHERE anchor.workspace_id=$1 AND anchor.id=$3::uuid
              AND date_trunc('milliseconds',anchor.created_at)=$2::timestamptz
          ),$2::timestamptz),$3::uuid))
       ORDER BY created_at DESC,id DESC LIMIT $4`,
      [
        workspaceId,
        cursor?.createdAt ?? null,
        cursor?.id ?? null,
        Math.max(1, Math.min(limit, 100)) + 1,
      ],
    );
    return result.rows.map((row) => ({
      id: row.id,
      title: row.title,
      version: row.version,
      createdAt: row.created_at,
      cursorCreatedAt: row.cursor_created_at,
    }));
  }

  async getThread(
    workspaceId: string,
    threadId: string,
  ): Promise<{
    id: string;
    title: string;
    version: number;
    updatedAt: Date;
  } | null> {
    const result = await this.connection.query<{
      id: string;
      title: string;
      version: number;
      updated_at: Date;
    }>(
      "SELECT id,title,version,updated_at FROM planning_threads WHERE workspace_id=$1 AND id=$2",
      [workspaceId, threadId],
    );
    const row = result.rows[0];
    return row
      ? {
          id: row.id,
          title: row.title,
          version: row.version,
          updatedAt: row.updated_at,
        }
      : null;
  }

  async listMessages(input: {
    workspaceId: string;
    threadId: string;
    beforeSequence?: number;
    afterSequence?: number;
    limit?: number;
  }): Promise<{
    items: Array<Record<string, unknown>>;
    nextBeforeSequence: number | null;
    nextAfterSequence: number | null;
  }> {
    const limit = Math.max(1, Math.min(input.limit ?? 50, 100));
    if (input.afterSequence !== undefined) {
      const result = await this.connection.query<
        Record<string, unknown> & {
          sequence: number | string;
          request_state: string | null;
          error_code: string | null;
        }
      >(
        `SELECT m.id,m.sequence,m.role,m.text,m.intent,m.created_at,r.id AS request_id,r.state AS request_state,r.error_code
         FROM planning_messages m LEFT JOIN planning_requests r ON r.workspace_id=m.workspace_id AND r.id=m.request_id
         WHERE m.workspace_id=$1 AND m.thread_id=$2 AND m.sequence>$3 ORDER BY m.sequence ASC LIMIT $4`,
        [input.workspaceId, input.threadId, input.afterSequence, limit + 1],
      );
      const hasMore = result.rows.length > limit;
      const items = result.rows.slice(0, limit).map((row) => ({
        ...row,
        requestId: row.request_id,
        requestState: row.request_state,
        errorCode: row.error_code,
      }));
      return {
        items,
        nextBeforeSequence: null,
        nextAfterSequence: hasMore
          ? Number(items.at(-1)?.sequence ?? input.afterSequence)
          : null,
      };
    }
    const result = await this.connection.query<
      Record<string, unknown> & {
        sequence: number | string;
        request_state: string | null;
        error_code: string | null;
      }
    >(
      `SELECT m.id,m.sequence,m.role,m.text,m.intent,m.created_at,r.id AS request_id,r.state AS request_state,r.error_code
       FROM planning_messages m LEFT JOIN planning_requests r ON r.workspace_id=m.workspace_id AND r.id=m.request_id
       WHERE m.workspace_id=$1 AND m.thread_id=$2 AND ($3::bigint IS NULL OR m.sequence<$3)
       ORDER BY m.sequence DESC LIMIT $4`,
      [
        input.workspaceId,
        input.threadId,
        input.beforeSequence ?? null,
        limit + 1,
      ],
    );
    const hasMore = result.rows.length > limit;
    const items = result.rows
      .slice(0, limit)
      .reverse()
      .map((row) => ({
        ...row,
        requestId: row.request_id,
        requestState: row.request_state,
        errorCode: row.error_code,
      }));
    return {
      items,
      nextBeforeSequence: hasMore ? Number(items[0]?.sequence ?? 0) : null,
      nextAfterSequence: null,
    };
  }

  async appendMessage(input: {
    workspaceId: string;
    actorId: string;
    threadId: string;
    text: string;
    intent: "general" | "campaign" | "image" | "video" | "script";
    idempotencyKey: string;
    executionAvailable?: boolean;
    media?: { refs: MessageReference[]; lock(): Promise<void> };
    pilot?: {
      datasetQuery: string | null;
      prepare(input: {
        beforeSequence: string;
        datasetQuery: string | null;
        brandRevision: number | null;
      }): Promise<PilotRelayAdmission>;
    };
    brandReference?: CurrentBrandKitReference;
    captureBrandSnapshot?: () => Promise<BrandConsumerSnapshotV2>;
  }): Promise<{
    message: Record<string, unknown>;
    request: Record<string, unknown>;
    changed: boolean;
  }> {
    const operation = `thread.${input.threadId.toLowerCase()}.message.create`;
    if (
      input.media &&
      (input.pilot || input.brandReference || input.captureBrandSnapshot)
    )
      throw new PlanningError(
        "INVALID_INPUT",
        "Attachments require a separate message.",
        422,
      );
    const datasetQuery = input.pilot?.datasetQuery ?? null;
    const brandRevision = input.pilot
      ? (input.brandReference?.expectedKnowledgeRevision ?? null)
      : null;
    const requestInput = {
      intent: input.intent,
      ...(input.media ? { mediaRefs: input.media.refs } : {}),
      ...(datasetQuery === null ? {} : { datasetQuery }),
    };
    const digest = hash({
      text: input.text,
      ...requestInput,
      brandReference: input.brandReference ?? null,
    });
    if (input.pilot) {
      const [original] = (
        await this.connection.query<{
          thread_id: string;
          pilot_request_digest: string;
        }>(
          `SELECT thread_id,pilot_request_digest FROM planning_requests
         WHERE workspace_id=$1 AND actor_id=$2 AND pilot_protocol='pilot_planning_relay_v1' AND pilot_request_key=$3::uuid`,
          [input.workspaceId, input.actorId, input.idempotencyKey],
        )
      ).rows;
      if (
        original &&
        (original.thread_id !== input.threadId ||
          original.pilot_request_digest !== digest)
      )
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This send key was already used.",
          409,
        );
    }
    // Old ordinary operations could contain mixed-case UUIDs. Look up
    // those receipts before claiming a normalized key. A newer send may
    // have reused an expired alias. Prefer its current receipt even when
    // Pilot admission also needs to consult expired ordinary receipts.
    const known = await this.findIdempotency(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      Boolean(input.pilot || input.media),
      true,
    );
    const claimed =
      !known &&
      (await this.claimIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ));
    if (!claimed) {
      const prior =
        known ??
        (await this.findIdempotency(
          input.workspaceId,
          input.actorId,
          operation,
          input.idempotencyKey,
        ));
      if (prior?.input_hash !== digest || !prior.result_id)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This send key was already used.",
          409,
        );
      if (
        !input.media &&
        prior.permanent &&
        prior.result &&
        typeof prior.result === "object" &&
        "message" in prior.result &&
        "request" in prior.result &&
        typeof prior.result.message === "object" &&
        prior.result.message &&
        typeof prior.result.request === "object" &&
        prior.result.request
      )
        return {
          message: { ...prior.result.message },
          request: { ...prior.result.request },
          changed: false,
        };
      const rows = await this.connection.query<Record<string, unknown>>(
        `SELECT m.id,m.workspace_id,m.thread_id,m.sequence,m.role,m.text,m.intent,m.request_id,m.created_at,r.state,r.error_code
         FROM planning_messages m JOIN planning_requests r ON r.workspace_id=m.workspace_id AND r.id=m.request_id
         WHERE m.workspace_id=$1 AND m.id=$2`,
        [input.workspaceId, prior.result_id],
      );
      if (rows.rows[0]) {
        const row = rows.rows[0];
        if (input.media) {
          const { state, error_code, ...message } = row;
          return {
            message,
            request: { id: row.request_id, state, error_code },
            changed: false,
          };
        }
        return {
          message: row,
          request: {
            id: row.request_id,
            state: row.state,
            errorCode: row.error_code,
          },
          changed: false,
        };
      }
      if (input.media)
        throw new PlanningError("NOT_FOUND", "Message not found.", 404);
      if (prior.result && typeof prior.result === "object")
        return {
          ...(prior.result as {
            message: Record<string, unknown>;
            request: Record<string, unknown>;
          }),
          changed: false,
        };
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
    await input.media?.lock();
    const brandSnapshot = input.captureBrandSnapshot
      ? await input.captureBrandSnapshot()
      : null;
    const sequence = Number(current.next_sequence);
    const unsupportedCreativeIntent = ["image", "video", "script"].includes(
      input.intent,
    );
    const pilot =
      !input.media && !unsupportedCreativeIntent && !brandSnapshot
        ? await input.pilot?.prepare({
            beforeSequence: String(current.next_sequence),
            datasetQuery,
            brandRevision,
          })
        : undefined;
    const ready = pilot?.kind === "ready" ? pilot : undefined;
    const requestState = (
      pilot
        ? ready !== undefined
        : !input.media && !unsupportedCreativeIntent && input.executionAvailable
    )
      ? "pending"
      : "unavailable";
    const requestError = input.media
      ? "MEDIA_CONTEXT_UNAVAILABLE"
      : unsupportedCreativeIntent
        ? "CREATIVE_HANDOFF_UNAVAILABLE"
        : pilot?.kind === "unavailable"
          ? pilot.code
          : requestState === "pending"
            ? null
            : "RUNNER_UNAVAILABLE";
    const request = await this.connection.query<{
      id: string;
      state: string;
      error_code: string | null;
      brand_snapshot: BrandConsumerSnapshotV2 | null;
      brand_snapshot_hash: string | null;
      brand_knowledge_revision: number | null;
    }>(
      pilot
        ? `INSERT INTO planning_requests(workspace_id,created_by,actor_id,kind,thread_id,state,input,input_hash,error_code,pilot_protocol,pilot_operation_id,pilot_request_key,pilot_request_digest)
           VALUES($1,$2,$2,'chat',$3,$4,$5::text::jsonb,$6,$7,'pilot_planning_relay_v1',$8::uuid,$9::uuid,$6)
           RETURNING id,state,error_code,brand_snapshot,brand_snapshot_hash,brand_knowledge_revision`
        : `INSERT INTO planning_requests(workspace_id,created_by,actor_id,kind,thread_id,state,input,input_hash,error_code,brand_snapshot,brand_snapshot_hash,brand_knowledge_revision)
       VALUES($1,$2,$2,'chat',$3,$4,$5::text::jsonb,$6,$7,$8::text::jsonb,$9,$10) RETURNING id,state,error_code,brand_snapshot,brand_snapshot_hash,brand_knowledge_revision`,
      [
        input.workspaceId,
        input.actorId,
        input.threadId,
        requestState,
        JSON.stringify({
          ...requestInput,
          ...(brandRevision === null ? {} : { brandRevision }),
        }),
        digest,
        requestError,
        ...(pilot
          ? [ready?.operationId ?? null, input.idempotencyKey]
          : [
              brandSnapshot ? JSON.stringify(brandSnapshot) : null,
              brandSnapshot?.contentHash ?? null,
              brandSnapshot?.knowledgeRevision ?? null,
            ]),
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
      "UPDATE planning_requests SET input=input || jsonb_build_object('messageId',$3::text) WHERE workspace_id=$1 AND id=$2",
      [input.workspaceId, requestRow.id, String(messageRow.id)],
    );
    if (input.media) {
      await this.connection.query(
        `INSERT INTO planning_message_media(workspace_id,message_id,media_id,media_version,position)
         SELECT $1,$2,(ref->>'id')::uuid,(ref->>'version')::int,ordinal-1
         FROM jsonb_array_elements($3::text::jsonb) WITH ORDINALITY AS item(ref,ordinal)`,
        [input.workspaceId, messageRow.id, JSON.stringify(input.media.refs)],
      );
    }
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
      input.media
        ? { id: messageRow.id }
        : { message: messageRow, request: requestRow },
      input.media !== undefined || pilot !== undefined,
    );
    await ready?.persist(requestRow.id);
    return {
      message: messageRow,
      request: input.media
        ? {
            id: requestRow.id,
            state: requestRow.state,
            error_code: requestRow.error_code,
          }
        : requestRow,
      changed: true,
    };
  }

  async renameThread(input: {
    workspaceId: string;
    actorId: string;
    threadId: string;
    expectedVersion: number;
    title: string;
    idempotencyKey: string;
  }): Promise<{
    thread: { id: string; title: string; version: number };
    changed: boolean;
  }> {
    const operation = `thread.${input.threadId}.rename`;
    const title = input.title.trim().slice(0, 120);
    const digest = hash({
      threadId: input.threadId,
      expectedVersion: input.expectedVersion,
      title,
    });
    if (
      !(await this.claimIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ))
    ) {
      const prior = await this.findIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
      );
      if (prior?.input_hash !== digest)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This rename key was already used for different content.",
          409,
        );
      if (prior?.result)
        return {
          thread: prior.result as {
            id: string;
            title: string;
            version: number;
          },
          changed: false,
        };
      throw new PlanningError(
        "VERSION_CONFLICT",
        "The earlier rename is still being reconciled.",
        409,
      );
    }
    const result = await this.connection.query<{
      id: string;
      title: string;
      version: number;
    }>(
      "UPDATE planning_threads SET title=$4,version=version+1,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND version=$3 RETURNING id,title,version",
      [input.workspaceId, input.threadId, input.expectedVersion, title],
    );
    if (!result.rows[0])
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Chat changed. Reload before renaming.",
        409,
      );
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      result.rows[0],
    );
    return { thread: result.rows[0], changed: true };
  }

  async getRequestStatus(
    workspaceId: string,
    requestId: string,
  ): Promise<Record<string, unknown> | null> {
    const request = await this.connection.query<{
      id: string;
      kind: string;
      state: string;
      attempt: number;
      version: number;
      error_code: string | null;
      pilot_operation_id: string | null;
      media_context: boolean;
      cancel_requested_at: Date | null;
      brand_snapshot: BrandConsumerSnapshotV2 | null;
      brand_snapshot_hash: string | null;
      brand_knowledge_revision: number | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id,kind,state,attempt,version,error_code,pilot_operation_id,cancel_requested_at,brand_snapshot,brand_snapshot_hash,brand_knowledge_revision,created_at,updated_at,${requestHasMedia} AS media_context FROM planning_requests r WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, requestId],
    );
    const row = request.rows[0];
    if (!row) return null;
    const attempts = await this.connection.query<{
      ordinal: number;
      phase: string;
      settlement_state: string;
      started_at: Date;
      ended_at: Date | null;
      brand_snapshot_hash: string | null;
      brand_knowledge_revision: number | null;
    }>(
      "SELECT ordinal,phase,settlement_state,brand_snapshot_hash,brand_knowledge_revision,started_at,ended_at FROM planning_request_attempts WHERE workspace_id=$1 AND request_id=$2 ORDER BY ordinal DESC",
      [workspaceId, requestId],
    );
    const pilot = row.pilot_operation_id !== null;
    const active = row.state === "pending" || row.state === "running";
    const cancellationPending =
      row.cancel_requested_at !== null &&
      (active ||
        (row.state === "failed" && row.error_code === "OUTCOME_UNKNOWN"));
    return {
      id: row.id,
      kind: row.kind,
      state: row.state,
      attempt: row.attempt,
      version: row.version,
      errorCode: row.error_code,
      brandSnapshot: row.brand_snapshot,
      brandSnapshotHash: row.brand_snapshot_hash,
      brandKnowledgeRevision: row.brand_knowledge_revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      attempts: attempts.rows,
      ...(pilot ? { cancellationPending } : {}),
      canCancel: pilot
        ? row.cancel_requested_at === null &&
          (active ||
            (row.state === "failed" && row.error_code === "OUTCOME_UNKNOWN"))
        : active,
      canRetry:
        !row.media_context &&
        ["failed", "unavailable", "denied"].includes(row.state) &&
        row.attempt < 3 &&
        row.error_code !== "OUTCOME_UNKNOWN" &&
        !attempts.rows.some(
          (attempt) =>
            ["dispatch_possible", "unknown", "completed"].includes(
              attempt.phase,
            ) && attempt.settlement_state !== "released",
        ),
    };
  }

  async cancelRequest(input: {
    workspaceId: string;
    requestId: string;
    actorId: string;
    idempotencyKey: string;
    recordPilotCancellation?: (operationId: string) => Promise<void>;
  }): Promise<{ request: Record<string, unknown>; changed: boolean }> {
    const operation = `request.${input.requestId}.cancel`;
    const digest = hash({ requestId: input.requestId });
    if (
      !(await this.claimIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ))
    ) {
      const prior = await this.findIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
      );
      if (prior?.input_hash !== digest)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This cancel key was already used for another operation.",
          409,
        );
      if (prior?.result)
        return {
          request: prior.result as Record<string, unknown>,
          changed: false,
        };
      throw new PlanningError(
        "VERSION_CONFLICT",
        "The earlier cancel is still being reconciled.",
        409,
      );
    }
    const locked = await this.connection.query<{
      state: string;
      error_code: string | null;
      pilot_protocol: string | null;
      pilot_operation_id: string | null;
      cancel_requested_at: Date | null;
    }>(
      "SELECT state,error_code,pilot_protocol,pilot_operation_id,cancel_requested_at FROM planning_requests WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
      [input.workspaceId, input.requestId],
    );
    const current = locked.rows[0];
    if (!current)
      throw new PlanningError("NOT_FOUND", "Request not found.", 404);
    if (current.error_code === "MEDIA_CONTEXT_UNAVAILABLE")
      throw new PlanningError(
        "INVALID_TRANSITION",
        "Saved attachments have no active execution to cancel.",
        409,
      );
    if (current.pilot_protocol === "pilot_planning_relay_v1") {
      const operationId = current.pilot_operation_id;
      let changed = false;
      if (!current.cancel_requested_at) {
        if (
          !operationId ||
          !(
            current.state === "pending" ||
            current.state === "running" ||
            (current.state === "failed" &&
              current.error_code === "OUTCOME_UNKNOWN")
          )
        )
          throw new PlanningError(
            "INVALID_TRANSITION",
            "This Guido request cannot be cancelled.",
            409,
          );
        if (!input.recordPilotCancellation)
          throw new PlanningError(
            "DEPENDENCY_UNAVAILABLE",
            "Guido cancellation is unavailable.",
            503,
          );
        await input.recordPilotCancellation(operationId);
        await this.connection.query(
          `UPDATE planning_requests
             SET cancel_requested_at=clock_timestamp(),updated_at=GREATEST(updated_at,clock_timestamp()),
                 version=version+1
           WHERE workspace_id=$1 AND id=$2 AND pilot_operation_id=$3 AND cancel_requested_at IS NULL`,
          [input.workspaceId, input.requestId, operationId],
        );
        changed = true;
      }
      const request = await this.getRequestStatus(
        input.workspaceId,
        input.requestId,
      );
      if (!request)
        throw new PlanningError("NOT_FOUND", "Request not found.", 404);
      await this.setIdempotencyResult(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
        request,
        true,
      );
      return { request, changed };
    }
    if (current.state === "succeeded")
      throw new PlanningError(
        "INVALID_TRANSITION",
        "A completed request cannot be cancelled.",
        409,
      );
    if (current.state === "cancelled") {
      const request = await this.getRequestStatus(
        input.workspaceId,
        input.requestId,
      );
      if (!request)
        throw new PlanningError("NOT_FOUND", "Request not found.", 404);
      await this.setIdempotencyResult(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
        request,
      );
      return { request, changed: false };
    }
    const cancelled = await this.connection.query<{ id: string }>(
      `UPDATE planning_requests SET state='cancelled',cancel_requested_at=COALESCE(cancel_requested_at,now()),lease_token=NULL,lease_expires_at=NULL,version=version+1,updated_at=now()
       WHERE workspace_id=$1 AND id=$2 RETURNING id`,
      [input.workspaceId, input.requestId],
    );
    if (!cancelled.rows[0])
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Request changed while cancelling.",
        409,
      );
    const request = await this.getRequestStatus(
      input.workspaceId,
      input.requestId,
    );
    if (!request)
      throw new PlanningError("NOT_FOUND", "Request not found.", 404);
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      request,
    );
    return { request, changed: true };
  }

  async retryRequest(input: {
    workspaceId: string;
    requestId: string;
    actorId: string;
    idempotencyKey: string;
    authorization: "allowed" | "denied" | "unavailable";
    executionAvailable: boolean;
    preparePilotExecution?: (original: {
      threadId: string;
      beforeSequence: string;
      text: string;
      datasetQuery: string | null;
      brandRevision: number | null;
      previousOperationId: string | null;
    }) => Promise<PilotRelayAdmission>;
  }): Promise<{ request: Record<string, unknown>; changed: boolean }> {
    const operation = `request.${input.requestId}.retry`;
    const digest = hash({ requestId: input.requestId });
    if (
      !(await this.claimIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ))
    ) {
      const prior = await this.findIdempotency(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
      );
      if (prior?.input_hash !== digest)
        throw new PlanningError(
          "IDEMPOTENCY_CONFLICT",
          "This retry key was already used for another operation.",
          409,
        );
      if (prior?.result)
        return {
          request: prior.result as Record<string, unknown>,
          changed: false,
        };
      throw new PlanningError(
        "VERSION_CONFLICT",
        "The earlier retry is still being reconciled.",
        409,
      );
    }
    const locked = await this.connection.query<{
      state: string;
      attempt: number;
      error_code: string | null;
      pilot_protocol?: string | null;
      pilot_operation_id?: string | null;
      actor_id?: string;
      media_context: boolean;
    }>(
      `SELECT state,attempt,error_code,${requestHasMedia} AS media_context
        ${input.preparePilotExecution ? ",pilot_protocol,pilot_operation_id,actor_id" : ""}
       FROM planning_requests r WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [input.workspaceId, input.requestId],
    );
    const current = locked.rows[0];
    if (!current)
      throw new PlanningError("NOT_FOUND", "Request not found.", 404);
    if (current.media_context)
      throw new PlanningError(
        "INVALID_TRANSITION",
        "Messages with attachments cannot be retried as text.",
        409,
      );
    const isPilot = current.pilot_protocol === "pilot_planning_relay_v1";
    if (isPilot && current.actor_id !== input.actorId)
      throw new PlanningError(
        "FORBIDDEN",
        "Only the original Guido member can retry this request.",
        403,
      );
    if (!["failed", "unavailable", "denied"].includes(current.state))
      throw new PlanningError(
        "INVALID_TRANSITION",
        "Only a confirmed failed, denied, or unavailable request can be retried.",
        409,
      );
    if (current.error_code === "OUTCOME_UNKNOWN")
      throw new PlanningError(
        "INVALID_TRANSITION",
        "This request needs reconciliation before it can be retried.",
        409,
      );
    if (current.attempt >= 3)
      throw new PlanningError(
        "ATTEMPT_LIMIT",
        "This request has reached its three attempt limit.",
        422,
      );
    const latest = await this.connection.query<{ phase: string }>(
      "SELECT phase FROM planning_request_attempts WHERE workspace_id=$1 AND request_id=$2 ORDER BY ordinal DESC LIMIT 1",
      [input.workspaceId, input.requestId],
    );
    if (
      latest.rows[0] &&
      !["prepared", "confirmed_no_execution"].includes(latest.rows[0].phase)
    )
      throw new PlanningError(
        "INVALID_TRANSITION",
        "A request that may have executed cannot be retried.",
        409,
      );
    let ready: Extract<PilotRelayAdmission, { kind: "ready" }> | undefined;
    if (isPilot && input.preparePilotExecution) {
      const previousOperationId = current.pilot_operation_id ?? null;
      if (previousOperationId) {
        const [proof] = (
          await this.connection.query<{ released: boolean }>(
            "SELECT planning_pilot_relay_original_is_released($1::uuid,$2::uuid,$3::uuid) AS released",
            [input.workspaceId, previousOperationId, input.requestId],
          )
        ).rows;
        if (!proof?.released)
          throw new PlanningError(
            "INVALID_TRANSITION",
            "This request needs confirmed non-execution before retry.",
            409,
          );
      }
      const [message] = (
        await this.connection.query<{
          thread_id: string;
          sequence: string;
          text: string;
          dataset_query: string | null;
          brand_revision: number | null;
        }>(
          `SELECT m.thread_id,m.sequence::text,m.text,q.input->>'datasetQuery' AS dataset_query,
         (q.input->>'brandRevision')::double precision AS brand_revision
         FROM planning_messages m JOIN planning_requests q ON q.workspace_id=m.workspace_id AND q.id=m.request_id
         WHERE m.workspace_id=$1 AND m.request_id=$2 AND m.role='user' AND m.created_by=$3 AND m.intent='general'`,
          [input.workspaceId, input.requestId, input.actorId],
        )
      ).rows;
      if (!message)
        throw new PlanningError(
          "DEPENDENCY_UNAVAILABLE",
          "The original Guido material is unavailable.",
          503,
        );
      const choice = await input.preparePilotExecution({
        threadId: message.thread_id,
        beforeSequence: message.sequence,
        text: message.text,
        datasetQuery: message.dataset_query,
        brandRevision: message.brand_revision,
        previousOperationId,
      });
      if (choice.kind === "unavailable")
        throw choice.code === "PILOT_RATE_LIMITED"
          ? new PlanningError(
              "RATE_LIMITED",
              "This workspace has reached its Guido Pilot allowance.",
              429,
            )
          : new PlanningError(
              "DEPENDENCY_UNAVAILABLE",
              "Guido cannot retry this request with the current workspace access and configuration.",
              503,
            );
      ready = choice;
    } else {
      if (!input.executionAvailable || input.authorization === "unavailable")
        throw new PlanningError(
          "DEPENDENCY_UNAVAILABLE",
          "The Guido runner and entitlement service are not available. The request was not retried.",
          503,
        );
      if (input.authorization === "denied")
        throw new PlanningError(
          "FORBIDDEN",
          "Guido access is not available for this workspace.",
          403,
        );
    }
    await this.connection.query(
      ready
        ? `UPDATE planning_requests SET state='pending',attempt=attempt+1,error_code=NULL,next_attempt_at=now(),
           lease_token=NULL,lease_expires_at=NULL,cancel_requested_at=NULL,version=version+1,updated_at=now(),
           pilot_operation_id=$3::uuid,provider_operation_id=NULL WHERE workspace_id=$1 AND id=$2`
        : `UPDATE planning_requests SET state='pending',attempt=attempt+1,error_code=NULL,next_attempt_at=now(),lease_token=NULL,lease_expires_at=NULL,cancel_requested_at=NULL,version=version+1,updated_at=now()
           WHERE workspace_id=$1 AND id=$2`,
      [
        input.workspaceId,
        input.requestId,
        ...(ready ? [ready.operationId] : []),
      ],
    );
    await ready?.persist(input.requestId);
    const request = await this.getRequestStatus(
      input.workspaceId,
      input.requestId,
    );
    if (!request)
      throw new PlanningError("NOT_FOUND", "Request not found.", 404);
    await this.setIdempotencyResult(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      request,
      ready !== undefined,
    );
    return { request, changed: true };
  }

  private async findIdempotency(
    workspaceId: string,
    actorId: string,
    operation: string,
    key: string,
    includeExpired = false,
    matchMessageCase = false,
  ): Promise<{
    input_hash: string;
    result_id: string | null;
    result: unknown;
    permanent: boolean;
  } | null> {
    const result = await this.connection.query<{
      input_hash: string;
      result_id: string | null;
      result: unknown;
      permanent: boolean;
    }>(
      `SELECT input_hash,COALESCE(result->>'id',result->'message'->>'id') AS result_id,result,expires_at='infinity'::timestamptz AS permanent FROM planning_idempotency WHERE workspace_id=$1 AND actor_id=$2 AND ${matchMessageCase ? "lower(operation)=$3" : "operation=$3"} AND key=$4 ${includeExpired ? "" : " AND expires_at>now()"}
       ${matchMessageCase ? "ORDER BY (expires_at>now()) DESC, (operation=$3) DESC, created_at DESC, id LIMIT 1" : ""}`,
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
       VALUES($1,$2,$3,$4,$5,now()+interval '24 hours')
       ON CONFLICT(workspace_id,actor_id,operation,key) DO UPDATE
       SET input_hash=EXCLUDED.input_hash,result=NULL,created_at=now(),expires_at=EXCLUDED.expires_at
       WHERE planning_idempotency.expires_at<=now() RETURNING id`,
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
    result: unknown,
    permanent = false,
  ): Promise<void> {
    await this.connection.query(
      `UPDATE planning_idempotency SET result=$6::text::jsonb${permanent ? ",expires_at='infinity'::timestamptz" : ""}
       WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4 AND input_hash=$5`,
      [workspaceId, actorId, operation, key, inputHash, JSON.stringify(result)],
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
    if (prior?.result) return prior.result as ObjectiveRow;
    throw new PlanningError(
      "VERSION_CONFLICT",
      "The earlier save is still being reconciled.",
      409,
    );
  }
}
