import {
  AnnotationConflictError,
  type AnnotationRecord,
  type AnnotationRepository,
} from "../application/annotations";

type AnnotationRow = {
  revision_id: string;
  revision: number;
  caption: string;
  feedback: "good" | "not_for_us" | null;
  head_version: number;
  created_at: Date | string;
};

function mapRow(row: AnnotationRow): AnnotationRecord {
  return {
    revisionId: row.revision_id,
    revision: Number(row.revision),
    caption: row.caption,
    feedback: row.feedback,
    headVersion: Number(row.head_version),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export const postgresAnnotationRepository: AnnotationRepository = {
  async append(tx, { principal, variantId, snapshot }) {
    const [head] = await tx.unsafe<{
      version: number;
      revision_id: string;
      revision: number;
    }>(
      `SELECT h.version,h.revision_id,r.revision
         FROM creative_annotation_heads h
         JOIN creative_annotation_revisions r
           ON r.workspace_id=h.workspace_id AND r.variant_id=h.variant_id AND r.id=h.revision_id
        WHERE h.workspace_id=$1 AND h.variant_id=$2
        FOR UPDATE OF h`,
      [principal.workspaceId, variantId],
    );
    if (!head) throw new AnnotationConflictError();
    if (Number(head.version) !== snapshot.expectedVersion)
      throw new AnnotationConflictError();
    const revisionNumber = Number(head.revision) + 1;
    const [revision] = await tx.unsafe<{
      id: string;
      created_at: Date | string;
    }>(
      `INSERT INTO creative_annotation_revisions(workspace_id,variant_id,revision,caption,feedback,edited_by)
       SELECT $1,$2,$3,$4,$5,$6
        WHERE EXISTS (SELECT 1 FROM creative_variants WHERE workspace_id=$1 AND id=$2 AND lifecycle <> 'archived')
       RETURNING id,created_at`,
      [
        principal.workspaceId,
        variantId,
        revisionNumber,
        snapshot.caption,
        snapshot.feedback,
        principal.actorId,
      ],
    );
    if (!revision) throw new AnnotationConflictError();
    const [updated] = await tx.unsafe<{ version: number }>(
      `UPDATE creative_annotation_heads SET revision_id=$4,version=version+1,updated_at=now()
        WHERE workspace_id=$1 AND variant_id=$2 AND version=$3 RETURNING version`,
      [principal.workspaceId, variantId, snapshot.expectedVersion, revision.id],
    );
    if (!updated) throw new AnnotationConflictError();
    await tx.audit?.({
      action: "annotation.revised",
      targetType: "annotation",
      targetId: revision.id,
    });
    return {
      revisionId: revision.id,
      revision: revisionNumber,
      caption: snapshot.caption,
      feedback: snapshot.feedback,
      headVersion: Number(updated.version),
      createdAt: new Date(revision.created_at).toISOString(),
    };
  },

  async getExact(tx, input) {
    const [row] = await tx.unsafe<AnnotationRow>(
      `SELECT r.id AS revision_id,r.revision,r.caption,r.feedback,h.version AS head_version,r.created_at
         FROM creative_annotation_revisions r
         JOIN creative_variants v ON v.workspace_id=r.workspace_id AND v.id=r.variant_id
         JOIN creative_annotation_heads h ON h.workspace_id=r.workspace_id AND h.variant_id=r.variant_id
        WHERE r.workspace_id=$1 AND r.variant_id=$2 AND r.id=$3`,
      [input.workspaceId, input.variantId, input.revisionId],
    );
    return row ? mapRow(row) : null;
  },
};
