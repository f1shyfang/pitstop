import { readFile } from "node:fs/promises";
/** Historical component fixtures need the new queryable table shapes. Extract
 * the actual canonical CREATE TABLE prefix, excluding all external FKs and
 * producer guards. These tests do not claim pilot/protocol acceptance; the
 * canonical native suite remains that authority. Fail closed if markers move. */
export async function applyPublishingPostComponentTables(db: {
  exec: (sql: string) => Promise<unknown>;
}) {
  const source = await readFile(
      new URL(
        "../../../../drizzle/0029_pilot_publishing_posts.sql",
        import.meta.url,
      ),
      "utf8",
    ),
    marker =
      "ALTER TABLE publishing_pilot_post_phases ADD CONSTRAINT publishing_post_phase_recovery_fk";
  if (source.split(marker).length !== 2)
    throw new Error("publication_component_ddl_boundary_changed");
  const prefix = source.slice(0, source.indexOf(marker));
  if (
    (prefix.match(/CREATE TABLE publishing_pilot_post_/gu) ?? []).length !==
      3 ||
    /CREATE FUNCTION|CREATE TRIGGER|FOREIGN KEY/iu.test(prefix)
  )
    throw new Error("publication_component_ddl_scope_changed");
  await db.exec(prefix.replaceAll("--> statement-breakpoint", ""));
}

/** Reuse the actual nullable canonical0033 snapshot column for historical
 * component schemas. No Instagram receipts or producer guards are installed;
 * these component tests do not claim V3 admission authority. */
export async function applyPublishingSnapshotComponentColumns(db: {
  exec: (sql: string) => Promise<unknown>;
}) {
  const canonical = await readFile(
    new URL(
      "../../../../drizzle/0033_instagram_publication_v3.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const statement =
    "ALTER TABLE publishing_placement_snapshots ADD COLUMN instagram_review_id uuid;";
  if (canonical.split(statement).length !== 2)
    throw new Error("publishing_snapshot_component_column_changed");
  await db.exec(statement);
  // Query shape only; canonical native tests own DCR admission and provenance.
  const dcr = await readFile(
    new URL(
      "../../../../drizzle/0049_generated_distribution_content_revision.sql",
      import.meta.url,
    ),
    "utf8",
  );
  for (const column of [
    'distribution_revision_id" uuid',
    'distribution_content_digest" text',
  ]) {
    const statement = `ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "${column};`;
    if (dcr.split(statement).length !== 2)
      throw new Error("publishing_dcr_component_column_changed");
    await db.exec(statement);
  }
}
