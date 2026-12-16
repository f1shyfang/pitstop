import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { GenerationConflictError } from "../application/generation-jobs";
import type { CreativeTransaction } from "../domain/contracts";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";

const workspaceId = "90000000-0000-4000-8000-000000000001";
const actorId = "90000000-0000-4000-8000-000000000002";
const preparationId = "90000000-0000-4000-8000-000000000003";
const quoteId = "90000000-0000-4000-8000-000000000004";

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE creative_brand_preparations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
      idempotency_key varchar(200) NOT NULL, request_hash varchar(64) NOT NULL, operation varchar(40) NOT NULL,
      input_snapshot jsonb NOT NULL, input_hash varchar(64) NOT NULL, capability_version text NOT NULL,
      status varchar(16) NOT NULL, expires_at timestamptz NOT NULL, error_code varchar(80),
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(workspace_id,actor_id,idempotency_key)
    );
    CREATE TABLE creative_quotes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
      brand_preparation_id uuid, operation varchar(40) NOT NULL, input_snapshot jsonb NOT NULL,
      input_hash varchar(64) NOT NULL, capability_version text, billing_quote_id text, price jsonb,
      expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      generation_funding_protocol text, pilot_grant_id uuid,
      pilot_policy_version varchar(80), pilot_policy_hash varchar(64),
      UNIQUE(workspace_id,brand_preparation_id)
    );
  `);
  const tx: CreativeTransaction = {
    async unsafe<T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) {
      const result = await db.query(query, [...values]);
      return result.rows as T[];
    },
  };
  return {
    db,
    tx,
    repository: createPostgresGenerationRepository({
      ...tx,
      begin: async (run) => run(tx),
    }),
  };
}

describe("Creative durable Brand preparation repository", () => {
  it("persists one immutable preparation and finalizes the same snapshot into a replayable quote", async () => {
    const { db, tx, repository } = await fixture();
    try {
      const snapshot = {
        operation: "image",
        references: {
          brand: {
            schemaVersion: 2,
            workspaceId,
            knowledgeRevision: 4,
            contentHash: "a".repeat(64),
          },
        },
      };
      const requestHash = "b".repeat(64);
      const inputHash = "c".repeat(64);
      const initial = await repository.getOrCreateBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        idempotencyKey: "brand-prep-0001",
        requestHash,
        operation: "image",
        snapshot,
        inputHash,
        capabilityVersion: "cap-v1",
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      });
      expect(initial).toMatchObject({
        snapshot,
        inputHash,
        capabilityVersion: "cap-v1",
        status: "prepared",
      });
      const replay = await repository.findBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        idempotencyKey: "brand-prep-0001",
        requestHash,
      });
      expect(replay).toMatchObject({
        id: initial.id,
        snapshot,
        inputHash,
        status: "prepared",
      });
      await expect(
        repository.findBrandPreparation!({
          tx,
          workspaceId,
          actorId,
          idempotencyKey: "brand-prep-0001",
          requestHash: "d".repeat(64),
        }),
      ).rejects.toBeInstanceOf(GenerationConflictError);
      const quote = await repository.finalizeBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        preparationId: initial.id,
        requestHash,
        operation: "image",
        billingQuoteId: "billing-1",
        price: { cents: 75 },
        expiresAt: new Date("2099-02-01T00:00:00Z"),
      });
      if ("expired" in quote)
        throw new Error(
          "Expected the current preparation to finalize before expiry.",
        );
      const [persisted] = await tx.unsafe<{
        brand_preparation_id: string;
        input_snapshot: Record<string, unknown>;
        input_hash: string;
        billing_quote_id: string;
      }>(
        `SELECT brand_preparation_id,input_snapshot,input_hash,billing_quote_id FROM creative_quotes WHERE id=$1`,
        [quote.id],
      );
      expect(persisted).toEqual({
        brand_preparation_id: initial.id,
        input_snapshot: snapshot,
        input_hash: inputHash,
        billing_quote_id: "billing-1",
      });
      const finalizedReplay = await repository.findBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        idempotencyKey: "brand-prep-0001",
        requestHash,
      });
      expect(finalizedReplay).toMatchObject({
        status: "quoted",
        quote: { id: quote.id, price: { cents: 75 } },
      });
      const repeatedFinalize = await repository.finalizeBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        preparationId: initial.id,
        requestHash,
        operation: "image",
        billingQuoteId: "billing-1",
        price: { cents: 75 },
        expiresAt: new Date("2099-02-01T00:00:00Z"),
      });
      if ("expired" in repeatedFinalize)
        throw new Error("Expected replay to return the existing quote.");
      expect(repeatedFinalize.id).toBe(quote.id);
    } finally {
      await db.close();
    }
  });

  it("fails a preparation with a bounded error code and never creates a quote", async () => {
    const { db, tx, repository } = await fixture();
    try {
      const saved = await repository.getOrCreateBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        idempotencyKey: "brand-prep-0002",
        requestHash: "e".repeat(64),
        operation: "image",
        snapshot: { operation: "image" },
        inputHash: "f".repeat(64),
        capabilityVersion: "cap-v1",
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      });
      await repository.failBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        preparationId: saved.id,
        errorCode: "billing_quote_failed",
      });
      const failed = await repository.findBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        idempotencyKey: "brand-prep-0002",
        requestHash: "e".repeat(64),
      });
      expect(failed).toMatchObject({ status: "failed", quote: null });
      const rows = await tx.unsafe(`SELECT id FROM creative_quotes`);
      expect(rows).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it("commits an expired finalization marker so the caller can return a conflict after commit", async () => {
    const { db, tx, repository } = await fixture();
    try {
      const saved = await repository.getOrCreateBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        idempotencyKey: "brand-prep-expired",
        requestHash: "1".repeat(64),
        operation: "image",
        snapshot: { operation: "image" },
        inputHash: "2".repeat(64),
        capabilityVersion: "cap-v1",
        expiresAt: new Date("2000-01-01T00:00:00Z"),
      });
      const result = await repository.finalizeBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        preparationId: saved.id,
        requestHash: "1".repeat(64),
        operation: "image",
        billingQuoteId: "billing-expired",
        price: {},
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      });
      expect(result).toEqual({ expired: true });
      const state = await repository.findBrandPreparation!({
        tx,
        workspaceId,
        actorId,
        idempotencyKey: "brand-prep-expired",
        requestHash: "1".repeat(64),
      });
      expect(state?.status).toBe("expired");
    } finally {
      await db.close();
    }
  });
});
