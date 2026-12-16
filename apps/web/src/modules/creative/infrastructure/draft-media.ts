import {
  type CreateVariant,
  CreativeConflictError,
  type CreativeTransaction,
} from "../domain/contracts";
import { draftMediaType } from "../domain/format-input";
import { slideDraftImageMimeTypes } from "../domain/slideshow-draft";

type Kind = "image" | "video";

export async function checkDraftMedia(
  tx: CreativeTransaction,
  workspaceId: string,
  parent: { format_key: string; mode_key: string },
  { media = [], sets = [], slideComposition }: CreateVariant["input"],
) {
  if (!media.length && !sets.length) return;
  const required = draftMediaType(parent.format_key, parent.mode_key);
  const assets = new Map<string, { version: number; kind?: Kind }>();
  for (const item of media)
    assets.set(item.assetId, { version: item.version, kind: required });

  if (sets.length) {
    // Replacement and archive lock the parent set before changing members.
    // Keep those locks through variant insertion, then lock assets in ID order.
    const ids = sets.map((set) => set.setId);
    const rows = await tx.unsafe<{
      id: string;
      version: number;
      media_type: Kind;
    }>(
      `SELECT id,version,media_type FROM creative_sets
        WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND archived_at IS NULL
        ORDER BY id FOR SHARE`,
      [workspaceId, ids],
    );
    if (rows.length !== sets.length) throw new CreativeConflictError();
    const members = await tx.unsafe<{
      set_id: string;
      media_id: string;
      media_version: number;
    }>(
      `SELECT set_id,media_id,media_version FROM creative_set_members
        WHERE workspace_id=$1 AND set_id=ANY($2::uuid[])
        ORDER BY set_id,position,media_id`,
      [workspaceId, ids],
    );
    for (const selected of sets) {
      const row = rows.find((r) => r.id === selected.setId);
      if (
        !row ||
        Number(row.version) !== selected.version ||
        (required && row.media_type !== required)
      )
        throw new CreativeConflictError();
      const current = members.filter((member) => member.set_id === row.id);
      if (current.length !== selected.members.length)
        throw new CreativeConflictError();
      for (const [index, member] of selected.members.entries()) {
        const saved = current[index];
        if (
          saved.media_id !== member.assetId ||
          Number(saved.media_version) !== member.version
        )
          throw new CreativeConflictError();
        assets.set(member.assetId, {
          version: member.version,
          kind: row.media_type,
        });
      }
    }
  }

  const ready = await tx.unsafe<{ id: string; version: number; mime: string }>(
    `SELECT id,version,mime FROM creative_media
      WHERE workspace_id=$1 AND id=ANY($2::uuid[])
        AND status='ready' AND upload_state='complete' AND quota_state='committed'
      ORDER BY id FOR SHARE`,
    [workspaceId, [...assets.keys()]],
  );
  if (ready.length !== assets.size) throw new CreativeConflictError();
  for (const row of ready) {
    const ref = assets.get(row.id);
    if (
      !ref ||
      Number(row.version) !== ref.version ||
      (slideComposition &&
        !slideDraftImageMimeTypes.some((mime) => mime === row.mime)) ||
      (ref.kind && !row.mime?.startsWith(`${ref.kind}/`))
    )
      throw new CreativeConflictError();
  }
}
