import "server-only";
import { PlanningError } from "../domain/contracts";
import type {
  PlanningPreferences,
  RelayPolicyPlace,
} from "../domain/preferences";
import type { PlanningSqlConnection } from "./postgres-repository";

export type PreferencesRow = PlanningPreferences & {
  id: string;
  workspace_id: string;
  version: number;
  created_at: Date;
  updated_at: Date;
};
export type RelayPolicyRow = {
  workspace_id: string;
  place: RelayPolicyPlace;
  enabled: boolean;
  daily_limit: number;
  version: number;
  updated_at: Date;
};

const defaultPreferences = {
  people: "anyone",
  businessName: "sometimes",
  influencers: "sometimes",
  captionStyle: "classic",
  textStyles: [],
  tiktokAiLabel: true,
  warmedAdLabel: true,
} as const;

export class PlanningSettingsRepository {
  constructor(private readonly connection: PlanningSqlConnection) {}

  async getPreferences(
    workspaceId: string,
  ): Promise<
    | PreferencesRow
    | (typeof defaultPreferences & {
        id: null;
        workspace_id: string;
        version: 0;
      })
  > {
    const result = await this.connection.query<PreferencesRow>(
      `SELECT id,workspace_id,version,people,business_name AS "businessName",influencers,caption_style AS "captionStyle",
       text_styles AS "textStyles",tiktok_ai_label AS "tiktokAiLabel",warmed_ad_label AS "warmedAdLabel",created_at,updated_at
       FROM planning_preferences WHERE workspace_id=$1`,
      [workspaceId],
    );
    const row = result.rows[0];
    return (
      row ?? {
        ...defaultPreferences,
        id: null,
        workspace_id: workspaceId,
        version: 0,
      }
    );
  }

  async patchPreferences(input: {
    workspaceId: string;
    actorId: string;
    expectedVersion: number;
    patch: Partial<PlanningPreferences>;
  }): Promise<PreferencesRow> {
    const current = await this.getPreferences(input.workspaceId);
    if (current.version !== input.expectedVersion)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Post preferences changed. Reload before saving.",
        409,
      );
    const next = { ...current, ...input.patch };
    if (current.version === 0) {
      const result = await this.connection.query<PreferencesRow>(
        `INSERT INTO planning_preferences(workspace_id,created_by,people,business_name,influencers,caption_style,text_styles,tiktok_ai_label,warmed_ad_label)
         VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) ON CONFLICT(workspace_id) DO NOTHING
         RETURNING id,workspace_id,version,people,business_name AS "businessName",influencers,caption_style AS "captionStyle",text_styles AS "textStyles",tiktok_ai_label AS "tiktokAiLabel",warmed_ad_label AS "warmedAdLabel",created_at,updated_at`,
        [
          input.workspaceId,
          input.actorId,
          next.people,
          next.businessName,
          next.influencers,
          next.captionStyle,
          JSON.stringify(next.textStyles),
          next.tiktokAiLabel,
          next.warmedAdLabel,
        ],
      );
      if (result.rows[0]) return result.rows[0];
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Post preferences were saved elsewhere. Reload and try again.",
        409,
      );
    }
    const result = await this.connection.query<PreferencesRow>(
      `UPDATE planning_preferences SET people=$3,business_name=$4,influencers=$5,caption_style=$6,text_styles=$7::jsonb,
       tiktok_ai_label=$8,warmed_ad_label=$9,version=version+1,updated_at=now()
       WHERE workspace_id=$1 AND version=$2
       RETURNING id,workspace_id,version,people,business_name AS "businessName",influencers,caption_style AS "captionStyle",text_styles AS "textStyles",tiktok_ai_label AS "tiktokAiLabel",warmed_ad_label AS "warmedAdLabel",created_at,updated_at`,
      [
        input.workspaceId,
        input.expectedVersion,
        next.people,
        next.businessName,
        next.influencers,
        next.captionStyle,
        JSON.stringify(next.textStyles),
        next.tiktokAiLabel,
        next.warmedAdLabel,
      ],
    );
    if (!result.rows[0])
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Post preferences changed. Reload before saving.",
        409,
      );
    return result.rows[0];
  }

  async listRelayPolicies(workspaceId: string): Promise<RelayPolicyRow[]> {
    const result = await this.connection.query<RelayPolicyRow>(
      "SELECT workspace_id,place,enabled,daily_limit,version,updated_at FROM planning_relay_policies WHERE workspace_id=$1 ORDER BY place",
      [workspaceId],
    );
    return result.rows;
  }

  async patchRelayPolicy(input: {
    workspaceId: string;
    actorId: string;
    place: RelayPolicyPlace;
    enabled: boolean;
    dailyLimit: number;
    expectedVersion: number;
  }): Promise<RelayPolicyRow> {
    if (input.expectedVersion === 0) {
      const inserted = await this.connection.query<RelayPolicyRow>(
        `INSERT INTO planning_relay_policies(workspace_id,place,enabled,daily_limit,updated_by)
         VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,place) DO NOTHING
         RETURNING workspace_id,place,enabled,daily_limit,version,updated_at`,
        [
          input.workspaceId,
          input.place,
          input.enabled,
          input.dailyLimit,
          input.actorId,
        ],
      );
      if (inserted.rows[0]) return inserted.rows[0];
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Relay policy changed. Reload before saving.",
        409,
      );
    }
    const result = await this.connection.query<RelayPolicyRow>(
      `UPDATE planning_relay_policies SET enabled=$4,daily_limit=$5,version=version+1,updated_by=$6,updated_at=now()
       WHERE workspace_id=$1 AND place=$2 AND version=$3
       RETURNING workspace_id,place,enabled,daily_limit,version,updated_at`,
      [
        input.workspaceId,
        input.place,
        input.expectedVersion,
        input.enabled,
        input.dailyLimit,
        input.actorId,
      ],
    );
    if (!result.rows[0])
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Relay policy changed. Reload before saving.",
        409,
      );
    return result.rows[0];
  }
}
