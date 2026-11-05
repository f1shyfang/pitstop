import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql as drizzleSql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as identitySchema from "@/lib/db/schema";
import { BrandService } from "@/modules/brand/application/brand-service";
import { DrizzleBrandRepository } from "@/modules/brand/infrastructure/drizzle-brand-repository";
import { brandMediaLinks } from "@/modules/brand/infrastructure/media-schema";
import {
  brandCommandReceipts,
  brandProducts,
  brandProfiles,
  brandPromotions,
  brandRules,
} from "@/modules/brand/infrastructure/schema";
import {
  installBrandCompositionForTests,
  resetBrandCompositionForTests,
} from "@/modules/brand/presentation/runtime";
import {
  createGenerationService,
  GenerationConflictError,
  GenerationUnavailableError,
} from "../application/generation-jobs";
import type { CreativeTransaction } from "../domain/contracts";
import { createPostgresGenerationAccess } from "./generation-access";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";
import { providerBrandContext } from "./providers/brand-context";

const workspaceId = "70000000-0000-4000-8000-000000000001";
const actorId = "70000000-0000-4000-8000-000000000002";
const migrationNames = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0003_brand.sql",
  "0005_planning.sql",
  "0006_creative.sql",
  "0013_brand_demo_refresh_admission.sql",
];
const claimFenceFixturePath = new URL(
  "./creative-claim-fence-test.sql",
  import.meta.url,
);
const database = new PGlite();
let appDb: AppDb;

async function migrate(name: string) {
  await database.exec(
    await readFile(
      new URL(`../../../../drizzle/${name}`, import.meta.url),
      "utf8",
    ),
  );
}

function queryFor(
  tx: AppTx,
  statement: string,
  values: readonly unknown[] = [],
) {
  const fragments = statement.split(/(\$\d+)/g).map((part) => {
    const match = /^\$(\d+)$/.exec(part);
    return match
      ? drizzleSql`${values[Number(match[1]) - 1]}`
      : drizzleSql.raw(part);
  });
  return tx.execute(drizzleSql.join(fragments, drizzleSql.empty()));
}

function iterableRows(rawTx: AppTx): AppTx {
  return new Proxy(rawTx, {
    get(target, property) {
      if (property === "execute")
        return async (statement: Parameters<AppTx["execute"]>[0]) => {
          const result = (await target.execute(statement)) as unknown as
            | { rows?: unknown[] }
            | unknown[];
          return Array.isArray(result) ? result : (result.rows ?? []);
        };
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function creativeTx(
  tx: AppTx,
  context: {
    workspaceId: string;
    actor: { userId: string };
    role: "owner" | "member";
  },
): CreativeTransaction {
  return {
    appTx: tx,
    workspaceContext: context as never,
    async unsafe<T extends Record<string, unknown>>(
      statement: string,
      values: readonly unknown[] = [],
    ) {
      const result = (await queryFor(tx, statement, values)) as unknown as
        | { rows?: T[] }
        | T[];
      return (Array.isArray(result) ? result : (result.rows ?? [])) as T[];
    },
  };
}

async function runInSnapshot<T>(
  run: (tx: CreativeTransaction) => Promise<T>,
): Promise<T> {
  return appDb.transaction(
    async (rawTx) => {
      const tx = iterableRows(rawTx as AppTx);
      await tx.execute(
        drizzleSql.raw("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"),
      );
      const context = {
        workspaceId,
        actor: { userId: actorId },
        role: "owner" as const,
      };
      return run(creativeTx(tx, context));
    },
    { isolationLevel: "repeatable read" },
  );
}

describe("Creative durable preparation with real Brand capture (PGlite)", () => {
  beforeAll(async () => {
    for (const migration of migrationNames) await migrate(migration);
    await database.exec(await readFile(claimFenceFixturePath, "utf8"));
    appDb = drizzle(database, { schema: identitySchema }) as unknown as AppDb;
    const brandDb = drizzle(database, {
      schema: {
        brandCommandReceipts,
        brandProducts,
        brandProfiles,
        brandPromotions,
        brandRules,
        brandMediaLinks,
      },
    });
    installBrandCompositionForTests({
      service: new BrandService(new DrizzleBrandRepository(brandDb as never)),
    } as never);
    await database.query(
      "INSERT INTO users (id,clerk_user_id,email) VALUES ($1,'creative-brand-user','creative-brand@example.test')",
      [actorId],
    );
    await database.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ($1,'Brand workspace',$2)",
        [workspaceId, actorId],
      );
      await tx.query(
        "INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)",
        [workspaceId, actorId],
      );
    });
  });
  afterAll(async () => {
    resetBrandCompositionForTests();
    await database.close();
  });

  it("rolls back real capture with durable prep, then freezes same-key content and uses a new revision on a new key", async () => {
    const repository = createPostgresGenerationRepository({} as never);
    const access = createPostgresGenerationAccess({} as never);
    const billingQuote = {
      quoteId: "billing-quote",
      price: { cents: 1 },
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    };
    const quoteBilling = vi
      .fn()
      .mockRejectedValueOnce(new Error("lost billing response"))
      .mockResolvedValueOnce(billingQuote);
    const billing = { quote: quoteBilling } as never;
    const service = createGenerationService({
      repository,
      access,
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing,
    });
    const request = (version: string) => ({
      operation: "image" as const,
      formatKey: "ai",
      modeKey: "ai:image" as const,
      model: "image-v1",
      prompt: "Make an image",
      options: {},
      brandRef: { id: workspaceId, version },
      briefRef: undefined,
      inspiration: [],
      media: [],
      sets: [],
    });
    await expect(
      runInSnapshot(async (tx) => {
        const prepared = await service.prepareQuote({
          tx,
          workspaceId,
          actorId,
          request: request("0"),
          idempotencyKey: "creative-brand-rollback",
        });
        expect(prepared.snapshot.references).toMatchObject({
          brand: {
            schemaVersion: 2,
            knowledgeRevision: 0,
            media: { completeness: "complete", assets: [] },
          },
        });
        throw new Error("rollback intentionally");
      }),
    ).rejects.toThrow("rollback intentionally");
    const rolledBack = await database.query(
      "SELECT id FROM creative_brand_preparations WHERE workspace_id=$1",
      [workspaceId],
    );
    expect(rolledBack.rows).toEqual([]);

    await database.query(
      `INSERT INTO brand_profiles (workspace_id,revision,fields) VALUES ($1,1,$2::jsonb)`,
      [
        workspaceId,
        JSON.stringify({
          name: { value: "Acme", provenance: { source: "user", actorId } },
        }),
      ],
    );
    const old = await runInSnapshot((tx) =>
      service.prepareQuote({
        tx,
        workspaceId,
        actorId,
        request: request("1"),
        idempotencyKey: "creative-brand-key-001",
      }),
    );
    expect(old.snapshot.references).toMatchObject({
      brand: {
        knowledgeRevision: 1,
        facts: { fields: { name: { value: "Acme" } } },
      },
    });
    const oldProviderContext = providerBrandContext(
      (old.snapshot.references as Record<string, unknown>).brand,
    );
    expect(oldProviderContext?.facts).toContainEqual({
      key: "name",
      value: "Acme",
      source: "user",
    });
    await expect(
      runInSnapshot((tx) => service.issueQuote(old, tx)),
    ).rejects.toThrow("lost billing response");
    const retry = await runInSnapshot((tx) =>
      service.prepareQuote({
        tx,
        workspaceId,
        actorId,
        request: request("1"),
        idempotencyKey: "creative-brand-key-001",
      }),
    );
    expect(retry.snapshot).toEqual(old.snapshot);
    const issued = await runInSnapshot((tx) => service.issueQuote(retry, tx));
    expect(quoteBilling).toHaveBeenCalledTimes(2);
    expect(quoteBilling.mock.calls.map(([call]) => call)).toEqual([
      expect.objectContaining({
        inputHash: old.inputHash,
        idempotencyKey: `creative-brand-preparation:${old.preparationId}`,
      }),
      expect.objectContaining({
        inputHash: old.inputHash,
        idempotencyKey: `creative-brand-preparation:${old.preparationId}`,
      }),
    ]);

    await database.query(
      "UPDATE brand_profiles SET revision=2,fields=$2::jsonb WHERE workspace_id=$1",
      [
        workspaceId,
        JSON.stringify({
          name: { value: "New name", provenance: { source: "user", actorId } },
        }),
      ],
    );
    const savedQuote = await runInSnapshot((tx) =>
      service.persistQuote(tx, issued),
    );
    expect(savedQuote.inputHash).toBe(retry.inputHash);
    const replay = await runInSnapshot((tx) =>
      service.prepareQuote({
        tx,
        workspaceId,
        actorId,
        request: request("1"),
        idempotencyKey: "creative-brand-key-001",
      }),
    );
    expect(replay.snapshot).toEqual(old.snapshot);
    const fresh = await runInSnapshot((tx) =>
      service.prepareQuote({
        tx,
        workspaceId,
        actorId,
        request: request("2"),
        idempotencyKey: "creative-brand-key-002",
      }),
    );
    expect(fresh.snapshot.references).toMatchObject({
      brand: {
        knowledgeRevision: 2,
        facts: { fields: { name: { value: "New name" } } },
      },
    });
    expect(
      providerBrandContext(
        (fresh.snapshot.references as Record<string, unknown>).brand,
      )?.facts,
    ).toContainEqual({ key: "name", value: "New name", source: "user" });
    expect(fresh.inputHash).not.toBe(old.inputHash);
    expect(oldProviderContext?.facts).toContainEqual({
      key: "name",
      value: "Acme",
      source: "user",
    });
    await expect(
      runInSnapshot((tx) =>
        service.prepareQuote({
          tx,
          workspaceId,
          actorId,
          request: request("1"),
          idempotencyKey: "creative-brand-stale-003",
        }),
      ),
    ).rejects.toBeInstanceOf(GenerationConflictError);

    const assetId = "70000000-0000-4000-8000-000000000004";
    await database.query(
      `INSERT INTO creative_media (id,workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,multipart_state,expires_at)
       VALUES ($1,$2,$3,'brand-reference/object','v1','product_image',123,123,'image/jpeg',repeat('d',64),20,20,'ready','complete','committed','complete',now()+interval '1 day')`,
      [assetId, workspaceId, actorId],
    );
    await database.query(
      "UPDATE brand_profiles SET revision=3 WHERE workspace_id=$1",
      [workspaceId],
    );
    await database.query(
      `INSERT INTO brand_media_links (workspace_id,profile_id,asset_id,asset_version,usage,ordinal)
       SELECT $1,id,$2,'1','general_photo',0 FROM brand_profiles WHERE workspace_id=$1`,
      [workspaceId, assetId],
    );
    await expect(
      runInSnapshot((tx) =>
        service.prepareQuote({
          tx,
          workspaceId,
          actorId,
          request: request("3"),
          idempotencyKey: "creative-brand-media-blocked",
        }),
      ),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(quoteBilling).toHaveBeenCalledTimes(2);
    const mediaPrep = await database.query(
      "SELECT id FROM creative_brand_preparations WHERE idempotency_key='creative-brand-media-blocked'",
    );
    expect(mediaPrep.rows).toEqual([]);
  });

  it("rechecks membership before finalizing an externally quoted preparation", async () => {
    await database.query(
      "DELETE FROM brand_media_links WHERE workspace_id=$1",
      [workspaceId],
    );
    await database.query(
      "UPDATE brand_profiles SET revision=4 WHERE workspace_id=$1",
      [workspaceId],
    );
    const repository = createPostgresGenerationRepository({} as never);
    const service = createGenerationService({
      repository,
      access: createPostgresGenerationAccess({} as never),
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: vi.fn(async () => ({
          quoteId: "billing-before-revoke",
          price: {},
          expiresAt: new Date("2099-01-01T00:00:00Z"),
        })),
      } as never,
    });
    const request = {
      operation: "image" as const,
      formatKey: "ai",
      modeKey: "ai:image" as const,
      model: "image-v1",
      prompt: "Create image",
      options: {},
      brandRef: { id: workspaceId, version: "4" },
      inspiration: [],
      media: [],
      sets: [],
    };
    const prepared = await runInSnapshot((tx) =>
      service.prepareQuote({
        tx,
        workspaceId,
        actorId,
        request,
        idempotencyKey: "creative-brand-revoke-01",
      }),
    );
    const issued = await runInSnapshot((tx) =>
      service.issueQuote(prepared, tx),
    );
    const before = await database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM creative_quotes WHERE workspace_id=$1",
      [workspaceId],
    );
    const formerOwner = actorId;
    const newOwner = "70000000-0000-4000-8000-000000000003";
    await database.query(
      "INSERT INTO users (id,clerk_user_id,email) VALUES ($1,'creative-brand-new-owner','new-owner@example.test')",
      [newOwner],
    );
    await database.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)",
        [workspaceId, newOwner],
      );
      await tx.query(
        "UPDATE identity_workspaces SET owner_user_id=$2 WHERE id=$1",
        [workspaceId, newOwner],
      );
      await tx.query(
        "DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2",
        [workspaceId, formerOwner],
      );
    });
    try {
      await expect(
        runInSnapshot(async (tx) => {
          await requireWorkspaceInTransaction(
            tx.appTx!,
            { userId: actorId } as never,
            workspaceId,
            "member",
          );
          return service.persistQuote(tx, issued);
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const after = await database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM creative_quotes WHERE workspace_id=$1",
        [workspaceId],
      );
      expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
      const pending = await database.query<{ status: string }>(
        "SELECT status FROM creative_brand_preparations WHERE id=$1",
        [prepared.preparationId],
      );
      expect(pending.rows[0]?.status).toBe("prepared");
    } finally {
      await database.transaction(async (tx) => {
        await tx.query(
          "INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)",
          [workspaceId, formerOwner],
        );
        await tx.query(
          "UPDATE identity_workspaces SET owner_user_id=$2 WHERE id=$1",
          [workspaceId, formerOwner],
        );
        await tx.query(
          "DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2",
          [workspaceId, newOwner],
        );
      });
    }
  });
});
