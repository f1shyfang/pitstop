import type { ScriptRepository, ScriptRevision } from "../application/scripts";
import { ScriptConflictError } from "../application/scripts";

type ScriptRow = {
  id: string;
  revision: number;
  creative_id: string;
  language: string;
  body: { text?: string; writingLanguage?: ScriptRevision["writingLanguage"] };
  created_at: Date | string;
};
function map(row: ScriptRow): ScriptRevision {
  return {
    id: row.id,
    revision: Number(row.revision),
    creativeId: row.creative_id,
    language: row.language,
    ...(row.body.writingLanguage
      ? { writingLanguage: row.body.writingLanguage }
      : {}),
    body: String(row.body.text ?? ""),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export const postgresScriptRepository: ScriptRepository = {
  async append(tx, { principal, creativeId, value }) {
    const [creative] = await tx.unsafe<{ version: number }>(
      `SELECT version FROM creative_creatives WHERE workspace_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE`,
      [principal.workspaceId, creativeId],
    );
    if (!creative || Number(creative.version) !== value.expectedCreativeVersion)
      throw new ScriptConflictError();
    const [row] = await tx.unsafe<ScriptRow>(
      `INSERT INTO creative_scripts(workspace_id,creative_id,revision,language,body,created_by)
       SELECT $1,$2,COALESCE(MAX(revision),0)+1,$3,$4::jsonb,$5
         FROM creative_scripts WHERE workspace_id=$1 AND creative_id=$2
       RETURNING id,revision,creative_id,language,body,created_at`,
      [
        principal.workspaceId,
        creativeId,
        value.writingLanguage.code,
        JSON.stringify({
          text: value.body,
          writingLanguage: value.writingLanguage,
        }),
        principal.actorId,
      ],
    );
    const updated = await tx.unsafe(
      `UPDATE creative_creatives SET version=version+1,updated_by=$4,updated_at=now()
        WHERE workspace_id=$1 AND id=$2 AND version=$3 RETURNING id`,
      [
        principal.workspaceId,
        creativeId,
        value.expectedCreativeVersion,
        principal.actorId,
      ],
    );
    if (!updated.length) throw new ScriptConflictError();
    await tx.audit?.({
      action: "script.revised",
      targetType: "script",
      targetId: row.id,
    });
    return map(row);
  },

  async getExact(tx, input) {
    const [row] = await tx.unsafe<ScriptRow>(
      `SELECT id,revision,creative_id,language,body,created_at FROM creative_scripts
        WHERE workspace_id=$1 AND creative_id=$2 AND id=$3`,
      [input.workspaceId, input.creativeId, input.scriptId],
    );
    return row ? map(row) : null;
  },
};
