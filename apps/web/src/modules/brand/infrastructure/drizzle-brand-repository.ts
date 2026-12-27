import { createHash } from "node:crypto";
import { Temporal } from "@js-temporal/polyfill";
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type {
  BrandContext,
  BrandRepository,
  Mutation,
} from "../application/brand-repository";
import { conflictError } from "../domain/errors";
import {
  type BrandProfile,
  createEmptyProfile,
  type Product,
  pronunciationFingerprint,
} from "../domain/model";
import {
  brandCommandReceipts,
  brandProducts,
  brandProfiles,
  brandPromotions,
  brandRules,
} from "./schema";

const schema = {
  brandCommandReceipts,
  brandProducts,
  brandProfiles,
  brandPromotions,
  brandRules,
};
export type BrandDatabase = PostgresJsDatabase<typeof schema>;
export type BrandDbTransaction = Parameters<
  Parameters<BrandDatabase["transaction"]>[0]
>[0];

export function createBrandDatabase(
  connectionString: string,
  options: { maxConnections?: number } = {},
): {
  db: BrandDatabase;
  close: () => Promise<void>;
  setSearchPath: (schemaName: string) => Promise<void>;
} {
  const client = postgres(connectionString, {
    max: options.maxConnections ?? 5,
    prepare: false,
  });
  return {
    db: drizzle(client, { schema }),
    close: () => client.end(),
    setSearchPath: async (schemaName) => {
      if (!/^[a-zA-Z][a-zA-Z0-9_]*$/u.test(schemaName))
        throw new TypeError("Invalid test schema name.");
      await client.unsafe(`SET search_path TO "${schemaName}"`);
    },
  };
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
    .join(",")}}`;
}

function payloadHash(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function decodeCommittedRevision(response: unknown): number | null {
  if (!response || typeof response !== "object" || Array.isArray(response))
    return null;
  const record = response as Record<string, unknown>;
  const legacyProfile = record.profile;
  const legacyRevision =
    legacyProfile && typeof legacyProfile === "object"
      ? (legacyProfile as Record<string, unknown>).revision
      : undefined;
  const revision =
    record.committedRevision ?? record.revision ?? legacyRevision;
  return typeof revision === "number" &&
    Number.isSafeInteger(revision) &&
    revision >= 0
    ? revision
    : null;
}

export class DrizzleBrandRepository implements BrandRepository {
  constructor(
    private readonly db: BrandDatabase,
    private readonly now = () => new Date(),
  ) {}

  async findPronunciationConfirmationReceipt(
    transaction: object,
    input: {
      workspaceId: string;
      actorId: string;
      idempotencyKey: string;
      expectedRevision: number;
    },
  ): Promise<{ committedRevision: number } | null> {
    const tx = transaction as BrandDbTransaction;
    const cutoff = new Date(this.now().getTime() - 24 * 60 * 60 * 1000);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${input.workspaceId}:${input.actorId}:${input.idempotencyKey}`}, 0))`,
    );
    const [receipt] = await tx
      .select()
      .from(brandCommandReceipts)
      .where(
        and(
          eq(brandCommandReceipts.workspaceId, input.workspaceId),
          eq(brandCommandReceipts.actorId, input.actorId),
          eq(brandCommandReceipts.key, input.idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    if (receipt.createdAt < cutoff) {
      await tx
        .delete(brandCommandReceipts)
        .where(
          and(
            eq(brandCommandReceipts.workspaceId, input.workspaceId),
            eq(brandCommandReceipts.actorId, input.actorId),
            eq(brandCommandReceipts.key, input.idempotencyKey),
            lt(brandCommandReceipts.createdAt, cutoff),
          ),
        );
      await tx
        .delete(brandCommandReceipts)
        .where(
          and(
            eq(brandCommandReceipts.workspaceId, input.workspaceId),
            lt(brandCommandReceipts.createdAt, cutoff),
          ),
        );
      return null;
    }
    if (
      !new Set(["pronunciation.confirm", "pronunciation.confirm.audio"]).has(
        receipt.operation,
      )
    ) {
      throw conflictError(
        "Idempotency key was already used with a different command.",
      );
    }
    const expectedHash = payloadHash({
      operation: receipt.operation,
      expectedRevision: input.expectedRevision,
      payload: {},
    });
    if (receipt.payloadHash !== expectedHash)
      throw conflictError(
        "Idempotency key was already used with a different command.",
      );
    const committedRevision = decodeCommittedRevision(receipt.response);
    if (committedRevision === null)
      throw conflictError("Pronunciation confirmation receipt is invalid.");
    return { committedRevision };
  }

  async getProfile(
    workspaceId: string,
    transaction?: object,
  ): Promise<BrandProfile> {
    if (transaction) {
      const tx = transaction as BrandDbTransaction;
      const [row] = await tx
        .select()
        .from(brandProfiles)
        .where(eq(brandProfiles.workspaceId, workspaceId))
        .limit(1);
      if (!row) return createEmptyProfile(workspaceId);
      return this.getProfileInTransaction(tx, workspaceId, row);
    }
    return this.db.transaction(
      async (tx) => {
        const [row] = await tx
          .select()
          .from(brandProfiles)
          .where(eq(brandProfiles.workspaceId, workspaceId))
          .limit(1);
        if (!row) return createEmptyProfile(workspaceId);
        return this.getProfileInTransaction(tx, workspaceId, row);
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async mutate<T>(command: Mutation<T>): Promise<{
    profile: BrandProfile;
    result: T;
    committedRevision: number;
    replayed: boolean;
  }> {
    if (command.transaction)
      return this.mutateInTransaction(
        command.transaction as BrandDbTransaction,
        command,
      );
    return this.db.transaction((tx) => this.mutateInTransaction(tx, command));
  }

  private async mutateInTransaction<T>(
    tx: BrandDbTransaction,
    command: Mutation<T>,
  ): Promise<{
    profile: BrandProfile;
    result: T;
    committedRevision: number;
    replayed: boolean;
  }> {
    // Advisory lock serializes receipt lookup and insert for the exact actor key.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${command.workspaceId}:${command.actorId}:${command.idempotencyKey}`}, 0))`,
    );
    const [receipt] = await tx
      .select()
      .from(brandCommandReceipts)
      .where(
        and(
          eq(brandCommandReceipts.workspaceId, command.workspaceId),
          eq(brandCommandReceipts.actorId, command.actorId),
          eq(brandCommandReceipts.key, command.idempotencyKey),
        ),
      )
      .limit(1);
    const hash = payloadHash({
      operation: command.operation,
      expectedRevision: command.expectedRevision,
      payload: command.payload,
    });
    if (
      receipt &&
      receipt.createdAt.getTime() >= this.now().getTime() - 24 * 60 * 60 * 1000
    ) {
      if (
        receipt.operation !== command.operation ||
        receipt.payloadHash !== hash
      )
        throw conflictError(
          "Idempotency key was already used with a different command.",
        );
      const saved = receipt.response as {
        result: T;
        // Receipts written before this contract change retained a historical
        // full profile. Read its revision only; never return it as live state.
        profile?: BrandProfile;
      };
      const committedRevision = decodeCommittedRevision(receipt.response);
      if (committedRevision === null)
        throw conflictError("Command receipt is invalid.");
      const profile = await this.getProfile(command.workspaceId, tx);
      return {
        profile,
        result: saved.result,
        committedRevision,
        replayed: true,
      };
    }
    if (receipt)
      await tx
        .delete(brandCommandReceipts)
        .where(eq(brandCommandReceipts.id, receipt.id));
    await tx
      .delete(brandCommandReceipts)
      .where(
        and(
          eq(brandCommandReceipts.workspaceId, command.workspaceId),
          lt(
            brandCommandReceipts.createdAt,
            new Date(this.now().getTime() - 24 * 60 * 60 * 1000),
          ),
        ),
      );

    await tx
      .insert(brandProfiles)
      .values({ workspaceId: command.workspaceId })
      .onConflictDoNothing();
    const [locked] = await tx
      .select()
      .from(brandProfiles)
      .where(eq(brandProfiles.workspaceId, command.workspaceId))
      .for("update")
      .limit(1);
    if (!locked) throw new Error("Brand profile bootstrap failed.");
    const current = await this.getProfileInTransaction(
      tx,
      command.workspaceId,
      locked,
    );
    if (current.revision !== command.expectedRevision)
      throw conflictError("Brand profile changed. Reload it before saving.");
    const output = command.execute(current);
    const next: BrandProfile = {
      ...output.profile,
      revision: current.revision + 1,
      updatedAt: this.now().toISOString(),
    };
    await tx
      .update(brandProfiles)
      .set({
        revision: next.revision,
        website: next.website,
        fields: next.fields,
        sellingMode: next.sellingMode,
        serviceDescription: next.serviceDescription,
        pronunciation: next.pronunciation,
        updatedAt: this.now(),
      })
      .where(eq(brandProfiles.id, locked.id));
    // Preserve unchanged rule rows and their creation evidence. Remove all
    // displaced ordinals before inserting the replacements under the same IDs.
    const changed = (rule: BrandProfile["rules"][number]) =>
      !current.rules.some(
        (existing) =>
          existing.id === rule.id &&
          existing.kind === rule.kind &&
          existing.text === rule.text &&
          existing.normalizedText === rule.normalizedText &&
          existing.ordinal === rule.ordinal,
      );
    const replacements = next.rules.filter(changed);
    const retained = new Set(
      next.rules.filter((rule) => !changed(rule)).map((rule) => rule.id),
    );
    const removed = current.rules
      .filter((rule) => !retained.has(rule.id))
      .map((rule) => rule.id);
    if (removed.length)
      await tx
        .delete(brandRules)
        .where(
          and(
            eq(brandRules.profileId, locked.id),
            inArray(brandRules.id, removed),
          ),
        );
    if (replacements.length)
      await tx.insert(brandRules).values(
        replacements.map((rule) => ({
          id: rule.id,
          workspaceId: command.workspaceId,
          profileId: locked.id,
          kind: rule.kind,
          text: rule.text,
          normalizedText: rule.normalizedText,
          ordinal: rule.ordinal,
        })),
      );
    if (next.promotion)
      await tx
        .insert(brandPromotions)
        .values({
          workspaceId: command.workspaceId,
          profileId: locked.id,
          text: next.promotion.text,
          lastDay: next.promotion.lastDay,
          updatedAt: this.now(),
        })
        .onConflictDoUpdate({
          target: brandPromotions.profileId,
          set: {
            text: next.promotion.text,
            lastDay: next.promotion.lastDay,
            updatedAt: this.now(),
          },
        });
    else
      await tx
        .delete(brandPromotions)
        .where(eq(brandPromotions.profileId, locked.id));
    await this.persistProducts(
      tx,
      command.workspaceId,
      locked.id,
      next.products,
    );
    const response = { revision: next.revision, result: output.result };
    await tx.insert(brandCommandReceipts).values({
      workspaceId: command.workspaceId,
      actorId: command.actorId,
      key: command.idempotencyKey,
      operation: command.operation,
      payloadHash: hash,
      response,
    });
    return {
      profile: next,
      result: output.result,
      committedRevision: response.revision,
      replayed: false,
    };
  }

  async listProducts(
    workspaceId: string,
    includeArchived = false,
  ): Promise<Product[]> {
    const profile = await this.getProfile(workspaceId);
    return includeArchived
      ? profile.products
      : profile.products.filter((item) => !item.archivedAt);
  }

  async readContext(
    workspaceId: string,
    timezone: string,
    transaction?: object,
  ): Promise<BrandContext> {
    const profile = await this.getProfile(workspaceId, transaction);
    const observedAt = this.now();
    // The inclusive last day ends at the start of the next local date,
    // even when a daylight-saving change makes the day shorter or longer.
    const expiresAt = profile.promotion?.lastDay
      ? Temporal.PlainDate.from(profile.promotion.lastDay)
          .add({ days: 1 })
          .toZonedDateTime(timezone).epochMilliseconds
      : null;
    const promotion =
      expiresAt !== null && observedAt.getTime() >= expiresAt
        ? null
        : profile.promotion;
    const pronunciation = profile.pronunciation;
    return {
      schemaVersion: 1,
      revision: profile.revision,
      observedAt: observedAt.toISOString(),
      promotionExpiresAt:
        promotion && expiresAt !== null
          ? new Date(expiresAt).toISOString()
          : null,
      timezone,
      timezoneSource: timezone === "UTC" ? "utc-fallback" : "workspace",
      fields: profile.fields,
      website: profile.website,
      rules: profile.rules,
      promotion,
      sellingMode: profile.sellingMode,
      serviceDescription:
        profile.sellingMode === "service" ? profile.serviceDescription : null,
      products:
        profile.sellingMode === "products"
          ? profile.products.filter((item) => !item.archivedAt)
          : [],
      pronunciation: {
        ...pronunciation,
        confirmed: Boolean(
          pronunciation.text &&
            pronunciation.confirmedFingerprint ===
              pronunciationFingerprint(
                pronunciation.text.value,
                pronunciation.audio,
              ) &&
            !pronunciation.audio,
        ),
      },
      media: [],
      mediaAvailable: false,
      mediaNextCursor: null,
    };
  }

  private async getProfileInTransaction(
    tx: BrandDbTransaction,
    workspaceId: string,
    row: typeof brandProfiles.$inferSelect,
  ): Promise<BrandProfile> {
    const [rules, promotions, products] = await Promise.all([
      tx
        .select()
        .from(brandRules)
        .where(
          and(
            eq(brandRules.workspaceId, workspaceId),
            eq(brandRules.profileId, row.id),
          ),
        )
        .orderBy(asc(brandRules.kind), asc(brandRules.ordinal)),
      tx
        .select()
        .from(brandPromotions)
        .where(
          and(
            eq(brandPromotions.workspaceId, workspaceId),
            eq(brandPromotions.profileId, row.id),
          ),
        )
        .limit(1),
      tx
        .select()
        .from(brandProducts)
        .where(
          and(
            eq(brandProducts.workspaceId, workspaceId),
            eq(brandProducts.profileId, row.id),
            isNull(brandProducts.archivedAt),
          ),
        )
        .orderBy(asc(brandProducts.createdAt)),
    ]);
    return {
      workspaceId,
      revision: row.revision,
      website: row.website as BrandProfile["website"],
      fields: row.fields as BrandProfile["fields"],
      sellingMode: row.sellingMode as BrandProfile["sellingMode"],
      serviceDescription:
        row.serviceDescription as BrandProfile["serviceDescription"],
      pronunciation: row.pronunciation as BrandProfile["pronunciation"],
      rules: rules.map((rule) => ({
        id: rule.id,
        kind: rule.kind as "do" | "dont",
        text: rule.text,
        normalizedText: rule.normalizedText,
        ordinal: rule.ordinal,
      })),
      promotion: promotions[0]
        ? { text: promotions[0].text, lastDay: promotions[0].lastDay }
        : null,
      products: products.map((item) => ({
        id: item.id,
        name: item.name,
        description: item.description,
        priceDisplay: item.priceDisplay,
        archivedAt: item.archivedAt?.toISOString() ?? null,
        revision: item.revision,
        createdAt: item.createdAt.toISOString(),
        updatedAt: item.updatedAt.toISOString(),
      })),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async persistProducts(
    tx: BrandDbTransaction,
    workspaceId: string,
    profileId: string,
    products: Product[],
  ) {
    for (const product of products)
      await tx
        .insert(brandProducts)
        .values({
          id: product.id,
          workspaceId,
          profileId,
          name: product.name,
          description: product.description,
          priceDisplay: product.priceDisplay,
          archivedAt: product.archivedAt ? new Date(product.archivedAt) : null,
          revision: product.revision,
          createdAt: new Date(product.createdAt),
          updatedAt: new Date(product.updatedAt),
        })
        .onConflictDoUpdate({
          target: brandProducts.id,
          set: {
            name: product.name,
            description: product.description,
            priceDisplay: product.priceDisplay,
            archivedAt: product.archivedAt
              ? new Date(product.archivedAt)
              : null,
            revision: product.revision,
            updatedAt: new Date(product.updatedAt),
          },
        });
  }
}
