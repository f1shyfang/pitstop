import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { createMediaSetService } from "../../application/media-set-service";
import { createPersonaService } from "../../application/persona-service";
import {
  createPostgresMediaUploadRepository,
  type MediaSqlTx,
} from "./postgres-media-repository";
import { createPostgresMediaSetRepository } from "./postgres-media-set-repository";
import { createPostgresPersonaRepository } from "./postgres-persona-repository";

const migrationPath = fileURLToPath(
  new URL("../../../../../drizzle/0006_creative.sql", import.meta.url),
);

describe("workspace scoped media collections and persona base review", () => {
  it("persists ordered version snapshots, rejects stale writes, and requires verified workspace images for review", async () => {
    const database = new PGlite();
    try {
      await database.exec(await readFile(migrationPath, "utf8"));
      const transaction = async <T>(
        callback: (tx: MediaSqlTx) => Promise<T>,
      ) => {
        await database.exec("BEGIN");
        try {
          const result = await callback({
            async unsafe<R extends Record<string, unknown>>(
              query: string,
              values?: readonly unknown[],
            ) {
              const rows = await database.query<R>(
                query,
                values ? [...values] : undefined,
              );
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
      const [media1, media2] = [
        "00000000-0000-4000-8000-000000000011",
        "00000000-0000-4000-8000-000000000012",
      ];
      for (const [id, version] of [
        [media1, 4],
        [media2, 2],
      ] as const) {
        await database.query(
          `INSERT INTO creative_media (id,workspace_id,created_by,object_key,storage_version,reservation_id,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,expires_at,version)
           VALUES ($1,$2,$3,$4,'obj-v1','quota-1',$6,9,9,'image/png',repeat('a',64),100,100,'ready','complete','committed',now()+interval '1 hour',$5)`,
          [
            id,
            ws,
            actor,
            `private/${id}`,
            version,
            id === media1 ? "persona_base" : "library",
          ],
        );
      }

      const uploadId = "00000000-0000-4000-8000-000000000021";
      await transaction(async (tx) => {
        const uploads = createPostgresMediaUploadRepository(tx);
        await uploads.createIntent({
          workspaceId: ws,
          actorId: actor,
          uploadId,
          objectKey: "private/staged",
          context: "persona_base",
          declaredBytes: 100,
          reservationKey: `creative:upload:${uploadId}`,
          expiresAt: new Date(Date.now() + 60_000),
        });
        await uploads.markReserved({
          workspaceId: ws,
          uploadId,
          reservationId: "upload-reservation",
        });
        await uploads.markMultipartCreating({ workspaceId: ws, uploadId });
        await uploads.markUploadStaging({
          workspaceId: ws,
          uploadId,
          uploadTokenHash: "c".repeat(64),
          multipartUploadId: "multipart-1",
          partSize: 8_388_608,
          expectedParts: 1,
        });
      });
      expect(
        await transaction((tx) =>
          createPostgresMediaUploadRepository(tx).getStaging({
            workspaceId: otherWs,
            uploadId,
          }),
        ),
      ).toBeNull();
      await transaction(async (tx) => {
        const uploads = createPostgresMediaUploadRepository(tx);
        await tx.unsafe(
          `UPDATE creative_media SET recovery_lease_token=$3,recovery_lease_until=$4,recovery_fence=recovery_fence+1 WHERE workspace_id=$1 AND id=$2`,
          [
            ws,
            uploadId,
            "00000000-0000-4000-8000-000000000098",
            new Date(Date.now() + 60_000),
          ],
        );
        expect(
          await uploads.claimFinalize({
            workspaceId: ws,
            uploadId,
            uploadTokenHash: "c".repeat(64),
            leaseToken: "00000000-0000-4000-8000-000000000097",
            leaseUntil: new Date(Date.now() + 60_000),
          }),
        ).toBeNull();
        await tx.unsafe(
          `UPDATE creative_media SET recovery_lease_token=NULL,recovery_lease_until=NULL WHERE workspace_id=$1 AND id=$2`,
          [ws, uploadId],
        );
        const lease = await uploads.claimFinalize({
          workspaceId: ws,
          uploadId,
          uploadTokenHash: "c".repeat(64),
          leaseToken: "00000000-0000-4000-8000-000000000099",
          leaseUntil: new Date(Date.now() + 60_000),
        });
        expect(lease).toMatchObject({ fence: 2 });
        if (!lease) throw new Error("Expected finalize lease.");
        await uploads.recordVerified({
          workspaceId: ws,
          uploadId,
          byteSize: 100,
          mime: "image/png",
          checksumSha256: "b".repeat(64),
          width: 10,
          height: 10,
          storageVersion: "verified-version-1",
          lease,
        });
        await uploads.markReady({
          workspaceId: ws,
          uploadId,
          byteSize: 100,
          mime: "image/png",
          checksumSha256: "b".repeat(64),
          width: 10,
          height: 10,
          storageVersion: "verified-version-1",
          lease,
        });
      });
      expect(
        await transaction((tx) =>
          createPostgresMediaUploadRepository(tx).getStaging({
            workspaceId: ws,
            uploadId,
          }),
        ),
      ).toMatchObject({
        status: "ready",
        byteSize: 100,
        reservationId: "upload-reservation",
      });
      const {
        rows: [storageVersionRow],
      } = await database.query<{ storage_version: string }>(
        "SELECT storage_version FROM creative_media WHERE workspace_id = $1 AND id = $2",
        [ws, uploadId],
      );
      expect(storageVersionRow.storage_version).toBe("verified-version-1");
      // PostgreSQL orders these records within one millisecond. Rounding the
      // second row to a JS Date would skip the third row on the next page.
      await database.query(
        `UPDATE creative_media SET created_at = '2026-12-01 14:00:00.123100+00'::timestamptz
           + CASE id WHEN $2 THEN interval '200 microseconds'
                     WHEN $3 THEN interval '100 microseconds' ELSE interval '0' END
         WHERE workspace_id = $1`,
        [ws, uploadId, media2],
      );
      const pageOne = await transaction((tx) =>
        createPostgresMediaUploadRepository(tx).listReady({
          workspaceId: ws,
          limit: 2,
        }),
      );
      expect(pageOne).toHaveLength(2);
      const last = pageOne.at(-1)!;
      const pageTwo = await transaction((tx) =>
        createPostgresMediaUploadRepository(tx).listReady({
          workspaceId: ws,
          limit: 2,
          cursor: { createdAt: last.createdAt, id: last.id },
        }),
      );
      expect([...pageOne, ...pageTwo].map((item) => item.id)).toEqual([
        uploadId,
        media2,
        media1,
      ]);
      expect(
        [...pageOne, ...pageTwo].every(
          (item) => item.id !== uploadId || item.context === "persona_base",
        ),
      ).toBe(true);

      const set = await transaction((tx) =>
        createMediaSetService(createPostgresMediaSetRepository(tx)).create(
          { workspaceId: ws, actorId: actor },
          {
            name: "Campaign",
            mediaType: "image",
            members: [
              { mediaId: media2, mediaVersion: 2, position: 0 },
              { mediaId: media1, mediaVersion: 4, position: 1 },
            ],
          },
        ),
      );
      expect(set.members).toEqual([
        { mediaId: media2, mediaVersion: 2, position: 0 },
        { mediaId: media1, mediaVersion: 4, position: 1 },
      ]);
      await expect(
        transaction((tx) =>
          createMediaSetService(createPostgresMediaSetRepository(tx)).get(
            { workspaceId: otherWs },
            set.id,
          ),
        ),
      ).rejects.toMatchObject({ message: "Set not found." });
      const revised = await transaction((tx) =>
        createMediaSetService(
          createPostgresMediaSetRepository(tx),
        ).replaceMembers(
          { workspaceId: ws, actorId: actor },
          {
            setId: set.id,
            expectedVersion: 1,
            members: [{ mediaId: media1, mediaVersion: 4, position: 0 }],
            name: "Fall campaign",
          },
        ),
      );
      expect(revised.version).toBe(2);
      expect(revised.name).toBe("Fall campaign");
      await expect(
        transaction((tx) =>
          createMediaSetService(
            createPostgresMediaSetRepository(tx),
          ).replaceMembers(
            { workspaceId: ws, actorId: actor },
            {
              setId: set.id,
              expectedVersion: 1,
              members: [{ mediaId: media2, mediaVersion: 2, position: 0 }],
            },
          ),
        ),
      ).rejects.toMatchObject({ message: expect.stringContaining("changed") });

      const persona = await transaction((tx) =>
        createPersonaService(createPostgresPersonaRepository(tx)).create(
          { workspaceId: ws, actorId: actor },
          {
            name: "Studio host",
            attributes: { age: 28, gender: "Woman", source: "upload" },
          },
        ),
      );
      const confirmed = await transaction((tx) =>
        createPersonaService(createPostgresPersonaRepository(tx)).confirmBase(
          { workspaceId: ws, actorId: actor },
          {
            personaId: persona.id,
            expectedVersion: 1,
            mediaId: media1,
            mediaVersion: 4,
          },
        ),
      );
      expect(confirmed.baseMediaId).toBe(media1);
      expect(confirmed.baseReviewedAt).toBeTruthy();
      expect(confirmed.trainingStatus).toBe("draft");
      const changedTraits = await transaction((tx) =>
        createPersonaService(createPostgresPersonaRepository(tx)).update(
          { workspaceId: ws, actorId: actor },
          {
            personaId: persona.id,
            expectedVersion: 2,
            name: "Studio host",
            attributes: { age: 29, gender: "Woman", source: "upload" },
          },
        ),
      );
      expect(changedTraits.baseMediaId).toBe(media1);
      expect(changedTraits.baseReviewedAt).toBeNull();
      await expect(
        transaction((tx) =>
          createPersonaService(createPostgresPersonaRepository(tx)).confirmBase(
            { workspaceId: ws, actorId: actor },
            {
              personaId: persona.id,
              expectedVersion: 3,
              mediaId: media1,
              mediaVersion: 3,
            },
          ),
        ),
      ).rejects.toMatchObject({ message: expect.stringContaining("changed") });
      await expect(
        transaction((tx) =>
          createPersonaService(createPostgresPersonaRepository(tx)).get(
            { workspaceId: otherWs },
            persona.id,
          ),
        ),
      ).rejects.toMatchObject({ message: "Persona not found." });

      const reviewed = await transaction((tx) =>
        createPostgresPersonaRepository(tx).confirmBase({
          workspaceId: ws,
          actorId: actor,
          personaId: persona.id,
          expectedVersion: 3,
          mediaId: media1,
          mediaVersion: 4,
        }),
      );
      const {
        rows: [quote],
      } = await database.query<{ id: string }>(
        `INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,expires_at)
         VALUES ($1,$2,'persona_training','{}'::jsonb,repeat('c',64),now()+interval '1 hour') RETURNING id`,
        [ws, actor],
      );
      const trainingJobId = "00000000-0000-4000-8000-000000000230";
      await database.query(
        `INSERT INTO creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,provider_client_ref)
         VALUES ($1,$2,$3,$4,'persona_training','{}'::jsonb,repeat('d',64),'persona-test-idem','persona-test-request','creative:persona-test')`,
        [trainingJobId, ws, actor, quote.id],
      );
      const source = await transaction((tx) =>
        createPostgresPersonaRepository(tx).getTrainingSource({
          workspaceId: ws,
          personaId: persona.id,
          expectedVersion: reviewed.version,
          baseMediaId: media1,
          baseMediaVersion: 4,
        }),
      );
      expect(source).toMatchObject({
        persona: {
          id: persona.id,
          version: reviewed.version,
          baseMediaId: media1,
        },
        baseMedia: {
          id: media1,
          version: 4,
          objectKey: `private/${media1}`,
          storageVersion: "obj-v1",
        },
      });
      const started = await transaction((tx) =>
        createPostgresPersonaRepository(tx).markTrainingStarted({
          workspaceId: ws,
          personaId: persona.id,
          expectedVersion: reviewed.version,
          baseMediaId: media1,
          baseMediaVersion: 4,
          trainingJobId,
        }),
      );
      expect(started.version).toBe(reviewed.version + 1);
      const mediaRef = {
        objectKey: `creative/private/${ws}/objects/training-output`,
        objectVersion: "private-version-v1",
        checksumSha256: "e".repeat(64),
        byteSize: 4096,
        mime: "application/octet-stream",
      };
      const ready = await transaction((tx) =>
        createPostgresPersonaRepository(tx).markTrainingReady({
          workspaceId: ws,
          personaId: persona.id,
          expectedVersion: started.version,
          baseMediaId: media1,
          baseMediaVersion: 4,
          trainingJobId,
          artifact: {
            provider: "replicate",
            model: "training-model",
            destination: "private-destination",
            trainedVersionId: "trained-v1",
            sourceModelVersion: "source-v1",
            trainingPolicyVersion: "policy-v1",
            personaId: persona.id,
            personaVersion: reviewed.version,
            baseMediaId: media1,
            baseMediaVersion: 4,
            artifact: mediaRef,
            dataset: {
              ...mediaRef,
              objectKey: `creative/private/${ws}/objects/training-dataset`,
            },
          },
        }),
      );
      expect(ready.version).toBe(started.version + 1);
      const publicPersona = await transaction((tx) =>
        createPostgresPersonaRepository(tx).get({
          workspaceId: ws,
          personaId: persona.id,
        }),
      );
      expect(publicPersona).toMatchObject({
        trainingStatus: "ready",
        baseMediaId: media1,
      });
      expect(publicPersona).not.toHaveProperty("trainingJobId");
      expect(publicPersona).not.toHaveProperty("trainingArtifact");
      await expect(
        transaction((tx) =>
          createPostgresPersonaRepository(tx).markTrainingFailed({
            workspaceId: ws,
            personaId: persona.id,
            expectedVersion: started.version,
            baseMediaId: media1,
            baseMediaVersion: 4,
            trainingJobId,
            reasonCode: "provider_failed",
          }),
        ),
      ).rejects.toMatchObject({ message: expect.stringContaining("changed") });
    } finally {
      await database.close();
    }
  });
});
