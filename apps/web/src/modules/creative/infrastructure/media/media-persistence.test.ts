import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { createMediaSetService } from "../../application/media-set-service";
import { createPersonaService } from "../../application/persona-service";
import { createPostgresMediaSetRepository } from "./postgres-media-set-repository";
import { createPostgresPersonaRepository } from "./postgres-persona-repository";
import { createPostgresMediaUploadRepository, type MediaSqlTx } from "./postgres-media-repository";

const migrationPath = fileURLToPath(new URL("../../../../../drizzle/0006_creative.sql", import.meta.url));

describe("workspace scoped media collections and persona base review", () => {
  it("persists ordered version snapshots, rejects stale writes, and requires verified workspace images for review", async () => {
    const database = new PGlite();
    try {
      await database.exec(await readFile(migrationPath, "utf8"));
      const transaction = async <T>(callback: (tx: MediaSqlTx) => Promise<T>) => {
        await database.exec("BEGIN");
        try {
          const result = await callback({
            async unsafe<R extends Record<string, unknown>>(query: string, values?: readonly unknown[]) {
              const rows = await database.query<R>(query, values ? [...values] : undefined);
              return rows.rows;
            },
          });
          await database.exec("COMMIT");
          return result;
        } catch (error) {
          await database.exec("ROLLBACK");
          throw error;
        }
      };
      const ws = "00000000-0000-4000-8000-000000000001";
      const otherWs = "00000000-0000-4000-8000-000000000002";
      const actor = "00000000-0000-4000-8000-000000000003";
      const [media1, media2] = ["00000000-0000-4000-8000-000000000011", "00000000-0000-4000-8000-000000000012"];
      for (const [id, version] of [[media1, 4], [media2, 2]] as const) {
        await database.query(
          `INSERT INTO creative_media (id,workspace_id,created_by,object_key,storage_version,reservation_id,context,declared_bytes,byte_size,mime,checksum_sha256,status,expires_at,version)
           VALUES ($1,$2,$3,$4,'obj-v1','quota-1','library',9,9,'image/png',repeat('a',64),'ready',now()+interval '1 hour',$5)`,
          [id, ws, actor, `private/${id}`, version],
        );
      }

      const uploadId = "00000000-0000-4000-8000-000000000021";
      await transaction(async (tx) => createPostgresMediaUploadRepository(tx).createStaging({ workspaceId: ws, actorId: actor, uploadId, objectKey: "private/staged", context: "persona_base", declaredBytes: 100, reservationId: "upload-reservation", expiresAt: new Date(Date.now() + 60_000) }));
      expect(await transaction((tx) => createPostgresMediaUploadRepository(tx).getStaging({ workspaceId: otherWs, uploadId }))).toBeNull();
      await transaction(async (tx) => {
        const uploads = createPostgresMediaUploadRepository(tx);
        expect(await uploads.claimFinalize({ workspaceId: ws, uploadId })).toBe(true);
        await uploads.markReady({ workspaceId: ws, uploadId, byteSize: 100, mime: "image/png", checksumSha256: "b".repeat(64), width: 10, height: 10, storageVersion: "verified-version-1" });
      });
      expect(await transaction((tx) => createPostgresMediaUploadRepository(tx).getStaging({ workspaceId: ws, uploadId }))).toMatchObject({ status: "ready", byteSize: 100, reservationId: "upload-reservation" });
      const { rows: [storageVersionRow] } = await database.query<{ storage_version: string }>(
        "SELECT storage_version FROM creative_media WHERE workspace_id = $1 AND id = $2",
        [ws, uploadId],
      );
      expect(storageVersionRow.storage_version).toBe("verified-version-1");
      const pageOne = await transaction((tx) => createPostgresMediaUploadRepository(tx).listReady({ workspaceId: ws, limit: 2 }));
      expect(pageOne).toHaveLength(2);
      const last = pageOne.at(-1)!;
      const pageTwo = await transaction((tx) => createPostgresMediaUploadRepository(tx).listReady({ workspaceId: ws, limit: 2, cursor: { createdAt: last.createdAt, id: last.id } }));
      expect(pageTwo).toHaveLength(1);
      expect([...pageOne, ...pageTwo].every((item) => item.id !== uploadId || item.context === "persona_base")).toBe(true);

      const set = await transaction((tx) => createMediaSetService(createPostgresMediaSetRepository(tx)).create({ workspaceId: ws, actorId: actor }, { name: "Campaign", mediaType: "image", members: [{ mediaId: media2, mediaVersion: 2, position: 0 }, { mediaId: media1, mediaVersion: 4, position: 1 }] }));
      expect(set.members).toEqual([
        { mediaId: media2, mediaVersion: 2, position: 0 },
        { mediaId: media1, mediaVersion: 4, position: 1 },
      ]);
      await expect(transaction((tx) => createMediaSetService(createPostgresMediaSetRepository(tx)).get({ workspaceId: otherWs }, set.id))).rejects.toMatchObject({ message: "Set not found." });
      const revised = await transaction((tx) => createMediaSetService(createPostgresMediaSetRepository(tx)).replaceMembers({ workspaceId: ws, actorId: actor }, { setId: set.id, expectedVersion: 1, members: [{ mediaId: media1, mediaVersion: 4, position: 0 }], name: "Fall campaign" }));
      expect(revised.version).toBe(2);
      expect(revised.name).toBe("Fall campaign");
      await expect(transaction((tx) => createMediaSetService(createPostgresMediaSetRepository(tx)).replaceMembers({ workspaceId: ws, actorId: actor }, { setId: set.id, expectedVersion: 1, members: [{ mediaId: media2, mediaVersion: 2, position: 0 }] }))).rejects.toMatchObject({ message: expect.stringContaining("changed") });

      const persona = await transaction((tx) => createPersonaService(createPostgresPersonaRepository(tx)).create({ workspaceId: ws, actorId: actor }, { name: "Studio host", attributes: { age: 28, gender: "Woman", source: "upload" } }));
      const confirmed = await transaction((tx) => createPersonaService(createPostgresPersonaRepository(tx)).confirmBase({ workspaceId: ws, actorId: actor }, { personaId: persona.id, expectedVersion: 1, mediaId: media1, mediaVersion: 4 }));
      expect(confirmed.baseMediaId).toBe(media1);
      expect(confirmed.baseReviewedAt).toBeTruthy();
      expect(confirmed.trainingStatus).toBe("draft");
      const changedTraits = await transaction((tx) => createPersonaService(createPostgresPersonaRepository(tx)).update({ workspaceId: ws, actorId: actor }, { personaId: persona.id, expectedVersion: 2, name: "Studio host", attributes: { age: 29, gender: "Woman", source: "upload" } }));
      expect(changedTraits.baseMediaId).toBe(media1);
      expect(changedTraits.baseReviewedAt).toBeNull();
      await expect(transaction((tx) => createPersonaService(createPostgresPersonaRepository(tx)).confirmBase({ workspaceId: ws, actorId: actor }, { personaId: persona.id, expectedVersion: 3, mediaId: media1, mediaVersion: 3 }))).rejects.toMatchObject({ message: expect.stringContaining("changed") });
      await expect(transaction((tx) => createPersonaService(createPostgresPersonaRepository(tx)).get({ workspaceId: otherWs }, persona.id))).rejects.toMatchObject({ message: "Persona not found." });
    } finally {
      await database.close();
    }
  });
});
