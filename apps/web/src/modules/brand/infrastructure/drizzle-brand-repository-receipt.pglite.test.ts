import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { identityMemberships, identityWorkspaces } from "@/lib/db/schema";
import { BrandService } from "../application/brand-service";
import type { BrandDatabase } from "./drizzle-brand-repository";
import { DrizzleBrandRepository } from "./drizzle-brand-repository";
import {
  brandCommandReceipts,
  brandProducts,
  brandProfiles,
  brandPromotions,
  brandRules,
} from "./schema";

const migrationPaths = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0003_brand.sql",
].map((name) =>
  fileURLToPath(new URL(`../../../../drizzle/${name}`, import.meta.url)),
);
const brandMigrationPath = fileURLToPath(
  new URL("../../../../drizzle/0003_brand.sql", import.meta.url),
);
const workspaceId = "00000000-0000-4000-8000-000000000201";
const actorA = "00000000-0000-4000-8000-000000000202";
const actorB = "00000000-0000-4000-8000-000000000203";

function receiptPayloadHash(operation: string, expectedRevision: number) {
  const canonical = JSON.stringify({
    expectedRevision,
    operation,
    payload: {},
  });
  return createHash("sha256").update(canonical).digest("hex");
}

async function setup() {
  const database = new PGlite();
  for (const path of migrationPaths.slice(0, 3))
    await database.exec(await readFile(path, "utf8"));
  await database.query(
    "INSERT INTO users (id,email) VALUES ($1,'receipt-a@example.test'),($2,'receipt-b@example.test')",
    [actorA, actorB],
  );
  await database.exec("BEGIN");
  await database.query(
    "INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ($1,'Receipt test',$2)",
    [workspaceId, actorA],
  );
  await database.query(
    "INSERT INTO identity_memberships (id,workspace_id,user_id) VALUES ($1,$3,$2),($4,$3,$5)",
    [
      "00000000-0000-4000-8000-000000000204",
      actorA,
      workspaceId,
      "00000000-0000-4000-8000-000000000205",
      actorB,
    ],
  );
  await database.exec("COMMIT");
  await database.exec(await readFile(brandMigrationPath, "utf8"));

  const db = drizzle(database, {
    schema: {
      brandCommandReceipts,
      brandProducts,
      brandProfiles,
      brandPromotions,
      brandRules,
    },
  }) as unknown as BrandDatabase;
  const repository = new DrizzleBrandRepository(db);
  const service = new BrandService(repository);
  return { database, db, repository, service };
}

async function authorizedMutation<T>(
  db: BrandDatabase,
  actorId: string,
  operation: (transaction: object) => Promise<T>,
): Promise<T> {
  return db.transaction(async (transaction) => {
    const [workspace] = await transaction
      .select({ id: identityWorkspaces.id })
      .from(identityWorkspaces)
      .where(eq(identityWorkspaces.id, workspaceId))
      .for("update");
    if (!workspace) throw new Error("Workspace is unavailable.");
    const [membership] = await transaction
      .select({ id: identityMemberships.id })
      .from(identityMemberships)
      .where(
        and(
          eq(identityMemberships.workspaceId, workspaceId),
          eq(identityMemberships.userId, actorId),
        ),
      )
      .limit(1);
    if (!membership) throw new Error("Workspace membership is unavailable.");
    return operation(transaction);
  });
}

describe("Stored promotions at the workspace date boundary", () => {
  it("keeps the exact offer through the final millisecond, then expires context without changing the saved revision", async () => {
    const { database, db, service } = await setup();
    try {
      const promotion = {
        text: "2 for 1 — code: SAVE  NOW",
        lastDay: "2026-03-08",
      };
      const saved = await authorizedMutation(db, actorA, (transaction) =>
        service.putPromotion({
          workspaceId,
          actorId: actorA,
          idempotencyKey: crypto.randomUUID(),
          expectedRevision: 0,
          transaction,
          promotion,
        }),
      );
      for (const [zone, midnight] of [
        [undefined, "2026-03-09T00:00:00.000Z"],
        ["Invalid/Zone", "2026-03-09T00:00:00.000Z"],
        ["America/New_York", "2026-03-09T04:00:00.000Z"],
        ["Asia/Kathmandu", "2026-03-08T18:15:00.000Z"],
      ] as const) {
        let instant = Date.parse(midnight) - 1;
        const clock = () => new Date(instant++);
        const reader = new BrandService(new DrizzleBrandRepository(db, clock));
        const active = await reader.readContext(workspaceId, zone);
        expect(active.promotion).toEqual(promotion);
        expect(active.observedAt).toBe(
          new Date(Date.parse(midnight) - 1).toISOString(),
        );
        expect(active.promotionExpiresAt).toBe(midnight);
        expect(active.timezoneSource).toBe(
          !zone || zone === "Invalid/Zone" ? "utc-fallback" : "workspace",
        );
        const expired = await reader.readContext(workspaceId, zone);
        expect(expired.observedAt).toBe(midnight);
        expect(expired.promotion).toBeNull();
        expect(expired.revision).toBe(saved.profile.revision);
      }
      expect((await service.getProfile(workspaceId)).promotion).toEqual(
        promotion,
      );
      await authorizedMutation(db, actorA, (transaction) =>
        service.clearPromotion({
          workspaceId,
          actorId: actorA,
          idempotencyKey: crypto.randomUUID(),
          expectedRevision: saved.profile.revision,
          transaction,
        }),
      );
      expect((await service.getProfile(workspaceId)).promotion).toBeNull();
      expect((await service.readContext(workspaceId)).promotion).toBeNull();
    } finally {
      await database.close();
    }
  });
});

describe("Brand command receipts against PGlite", () => {
  it("replays stable command data with the current profile after another member edits", async () => {
    const { database, db, service } = await setup();
    try {
      const key = crypto.randomUUID();
      const firstInput = {
        workspaceId,
        actorId: actorA,
        idempotencyKey: key,
        expectedRevision: 0,
        product: { name: "Saved product", description: "First facts" },
      };
      const first = await authorizedMutation(db, actorA, (transaction) =>
        service.submitProduct({ ...firstInput, transaction }),
      );
      const second = await authorizedMutation(db, actorB, (transaction) =>
        service.patchProfile({
          workspaceId,
          actorId: actorB,
          idempotencyKey: crypto.randomUUID(),
          expectedRevision: 1,
          patch: { country: "New Zealand" },
          transaction,
        }),
      );
      const receiptsBefore = await database.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM brand_command_receipts WHERE workspace_id=$1",
        [workspaceId],
      );
      const replay = await authorizedMutation(db, actorA, (transaction) =>
        service.submitProduct({ ...firstInput, transaction }),
      );
      const receiptsAfter = await database.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM brand_command_receipts WHERE workspace_id=$1",
        [workspaceId],
      );

      expect(replay).toMatchObject({
        replayed: true,
        committedRevision: first.committedRevision,
        result: { id: first.result.id },
        profile: {
          revision: second.profile.revision,
          fields: { country: { value: "New Zealand" } },
        },
      });
      expect(replay.profile.products.map(({ id }) => id)).toEqual([
        first.result.id,
      ]);
      expect(receiptsAfter.rows[0]?.count).toBe(receiptsBefore.rows[0]?.count);
    } finally {
      await database.close();
    }
  });

  it("reads legacy profile receipts as committed metadata and returns current facts", async () => {
    const { database, db, service } = await setup();
    try {
      const key = crypto.randomUUID();
      const firstInput = {
        workspaceId,
        actorId: actorA,
        idempotencyKey: key,
        expectedRevision: 0,
        product: { name: "Legacy receipt product", description: "Old facts" },
      };
      const first = await authorizedMutation(db, actorA, (transaction) =>
        service.submitProduct({ ...firstInput, transaction }),
      );
      await database.query(
        "UPDATE brand_command_receipts SET response=$1::jsonb WHERE workspace_id=$2 AND actor_id=$3 AND idempotency_key=$4",
        [
          JSON.stringify({ profile: first.profile, result: first.result }),
          workspaceId,
          actorA,
          key,
        ],
      );
      const second = await authorizedMutation(db, actorB, (transaction) =>
        service.patchProfile({
          workspaceId,
          actorId: actorB,
          idempotencyKey: crypto.randomUUID(),
          expectedRevision: 1,
          patch: { name: "Current brand" },
          transaction,
        }),
      );
      const replay = await authorizedMutation(db, actorA, (transaction) =>
        service.submitProduct({ ...firstInput, transaction }),
      );

      expect(replay).toMatchObject({
        replayed: true,
        committedRevision: first.committedRevision,
        result: { id: first.result.id },
        profile: {
          revision: second.profile.revision,
          fields: { name: { value: "Current brand" } },
        },
      });
    } finally {
      await database.close();
    }
  });

  it("retains the existing 24-hour receipt replay window", async () => {
    const { database, db, service } = await setup();
    try {
      const input = {
        workspaceId,
        actorId: actorA,
        idempotencyKey: crypto.randomUUID(),
        expectedRevision: 0,
        patch: { name: "Receipt window" },
      };
      const first = await authorizedMutation(db, actorA, (transaction) =>
        service.patchProfile({ ...input, transaction }),
      );
      await database.query(
        "UPDATE brand_command_receipts SET created_at=now()-interval '25 hours' WHERE workspace_id=$1 AND actor_id=$2 AND idempotency_key=$3",
        [workspaceId, actorA, input.idempotencyKey],
      );
      const afterExpiry = await authorizedMutation(db, actorA, (transaction) =>
        service.patchProfile({
          ...input,
          expectedRevision: first.committedRevision,
          transaction,
        }),
      );

      expect(afterExpiry.replayed).toBe(false);
      expect(afterExpiry.committedRevision).toBe(first.committedRevision + 1);
    } finally {
      await database.close();
    }
  });

  it("decodes legacy Brand and media pronunciation receipts to their committed revisions", async () => {
    const { database, db, repository } = await setup();
    try {
      const textKey = crypto.randomUUID();
      const audioKey = crypto.randomUUID();
      const textRevision = 3;
      const audioRevision = 11;
      await database.query(
        `INSERT INTO brand_command_receipts (workspace_id, actor_id, idempotency_key, operation, payload_hash, response)
         VALUES ($1,$2,$3,'pronunciation.confirm',$4,$5::jsonb),
                ($1,$2,$6,'pronunciation.confirm.audio',$7,$8::jsonb)`,
        [
          workspaceId,
          actorA,
          textKey,
          receiptPayloadHash("pronunciation.confirm", textRevision),
          JSON.stringify({ profile: { revision: 4 }, result: null }),
          audioKey,
          receiptPayloadHash("pronunciation.confirm.audio", audioRevision),
          JSON.stringify({ revision: 12, result: null }),
        ],
      );
      const textReceipt = await authorizedMutation(db, actorA, (transaction) =>
        repository.findPronunciationConfirmationReceipt(transaction, {
          workspaceId,
          actorId: actorA,
          idempotencyKey: textKey,
          expectedRevision: textRevision,
        }),
      );
      const audioReceipt = await authorizedMutation(db, actorA, (transaction) =>
        repository.findPronunciationConfirmationReceipt(transaction, {
          workspaceId,
          actorId: actorA,
          idempotencyKey: audioKey,
          expectedRevision: audioRevision,
        }),
      );

      expect(textReceipt).toEqual({ committedRevision: 4 });
      expect(audioReceipt).toEqual({ committedRevision: 12 });
    } finally {
      await database.close();
    }
  });
});
