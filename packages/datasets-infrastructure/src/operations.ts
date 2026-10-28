import { DatasetError, type Role } from "@repo/datasets";
import type { Row } from "./db";
import { bump, type DatasetService } from "./service";

export async function resolveDuplicate(
  s: DatasetService,
  user: string,
  id: string,
  input: {
    decision: "distinct" | "merge";
    canonicalPostId?: string;
    expectedLeftRevision: string;
    expectedRightRevision: string;
    reason: string;
  },
) {
  const [d] = await s.db.query("SELECT * FROM dataset_duplicates WHERE id=$1", [
    id,
  ]);
  if (!d)
    throw new DatasetError("NOT_FOUND", 404, "Duplicate candidate not found.");
  return s.scope(user, d.workspace_id as string, "reviewer", async (db) => {
    const rows = await db.query(
      "SELECT p.*,r.observed FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id WHERE p.id=ANY($1::uuid[]) AND p.deleted_at IS NULL ORDER BY p.id FOR UPDATE OF p",
      [[d.left_id, d.right_id]],
    );
    const left = rows.find((p) => p.id === d.left_id),
      right = rows.find((p) => p.id === d.right_id);
    if (
      !left ||
      !right ||
      left.current_revision_id !== input.expectedLeftRevision ||
      right.current_revision_id !== input.expectedRightRevision
    )
      throw new DatasetError(
        "REVISION_CONFLICT",
        409,
        "Compared posts changed. Reload both posts.",
      );
    if (left.canonical_id || right.canonical_id)
      throw new DatasetError(
        "ALREADY_MERGED",
        409,
        "Resolve against current canonical records.",
      );
    if (input.decision === "merge") {
      const target = input.canonicalPostId;
      if (target !== left.id && target !== right.id)
        throw new DatasetError(
          "INVALID_CANONICAL",
          422,
          "Canonical post must be one of the compared posts.",
        );
      const a = left.observed as Row,
        b = right.observed as Row;
      if (
        a.platform !== b.platform ||
        [a.postType, b.postType].some((t) => t === "quote" || t === "repost")
      )
        throw new DatasetError(
          "DISTINCT_POST_TYPES",
          422,
          "Quote/repost records cannot be merged automatically; mark distinct.",
        );
      const alias = target === left.id ? right.id : left.id;
      await db.query(
        "UPDATE dataset_posts SET canonical_id=$2,suspended=true WHERE id=$1",
        [alias, target],
      );
      await db.query(
        "UPDATE dataset_evidence SET post_id=$2 WHERE post_id=$1",
        [alias, target],
      );
      // New sources require deliberate review of canonical support/content.
      await db.query("UPDATE dataset_posts SET suspended=true WHERE id=$1", [
        target,
      ]);
      await db.query(
        "UPDATE dataset_duplicates SET state='merged' WHERE workspace_id=$1 AND (left_id=$2 OR right_id=$2)",
        [d.workspace_id, alias],
      );
    }
    await db.query("UPDATE dataset_duplicates SET state=$2 WHERE id=$1", [
      id,
      input.decision === "merge" ? "merged" : "distinct",
    ]);
    await s.audit(
      db,
      user,
      d.workspace_id as string,
      input.canonicalPostId ?? (d.left_id as string),
      null,
      `duplicate_${input.decision}`,
      input.reason,
    );
    await bump(db, d.workspace_id as string);
    return { id, state: input.decision };
  });
}
export async function updateMembership(
  s: DatasetService,
  user: string,
  workspace: string,
  target: string,
  input: { role: Role; enabled: boolean; expectedVersion: number },
) {
  return s.scope(user, workspace, "administrator", async (db) => {
    const [old] = await db.query(
      "SELECT * FROM dataset_memberships WHERE workspace_id=$1 AND user_id=$2",
      [workspace, target],
    );
    if (
      (old && old.version !== input.expectedVersion) ||
      (!old && input.expectedVersion !== 0)
    )
      throw new DatasetError("MEMBERSHIP_CONFLICT", 409, "Membership changed.");
    if (
      old?.role === "administrator" &&
      old.enabled &&
      (input.role !== "administrator" || !input.enabled)
    ) {
      const [count] = await db.query(
        "SELECT count(*) AS n FROM dataset_memberships WHERE workspace_id=$1 AND enabled AND role='administrator'",
        [workspace],
      );
      if (Number(count.n) <= 1)
        throw new DatasetError(
          "LAST_ADMIN",
          409,
          "A workspace must retain an enabled administrator.",
        );
    }
    await db.query(
      "INSERT INTO dataset_memberships(workspace_id,user_id,role,enabled) VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id,user_id) DO UPDATE SET role=excluded.role,enabled=excluded.enabled,version=dataset_memberships.version+1",
      [workspace, target, input.role, input.enabled],
    );
    await bump(db, workspace);
    return { userId: target, ...input };
  });
}
