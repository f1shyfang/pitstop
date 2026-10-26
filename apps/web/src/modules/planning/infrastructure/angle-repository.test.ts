import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { PlanningAngleRepository } from "./angle-repository";

describe("PlanningAngleRepository", () => {
  it("creates, edits, and archives manual angles with replayable receipts", async () => {
    const db = new PGlite();
    let applied = 0;
    try {
      await db.exec(
        await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
      );
      const workspaceId = "10000000-0000-4000-8000-000000000041";
      const actorId = "20000000-0000-4000-8000-000000000041";
      const audienceId = "30000000-0000-4000-8000-000000000041";
      const repository = new PlanningAngleRepository(
        {
          async query<T>(statement: string, parameters: readonly unknown[] = []) {
            const result = await db.query(statement, [...parameters]);
            return { rows: result.rows as T[], rowCount: result.affectedRows };
          },
        },
        () => {
          applied += 1;
        },
      );
      const ensureAudienceActive = async () => {};
      const created = await repository.create({
        workspaceId,
        actorId,
        audienceId,
        name: "  Cafe\u0301  ",
        description: "",
        normalizedName: "café",
        idempotencyKey: "40000000-0000-4000-8000-000000000041",
        ensureAudienceActive,
      });
      expect(created).toMatchObject({
        audience_id: audienceId,
        name: "  Cafe\u0301  ",
        description: "",
        normalized_name: "café",
        provenance: "manual",
        version: 1,
        archived_at: null,
      });
      expect(applied).toBe(1);

      const replay = await repository.create({
        workspaceId,
        actorId,
        audienceId,
        name: "  Cafe\u0301  ",
        description: "",
        normalizedName: "café",
        idempotencyKey: "40000000-0000-4000-8000-000000000041",
        ensureAudienceActive: async () => {
          throw new Error("A replay must not revalidate a mutable audience.");
        },
      });
      expect(JSON.parse(JSON.stringify(replay))).toEqual(
        JSON.parse(JSON.stringify(created)),
      );
      expect(applied).toBe(1);

      await db.exec("BEGIN");
      await expect(
        repository.create({
          workspaceId,
          actorId,
          audienceId,
          name: "Café",
          description: "duplicate",
          normalizedName: "café",
          idempotencyKey: "40000000-0000-4000-8000-000000000042",
          ensureAudienceActive,
        }),
      ).rejects.toMatchObject({ code: "ANGLE_NAME_CONFLICT" });
      await db.exec("ROLLBACK");

      const updated = await repository.update({
        workspaceId,
        actorId,
        angleId: created.id,
        expectedVersion: 1,
        name: "Brand voice",
        description: "Use the established product voice.",
        normalizedName: "brand voice",
        idempotencyKey: "50000000-0000-4000-8000-000000000041",
        ensureAudienceActive: async () => {},
      });
      expect(updated).toMatchObject({
        id: created.id,
        version: 2,
        name: "Brand voice",
        description: "Use the established product voice.",
      });
      const updateReplay = await repository.update({
        workspaceId,
        actorId,
        angleId: created.id,
        expectedVersion: 1,
        name: "Brand voice",
        description: "Use the established product voice.",
        normalizedName: "brand voice",
        idempotencyKey: "50000000-0000-4000-8000-000000000041",
        ensureAudienceActive: async () => {
          throw new Error("A replay must not revalidate a mutable audience.");
        },
      });
      expect(JSON.parse(JSON.stringify(updateReplay))).toEqual(
        JSON.parse(JSON.stringify(updated)),
      );
      expect(applied).toBe(2);

      const archived = await repository.archive({
        workspaceId,
        actorId,
        angleId: created.id,
        expectedVersion: 2,
        idempotencyKey: "60000000-0000-4000-8000-000000000041",
        ensureAudienceActive: async () => {},
      });
      expect(archived.archived_at).not.toBeNull();
      const archiveReplay = await repository.archive({
        workspaceId,
        actorId,
        angleId: created.id,
        expectedVersion: 2,
        idempotencyKey: "60000000-0000-4000-8000-000000000041",
        ensureAudienceActive: async () => {
          throw new Error("A replay must not revalidate a mutable audience.");
        },
      });
      expect(JSON.parse(JSON.stringify(archiveReplay))).toEqual(
        JSON.parse(JSON.stringify(archived)),
      );
      expect(applied).toBe(3);
    } finally {
      await db.close();
    }
  });
});
