import { createHash } from "node:crypto";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { conflictError, notFoundError } from "../domain/errors";
import type { BrandMediaLink, BrandMediaUsage } from "../domain/media";
import type { BrandProfile, Product } from "../domain/model";
import { brandMediaLinks } from "./media-schema";
import { brandCommandReceipts, brandProducts, brandProfiles } from "./schema";

const schema = {
  brandProfiles,
  brandProducts,
  brandCommandReceipts,
  brandMediaLinks,
};
type MediaDatabase = PostgresJsDatabase<typeof schema>;
export type MediaTransaction = Parameters<
  Parameters<MediaDatabase["transaction"]>[0]
>[0];

export type MediaMutationContext = {
  workspaceId: string;
  actorId: string;
  idempotencyKey: string;
  expectedRevision: number;
  operation: string;
  payload: unknown;
};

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

function toLink(row: typeof brandMediaLinks.$inferSelect): BrandMediaLink {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    profileId: row.profileId,
    assetId: row.assetId,
    assetVersion: row.assetVersion,
    usage: row.usage as BrandMediaUsage,
    productId: row.productId,
    ordinal: row.ordinal,
    createdAt: row.createdAt.toISOString(),
  };
}

export class DrizzleBrandMediaRepository {
  constructor(private readonly now = () => new Date()) {}

  /** Collection-scoped mutation read. The extra row detects stale/corrupt over-limit data. */
  async listCollectionState(
    transaction: object,
    workspaceId: string,
    profileId: string,
    usage: BrandMediaUsage,
    productId: string | null,
    limit: number,
  ): Promise<{ items: BrandMediaLink[]; hasMore: boolean }> {
    const tx = transaction as MediaTransaction;
    const rows = await tx
      .select()
      .from(brandMediaLinks)
      .where(
        and(
          eq(brandMediaLinks.workspaceId, workspaceId),
          eq(brandMediaLinks.profileId, profileId),
          eq(brandMediaLinks.usage, usage),
          productId
            ? eq(brandMediaLinks.productId, productId)
            : isNull(brandMediaLinks.productId),
        ),
      )
      .orderBy(asc(brandMediaLinks.ordinal), asc(brandMediaLinks.id))
      .limit(limit + 1);
    return {
      items: rows.slice(0, limit).map(toLink),
      hasMore: rows.length > limit,
    };
  }

  /** Keyset page query: bounds rows returned by PostgreSQL before any Creative call. */
  async listPageState(
    workspaceId: string,
    transaction: object,
    input: {
      limit: number;
      usage?: BrandMediaUsage;
      productId?: string | null;
      afterId?: string;
    },
  ): Promise<{
    profileId: string | null;
    revision: number;
    items: BrandMediaLink[];
    hasMore: boolean;
  }> {
    const tx = transaction as MediaTransaction;
    const [profile] = await tx
      .select({ id: brandProfiles.id, revision: brandProfiles.revision })
      .from(brandProfiles)
      .where(eq(brandProfiles.workspaceId, workspaceId))
      .limit(1);
    if (!profile)
      return { profileId: null, revision: 0, items: [], hasMore: false };

    const activeProducts = tx
      .select({ id: brandProducts.id })
      .from(brandProducts)
      .where(
        and(
          eq(brandProducts.workspaceId, workspaceId),
          eq(brandProducts.profileId, profile.id),
          isNull(brandProducts.archivedAt),
        ),
      );
    const baseConditions = [
      eq(brandMediaLinks.workspaceId, workspaceId),
      eq(brandMediaLinks.profileId, profile.id),
      or(
        isNull(brandMediaLinks.productId),
        inArray(brandMediaLinks.productId, activeProducts),
      )!,
      ...(input.usage ? [eq(brandMediaLinks.usage, input.usage)] : []),
      ...(input.productId === undefined
        ? []
        : input.productId === null
          ? [isNull(brandMediaLinks.productId)]
          : [eq(brandMediaLinks.productId, input.productId)]),
    ];
    let afterCondition: SQL | undefined;
    if (input.afterId) {
      const [cursor] = await tx
        .select()
        .from(brandMediaLinks)
        .where(and(...baseConditions, eq(brandMediaLinks.id, input.afterId)))
        .limit(1);
      if (!cursor)
        throw conflictError(
          "Media cursor does not belong to this workspace collection.",
        );
      const nilProduct = "00000000-0000-0000-0000-000000000000";
      afterCondition = sql`(${brandMediaLinks.usage}, coalesce(${brandMediaLinks.productId}, ${nilProduct}::uuid), ${brandMediaLinks.ordinal}, ${brandMediaLinks.id}) > (${cursor.usage}, coalesce(${cursor.productId}::uuid, ${nilProduct}::uuid), ${cursor.ordinal}, ${cursor.id}::uuid)`;
    }
    const nilProduct = "00000000-0000-0000-0000-000000000000";
    const rows = await tx
      .select()
      .from(brandMediaLinks)
      .where(
        and(...baseConditions, ...(afterCondition ? [afterCondition] : [])),
      )
      .orderBy(
        asc(brandMediaLinks.usage),
        asc(sql`coalesce(${brandMediaLinks.productId}, ${nilProduct}::uuid)`),
        asc(brandMediaLinks.ordinal),
        asc(brandMediaLinks.id),
      )
      .limit(input.limit + 1);
    return {
      profileId: profile.id,
      revision: profile.revision,
      items: rows.slice(0, input.limit).map(toLink),
      hasMore: rows.length > input.limit,
    };
  }

  /** Reads only one active product's bounded ordered photo collection for main-image fallback. */
  async productImagesForMain(
    transaction: object,
    workspaceId: string,
    profileId: string,
    productId: string,
    limit: number,
  ): Promise<BrandMediaLink[]> {
    const tx = transaction as MediaTransaction;
    const activeProducts = tx
      .select({ id: brandProducts.id })
      .from(brandProducts)
      .where(
        and(
          eq(brandProducts.workspaceId, workspaceId),
          eq(brandProducts.profileId, profileId),
          eq(brandProducts.id, productId),
          isNull(brandProducts.archivedAt),
        ),
      );
    const rows = await tx
      .select()
      .from(brandMediaLinks)
      .where(
        and(
          eq(brandMediaLinks.workspaceId, workspaceId),
          eq(brandMediaLinks.profileId, profileId),
          eq(brandMediaLinks.usage, "product_image"),
          eq(brandMediaLinks.productId, productId),
          inArray(brandMediaLinks.productId, activeProducts),
        ),
      )
      .orderBy(asc(brandMediaLinks.ordinal), asc(brandMediaLinks.id))
      .limit(limit);
    return rows.map(toLink);
  }

  async mutate<T>(
    transaction: object,
    command: MediaMutationContext,
    apply: (tx: MediaTransaction, profileId: string) => Promise<T>,
  ): Promise<{ revision: number; result: T; replayed: boolean }> {
    const tx = transaction as MediaTransaction;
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
      const response = receipt.response as { revision: number; result: T };
      return { ...response, replayed: true };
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
    const [profile] = await tx
      .select()
      .from(brandProfiles)
      .where(eq(brandProfiles.workspaceId, command.workspaceId))
      .for("update")
      .limit(1);
    if (!profile) throw new Error("Brand profile bootstrap failed.");
    if (profile.workspaceId !== command.workspaceId) throw notFoundError();
    if (profile.revision !== command.expectedRevision)
      throw conflictError(
        "Brand profile changed. Reload it before saving media.",
      );

    const result = await apply(tx, profile.id);
    const revision = profile.revision + 1;
    await tx
      .update(brandProfiles)
      .set({ revision, updatedAt: this.now() })
      .where(
        and(
          eq(brandProfiles.workspaceId, command.workspaceId),
          eq(brandProfiles.id, profile.id),
        ),
      );
    const response = { revision, result };
    await tx.insert(brandCommandReceipts).values({
      workspaceId: command.workspaceId,
      actorId: command.actorId,
      key: command.idempotencyKey,
      operation: command.operation,
      payloadHash: hash,
      response,
    });
    return { ...response, replayed: false };
  }

  async activeProduct(
    tx: object,
    workspaceId: string,
    profileId: string,
    productId: string,
  ): Promise<boolean> {
    const [product] = await (tx as MediaTransaction)
      .select({ id: brandProducts.id })
      .from(brandProducts)
      .where(
        and(
          eq(brandProducts.workspaceId, workspaceId),
          eq(brandProducts.profileId, profileId),
          eq(brandProducts.id, productId),
          isNull(brandProducts.archivedAt),
        ),
      )
      .limit(1);
    return Boolean(product);
  }

  /** Counts under the profile row lock held by mutate; this makes the 24-product
   * cap safe for concurrent submissions in different sessions. */
  async countActiveProducts(
    tx: object,
    workspaceId: string,
    profileId: string,
  ): Promise<number> {
    const rows = await (tx as MediaTransaction)
      .select({ id: brandProducts.id })
      .from(brandProducts)
      .where(
        and(
          eq(brandProducts.workspaceId, workspaceId),
          eq(brandProducts.profileId, profileId),
          isNull(brandProducts.archivedAt),
        ),
      );
    return rows.length;
  }

  async insertProduct(
    tx: object,
    workspaceId: string,
    profileId: string,
    product: Product,
  ): Promise<void> {
    await (tx as MediaTransaction).insert(brandProducts).values({
      id: product.id,
      workspaceId,
      profileId,
      name: product.name,
      description: product.description,
      priceDisplay: product.priceDisplay,
      archivedAt: null,
      revision: product.revision,
      createdAt: new Date(product.createdAt),
      updatedAt: new Date(product.updatedAt),
    });
  }

  async productExists(
    tx: object,
    workspaceId: string,
    profileId: string,
    productId: string,
  ): Promise<boolean> {
    const [product] = await (tx as MediaTransaction)
      .select({ id: brandProducts.id })
      .from(brandProducts)
      .where(
        and(
          eq(brandProducts.workspaceId, workspaceId),
          eq(brandProducts.profileId, profileId),
          eq(brandProducts.id, productId),
        ),
      )
      .limit(1);
    return Boolean(product);
  }

  async nextOrdinal(
    tx: object,
    workspaceId: string,
    profileId: string,
    usage: BrandMediaUsage,
    productId: string | null,
  ): Promise<number> {
    const [last] = await (tx as MediaTransaction)
      .select({ ordinal: brandMediaLinks.ordinal })
      .from(brandMediaLinks)
      .where(
        and(
          eq(brandMediaLinks.workspaceId, workspaceId),
          eq(brandMediaLinks.profileId, profileId),
          eq(brandMediaLinks.usage, usage),
          productId
            ? eq(brandMediaLinks.productId, productId)
            : isNull(brandMediaLinks.productId),
        ),
      )
      .orderBy(sql`${brandMediaLinks.ordinal} desc`)
      .limit(1);
    if (last?.ordinal === 2_147_483_647)
      throw conflictError(
        "Media collection ordinals are exhausted. Reorder before attaching or classifying more assets.",
      );
    return last ? last.ordinal + 1 : 0;
  }

  async insertLink(
    tx: object,
    input: Omit<BrandMediaLink, "id" | "createdAt" | "ordinal"> & {
      ordinal?: number;
      id?: string;
    },
  ): Promise<BrandMediaLink> {
    const [row] = await (tx as MediaTransaction)
      .insert(brandMediaLinks)
      .values({
        id: input.id,
        workspaceId: input.workspaceId,
        profileId: input.profileId,
        assetId: input.assetId,
        assetVersion: input.assetVersion,
        usage: input.usage,
        productId: input.productId,
        ordinal:
          input.ordinal ??
          (await this.nextOrdinal(
            tx,
            input.workspaceId,
            input.profileId,
            input.usage,
            input.productId,
          )),
      })
      .returning();
    return toLink(row!);
  }

  async replaceLinkAsset(
    tx: object,
    link: BrandMediaLink,
    input: { assetId: string; assetVersion: string },
  ): Promise<BrandMediaLink> {
    if (link.usage !== "demo" || !link.productId)
      throw conflictError("Only a product demo link can be replaced here.");
    const [row] = await (tx as MediaTransaction)
      .update(brandMediaLinks)
      .set(input)
      .where(
        and(
          eq(brandMediaLinks.id, link.id),
          eq(brandMediaLinks.workspaceId, link.workspaceId),
          eq(brandMediaLinks.profileId, link.profileId),
          eq(brandMediaLinks.usage, "demo"),
          eq(brandMediaLinks.productId, link.productId),
        ),
      )
      .returning();
    if (!row) throw notFoundError();
    return toLink(row);
  }

  async deleteLink(tx: object, link: BrandMediaLink): Promise<boolean> {
    const rows = await (tx as MediaTransaction)
      .delete(brandMediaLinks)
      .where(
        and(
          eq(brandMediaLinks.id, link.id),
          eq(brandMediaLinks.workspaceId, link.workspaceId),
          eq(brandMediaLinks.profileId, link.profileId),
        ),
      )
      .returning({ id: brandMediaLinks.id });
    return rows.length === 1;
  }

  async findLink(
    tx: object,
    workspaceId: string,
    profileId: string,
    linkId: string,
  ) {
    const [link] = await (tx as MediaTransaction)
      .select()
      .from(brandMediaLinks)
      .where(
        and(
          eq(brandMediaLinks.workspaceId, workspaceId),
          eq(brandMediaLinks.profileId, profileId),
          eq(brandMediaLinks.id, linkId),
        ),
      )
      .limit(1);
    return link ? toLink(link) : null;
  }

  /** Mirror the profile's audio reference. Caller must have changed pronunciation
   * through BrandService in this same transaction, so confirmation is invalidated. */
  async replacePronunciationLink(
    tx: object,
    input: {
      workspaceId: string;
      profileId: string;
      assetId: string | null;
      assetVersion: string | null;
    },
  ) {
    const typed = tx as MediaTransaction;
    await typed
      .delete(brandMediaLinks)
      .where(
        and(
          eq(brandMediaLinks.workspaceId, input.workspaceId),
          eq(brandMediaLinks.profileId, input.profileId),
          eq(brandMediaLinks.usage, "pronunciation"),
        ),
      );
    if (!input.assetId || !input.assetVersion) return;
    await typed.insert(brandMediaLinks).values({
      workspaceId: input.workspaceId,
      profileId: input.profileId,
      assetId: input.assetId,
      assetVersion: input.assetVersion,
      usage: "pronunciation",
      productId: null,
      ordinal: 0,
    });
  }

  async updatePronunciation(
    tx: object,
    workspaceId: string,
    profileId: string,
    pronunciation: BrandProfile["pronunciation"],
  ) {
    await (tx as MediaTransaction)
      .update(brandProfiles)
      .set({ pronunciation })
      .where(
        and(
          eq(brandProfiles.workspaceId, workspaceId),
          eq(brandProfiles.id, profileId),
        ),
      );
  }

  async getPronunciation(
    tx: object,
    workspaceId: string,
    profileId: string,
  ): Promise<BrandProfile["pronunciation"] | null> {
    const [row] = await (tx as MediaTransaction)
      .select({ pronunciation: brandProfiles.pronunciation })
      .from(brandProfiles)
      .where(
        and(
          eq(brandProfiles.workspaceId, workspaceId),
          eq(brandProfiles.id, profileId),
        ),
      )
      .limit(1);
    return row ? (row.pronunciation as BrandProfile["pronunciation"]) : null;
  }
}
