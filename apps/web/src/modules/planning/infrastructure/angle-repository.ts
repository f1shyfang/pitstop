import "server-only";
import { createHash } from "node:crypto";
import { PlanningError } from "../domain/contracts";
import type { PlanningSqlConnection } from "./postgres-repository";

export type PlanningAngleRow = {
  id: string;
  workspace_id: string;
  audience_id: string;
  version: number;
  name: string;
  description: string;
  normalized_name: string;
  provenance: "manual" | "provider";
  created_at: Date | string;
  updated_at: Date | string;
  archived_at: Date | string | null;
};

export class PlanningAngleRepository {
  constructor(
    private readonly connection: PlanningSqlConnection,
    private readonly onMutationApplied?: () => void,
  ) {}

  async list(
    workspaceId: string,
    audienceId: string,
    cursor: { createdAt: Date; id: string } | null,
    pageSize: number,
  ): Promise<PlanningAngleRow[]> {
    const result = await this.connection.query<PlanningAngleRow>(
      `SELECT id,workspace_id,audience_id,version,name,description,normalized_name,
        provenance,created_at,updated_at,archived_at
       FROM planning_angles
       WHERE workspace_id=$1 AND audience_id=$2
         AND ($3::timestamptz IS NULL OR (created_at,id)<($3,$4::uuid))
       ORDER BY created_at DESC,id DESC LIMIT $5`,
      [workspaceId, audienceId, cursor?.createdAt ?? null, cursor?.id ?? null, pageSize],
    );
    return result.rows;
  }

  async get(
    workspaceId: string,
    angleId: string,
  ): Promise<PlanningAngleRow | null> {
    const result = await this.connection.query<PlanningAngleRow>(
      `SELECT id,workspace_id,audience_id,version,name,description,normalized_name,
        provenance,created_at,updated_at,archived_at
       FROM planning_angles WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, angleId],
    );
    return result.rows[0] ?? null;
  }

  async create(input: {
    workspaceId: string;
    actorId: string;
    audienceId: string;
    name: string;
    description: string;
    normalizedName: string;
    idempotencyKey: string;
    ensureAudienceActive: () => Promise<void>;
  }): Promise<PlanningAngleRow> {
    const operation = "angle.create";
    const digest = hash({
      audienceId: input.audienceId,
      name: input.name,
      description: input.description,
      normalizedName: input.normalizedName,
    });
    if (
      !(await this.claim(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ))
    )
      return this.replay<PlanningAngleRow>(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      );

    await input.ensureAudienceActive();
    await this.assertNameAvailable(
      input.workspaceId,
      input.audienceId,
      input.normalizedName,
    );
    const inserted = await this.connection.query<PlanningAngleRow>(
      `INSERT INTO planning_angles
        (workspace_id,created_by,audience_id,name,description,normalized_name,provenance)
       VALUES($1,$2,$3,$4,$5,$6,'manual')
       RETURNING id,workspace_id,audience_id,version,name,description,normalized_name,
         provenance,created_at,updated_at,archived_at`,
      [
        input.workspaceId,
        input.actorId,
        input.audienceId,
        input.name,
        input.description,
        input.normalizedName,
      ],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error("PLANNING_ANGLE_INSERT_FAILED");
    await this.complete(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      row,
    );
    return row;
  }

  async update(input: {
    workspaceId: string;
    actorId: string;
    angleId: string;
    expectedVersion: number;
    name: string;
    description: string;
    normalizedName: string;
    idempotencyKey: string;
    ensureAudienceActive: (audienceId: string) => Promise<void>;
  }): Promise<PlanningAngleRow> {
    const operation = `angle.${input.angleId}.patch`;
    const digest = hash({
      expectedVersion: input.expectedVersion,
      name: input.name,
      description: input.description,
      normalizedName: input.normalizedName,
    });
    if (
      !(await this.claim(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ))
    )
      return this.replay<PlanningAngleRow>(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      );

    const current = await this.getForUpdate(input.workspaceId, input.angleId);
    if (!current || current.archived_at)
      throw new PlanningError("NOT_FOUND", "Angle not found.", 404);
    if (current.version !== input.expectedVersion)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Angle changed. Reload before saving.",
        409,
      );
    await input.ensureAudienceActive(current.audience_id);
    await this.assertNameAvailable(
      input.workspaceId,
      current.audience_id,
      input.normalizedName,
      input.angleId,
    );
    const updated = await this.connection.query<PlanningAngleRow>(
      `UPDATE planning_angles
       SET name=$4,description=$5,normalized_name=$6,version=version+1,updated_at=now()
       WHERE workspace_id=$1 AND id=$2 AND version=$3 AND archived_at IS NULL
       RETURNING id,workspace_id,audience_id,version,name,description,normalized_name,
         provenance,created_at,updated_at,archived_at`,
      [
        input.workspaceId,
        input.angleId,
        input.expectedVersion,
        input.name,
        input.description,
        input.normalizedName,
      ],
    );
    const row = updated.rows[0];
    if (!row)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Angle changed. Reload before saving.",
        409,
      );
    await this.complete(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      row,
    );
    return row;
  }

  async archive(input: {
    workspaceId: string;
    actorId: string;
    angleId: string;
    expectedVersion: number;
    idempotencyKey: string;
    ensureAudienceActive: (audienceId: string) => Promise<void>;
  }): Promise<PlanningAngleRow> {
    const operation = `angle.${input.angleId}.archive`;
    const digest = hash({ expectedVersion: input.expectedVersion });
    if (
      !(await this.claim(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      ))
    )
      return this.replay<PlanningAngleRow>(
        input.workspaceId,
        input.actorId,
        operation,
        input.idempotencyKey,
        digest,
      );

    const current = await this.getForUpdate(input.workspaceId, input.angleId);
    if (!current || current.archived_at)
      throw new PlanningError("NOT_FOUND", "Angle not found.", 404);
    if (current.version !== input.expectedVersion)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Angle changed. Reload before archiving.",
        409,
      );
    await input.ensureAudienceActive(current.audience_id);
    const archived = await this.connection.query<PlanningAngleRow>(
      `UPDATE planning_angles SET archived_at=now(),version=version+1,updated_at=now()
       WHERE workspace_id=$1 AND id=$2 AND version=$3 AND archived_at IS NULL
       RETURNING id,workspace_id,audience_id,version,name,description,normalized_name,
         provenance,created_at,updated_at,archived_at`,
      [input.workspaceId, input.angleId, input.expectedVersion],
    );
    const row = archived.rows[0];
    if (!row)
      throw new PlanningError(
        "VERSION_CONFLICT",
        "Angle changed. Reload before archiving.",
        409,
      );
    await this.complete(
      input.workspaceId,
      input.actorId,
      operation,
      input.idempotencyKey,
      digest,
      row,
    );
    return row;
  }

  private async getForUpdate(
    workspaceId: string,
    angleId: string,
  ): Promise<PlanningAngleRow | null> {
    const result = await this.connection.query<PlanningAngleRow>(
      `SELECT id,workspace_id,audience_id,version,name,description,normalized_name,
        provenance,created_at,updated_at,archived_at
       FROM planning_angles WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [workspaceId, angleId],
    );
    return result.rows[0] ?? null;
  }

  private async assertNameAvailable(
    workspaceId: string,
    audienceId: string,
    normalizedName: string,
    exceptId?: string,
  ): Promise<void> {
    const result = await this.connection.query<{ id: string }>(
      `SELECT id FROM planning_angles
       WHERE workspace_id=$1 AND audience_id=$2 AND normalized_name=$3
         AND archived_at IS NULL AND ($4::uuid IS NULL OR id<>$4::uuid)
       LIMIT 1 FOR UPDATE`,
      [workspaceId, audienceId, normalizedName, exceptId ?? null],
    );
    if (result.rows[0])
      throw new PlanningError(
        "ANGLE_NAME_CONFLICT",
        "An active angle with this name already exists for the audience.",
        409,
      );
  }

  private async claim(
    workspaceId: string,
    actorId: string,
    operation: string,
    key: string,
    digest: string,
  ): Promise<boolean> {
    const result = await this.connection.query<{ id: string }>(
      `INSERT INTO planning_idempotency
        (workspace_id,actor_id,operation,key,input_hash,expires_at)
       VALUES($1,$2,$3,$4,$5,now()+interval '24 hours')
       ON CONFLICT(workspace_id,actor_id,operation,key) DO UPDATE
         SET input_hash=EXCLUDED.input_hash,result=NULL,created_at=now(),expires_at=EXCLUDED.expires_at
         WHERE planning_idempotency.expires_at<=now()
       RETURNING id`,
      [workspaceId, actorId, operation, key, digest],
    );
    return result.rows.length > 0;
  }

  private async replay<T>(
    workspaceId: string,
    actorId: string,
    operation: string,
    key: string,
    digest: string,
  ): Promise<T> {
    const result = await this.connection.query<{
      input_hash: string;
      result: unknown;
    }>(
      `SELECT input_hash,result FROM planning_idempotency
       WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4 AND expires_at>now()`,
      [workspaceId, actorId, operation, key],
    );
    const prior = result.rows[0];
    if (prior?.input_hash !== digest)
      throw new PlanningError(
        "IDEMPOTENCY_CONFLICT",
        "This angle key was already used for different values.",
        409,
      );
    if (prior.result !== null) return prior.result as T;
    throw new PlanningError(
      "VERSION_CONFLICT",
      "The earlier angle change is still being reconciled.",
      409,
    );
  }

  private async complete(
    workspaceId: string,
    actorId: string,
    operation: string,
    key: string,
    digest: string,
    result: unknown,
  ): Promise<void> {
    await this.connection.query(
      `UPDATE planning_idempotency SET result=$6::text::jsonb
       WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4 AND input_hash=$5`,
      [workspaceId, actorId, operation, key, digest, JSON.stringify(result)],
    );
    this.onMutationApplied?.();
  }
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
