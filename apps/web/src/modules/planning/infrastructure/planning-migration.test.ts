import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

describe("Planning migration constraints in embedded PostgreSQL", () => {
  it("applies 0005 and preserves incomplete drafts on archive while rejecting incomplete review", async () => {
    const db = new PGlite();
    try {
      const migration = await readFile(
        `${process.cwd()}/drizzle/0005_planning.sql`,
        "utf8",
      );
      await db.exec(migration);
      const workspaceId = "10000000-0000-4000-8000-000000000001";
      const actorId = "20000000-0000-4000-8000-000000000001";
      const createdResult = await db.query<{ id: string }>(
        "INSERT INTO planning_campaigns(workspace_id,created_by) VALUES ($1,$2) RETURNING id",
        [workspaceId, actorId],
      );
      const created = createdResult.rows[0];
      expect(created).toBeDefined();
      if (!created) throw new Error("Campaign insert returned no row.");
      await db.query(
        "UPDATE planning_campaigns SET state='archived',archived_at=now() WHERE workspace_id=$1 AND id=$2",
        [workspaceId, created.id],
      );
      const archived = await db.query(
        "SELECT audience_id,objective_text,state FROM planning_campaigns WHERE workspace_id=$1 AND id=$2",
        [workspaceId, created.id],
      );
      expect(archived.rows[0]).toMatchObject({
        audience_id: null,
        objective_text: null,
        state: "archived",
      });
      await expect(
        db.query(
          "UPDATE planning_campaigns SET state='review' WHERE workspace_id=$1 AND id=$2",
          [workspaceId, created.id],
        ),
      ).rejects.toThrow(/planning_campaigns_review_completeness/u);
      const foreignWorkspaceRead = await db.query(
        "SELECT * FROM planning_campaigns WHERE workspace_id=$1 AND id=$2",
        ["10000000-0000-4000-8000-000000000002", created.id],
      );
      expect(foreignWorkspaceRead.rows).toHaveLength(0);
      await expect(
        db.query(
          "INSERT INTO planning_campaign_angles(workspace_id,campaign_id,angle_id,position) VALUES ($1,$2,$3,0)",
          [
            "10000000-0000-4000-8000-000000000002",
            created.id,
            "30000000-0000-4000-8000-000000000001",
          ],
        ),
      ).rejects.toThrow(/foreign key/u);
    } finally {
      await db.close();
    }
  });

  it("uses canonical UTF-8 JSON bytes for the exact 32 KiB boundary", async () => {
    const db = new PGlite();
    try {
      const migration = await readFile(
        `${process.cwd()}/drizzle/0005_planning.sql`,
        "utf8",
      );
      await db.exec(migration);
      const exact = await db.query<{ bytes: number }>(
        "SELECT octet_length(planning_canonical_jsonb(to_jsonb(repeat('a',32766)))) AS bytes",
      );
      const over = await db.query<{ bytes: number }>(
        "SELECT octet_length(planning_canonical_jsonb(to_jsonb(repeat('a',32767)))) AS bytes",
      );
      const unicode = await db.query<{ bytes: number }>(
        "SELECT octet_length(planning_canonical_jsonb(to_jsonb(repeat('é',16383)))) AS bytes",
      );
      expect(exact.rows[0]?.bytes).toBe(32768);
      expect(over.rows[0]?.bytes).toBe(32769);
      expect(unicode.rows[0]?.bytes).toBe(32768);
    } finally {
      await db.close();
    }
  });
});
