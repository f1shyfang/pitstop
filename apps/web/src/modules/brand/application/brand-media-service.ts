import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  conflictError,
  notFoundError,
  unavailableError,
  validationError,
} from "../domain/errors";
import {
  assertMediaCollection,
  type BrandMediaLink,
  type BrandMediaPage,
  type BrandMediaUnavailableReason,
  type BrandMediaUsage,
  type BrandMediaView,
  brandMediaUsages,
  classifyMediaSchema,
  clearProductDemoSchema,
  clearPronunciationAudioSchema,
  confirmPronunciationSchema,
  detachMediaSchema,
  mediaListQuerySchema,
  orderMediaSchema,
  productDemoSchema,
  pronunciationAudioSchema,
} from "../domain/media";
import type { Product } from "../domain/model";
import { confirmPronunciation, savePronunciation } from "../domain/model";
import type { DrizzleBrandMediaRepository } from "../infrastructure/drizzle-brand-media-repository";
import { brandMediaLinks } from "../infrastructure/media-schema";
import { productSubmissionSchema } from "./product-command";

export type ReadyBrandAsset = {
  workspaceId: string;
  assetId: string;
  version: string;
  status: "ready";
  usage: BrandMediaUsage;
  mimeType: string;
  measuredBytes: number;
  durationSeconds: number | null;
};

export type BrandAssetInspection = {
  workspaceId: string;
  assetId: string;
  version: string;
  status: "ready" | "pending" | "failed" | "revoked" | "foreign" | "stale";
  mimeType: string | null;
  measuredBytes: number | null;
  durationSeconds: number | null;
};

/** Creative locks the authoritative ready rows in deterministic order using this AppTx.
 * It invokes persist only while those row locks remain held. Revocation must acquire a
 * conflicting lock, so a successful association cannot race an intervening revoke.
 * The result must contain exactly one descriptor per requested ID, in the same order,
 * and carry the usage that Creative authorized. */
export interface BrandReadyAssociationPort {
  associationLimit(
    transaction: object,
    workspaceId: string,
    usage: BrandMediaUsage,
    productId: string | null,
  ): Promise<number>;
  withReadyAssociation<T>(
    transaction: object,
    assets: Array<{
      workspaceId: string;
      assetId: string;
      usage: BrandMediaUsage;
      expectedVersion?: string;
    }>,
    persist: (ready: ReadyBrandAsset[]) => Promise<T>,
  ): Promise<T>;
  inspect(
    transaction: object,
    workspaceId: string,
    assets: Array<{ assetId: string; version: string }>,
  ): Promise<BrandAssetInspection[]>;
  privatePreview(
    transaction: object,
    workspaceId: string,
    assetId: string,
    version: string,
  ): Promise<string | null>;
}

export type MediaActorContext = {
  transaction: object;
  workspaceId: string;
  actorId: string;
  idempotencyKey: string;
  expectedRevision: number;
};

type AttachRequest = { assetId: string; expectedAssetVersion?: string };
const CREATIVE_INSPECTION_BATCH_SIZE = 50;
const bulkAttachSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative().safe(),
    usage: z
      .enum(brandMediaUsages)
      .refine(
        (usage) => usage !== "pronunciation",
        "Pronunciation audio must use the pronunciation command.",
      ),
    productId: z.string().uuid().nullable().optional(),
    assets: z
      .array(
        z
          .object({
            assetId: z.string().uuid(),
            expectedAssetVersion: z.string().min(1).max(160).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.usage === "product_image" && !value.productId)
      ctx.addIssue({
        code: "custom",
        path: ["productId"],
        message: "Product photos must belong to a product.",
      });
    if (
      value.usage !== "product_image" &&
      value.usage !== "demo" &&
      value.productId
    )
      ctx.addIssue({
        code: "custom",
        path: ["productId"],
        message: "Only product photos and demos may reference a product.",
      });
    if (
      new Set(value.assets.map((asset) => asset.assetId)).size !==
      value.assets.length
    )
      ctx.addIssue({
        code: "custom",
        path: ["assets"],
        message: "The request contains duplicate assets.",
      });
    if (value.usage === "demo" && value.productId && value.assets.length !== 1)
      ctx.addIssue({
        code: "custom",
        path: ["assets"],
        message: "A product can have at most one demo video.",
      });
  });

export class BrandMediaService {
  constructor(
    private readonly repository: DrizzleBrandMediaRepository,
    private readonly ready: BrandReadyAssociationPort | undefined,
    private readonly now = () => new Date(),
  ) {}

  async list(
    context: Pick<MediaActorContext, "transaction" | "workspaceId">,
    filters: unknown = {},
  ): Promise<BrandMediaPage> {
    const parsed = mediaListQuerySchema.safeParse(filters);
    if (!parsed.success) throw validationError("Media list query is invalid.");
    const filterKey = {
      usage: parsed.data.usage ?? null,
      productId:
        parsed.data.productId === undefined
          ? ("*" as const)
          : parsed.data.productId,
    };
    const cursor = parsed.data.cursor
      ? decodeMediaCursor(parsed.data.cursor)
      : null;
    if (
      cursor &&
      (cursor.workspaceId !== context.workspaceId ||
        cursor.usage !== filterKey.usage ||
        cursor.productId !== filterKey.productId)
    ) {
      throw conflictError(
        "Media collection changed. Reload it before requesting the next page.",
      );
    }
    const page = await this.repository.listPageState(
      context.workspaceId,
      context.transaction,
      {
        limit: parsed.data.limit,
        usage: parsed.data.usage,
        productId: parsed.data.productId,
        afterId: cursor?.afterId,
      },
    );
    if (cursor && cursor.revision !== page.revision)
      throw conflictError(
        "Media collection changed. Reload it before requesting the next page.",
      );
    const { revision, profileId, items: pageLinks, hasMore } = page;

    const productIds = [
      ...new Set(
        pageLinks
          .filter((link) => link.usage === "product_image" && link.productId)
          .map((link) => link.productId!),
      ),
    ];
    const mainCollections = new Map<string, BrandMediaLink[]>();
    if (profileId && this.ready) {
      for (const productId of productIds) {
        const collectionLimit = await this.getAssociationLimit(
          context.transaction,
          context.workspaceId,
          "product_image",
          productId,
        );
        mainCollections.set(
          productId,
          await this.repository.productImagesForMain(
            context.transaction,
            context.workspaceId,
            profileId,
            productId,
            collectionLimit,
          ),
        );
      }
    }
    const inspectLinks = [
      ...pageLinks,
      ...[...mainCollections.values()].flat(),
    ];
    const assetsToInspect = [
      ...new Map(
        inspectLinks.map((link) => [
          `${link.assetId}:${link.assetVersion}`,
          { assetId: link.assetId, version: link.assetVersion },
        ]),
      ).values(),
    ];
    const inspections: BrandAssetInspection[] = [];
    if (this.ready) {
      for (
        let offset = 0;
        offset < assetsToInspect.length;
        offset += CREATIVE_INSPECTION_BATCH_SIZE
      ) {
        inspections.push(
          ...(await this.ready.inspect(
            context.transaction,
            context.workspaceId,
            assetsToInspect.slice(
              offset,
              offset + CREATIVE_INSPECTION_BATCH_SIZE,
            ),
          )),
        );
      }
    }
    const byKey = new Map(
      inspections.map((item) => [`${item.assetId}:${item.version}`, item]),
    );
    const mainIds = new Set<string>();
    const previewByKey = new Map<string, string>();
    for (const [productId, collection] of mainCollections) {
      for (const link of collection) {
        const key = `${link.assetId}:${link.assetVersion}`;
        const inspection = byKey.get(key);
        if (
          !matchesLinkInspection(inspection, link, context.workspaceId) ||
          inspection.status !== "ready"
        )
          continue;
        const previewUrl = await this.ready!.privatePreview(
          context.transaction,
          context.workspaceId,
          link.assetId,
          link.assetVersion,
        );
        if (!previewUrl) continue;
        previewByKey.set(key, previewUrl);
        mainIds.add(link.id);
        break;
      }
    }
    const items = await Promise.all(
      pageLinks.map(async (link) => {
        const key = `${link.assetId}:${link.assetVersion}`;
        const inspection = byKey.get(key);
        const linkInspection = matchesLinkInspection(
          inspection,
          link,
          context.workspaceId,
        )
          ? inspection
          : undefined;
        const ready = linkInspection?.status === "ready";
        const previewUrl = ready
          ? (previewByKey.get(key) ??
            (await this.ready!.privatePreview(
              context.transaction,
              context.workspaceId,
              link.assetId,
              link.assetVersion,
            )))
          : null;
        const available = Boolean(ready && previewUrl);
        const unavailableReason = linkInspection
          ? inspectionUnavailableReason(linkInspection)
          : null;
        return {
          ...link,
          assetId: linkInspection ? link.assetId : null,
          assetVersion: linkInspection ? link.assetVersion : null,
          availability: available
            ? ("ready" as const)
            : linkInspection?.status === "pending"
              ? ("pending" as const)
              : linkInspection?.status === "failed"
                ? ("failed" as const)
                : ("unavailable" as const),
          unavailableReason,
          previewUrl: available ? previewUrl : null,
          mimeType: available && inspection ? inspection.mimeType : null,
          measuredBytes:
            available && inspection ? inspection.measuredBytes : null,
          durationSeconds:
            available && inspection ? inspection.durationSeconds : null,
          isMain: mainIds.has(link.id),
        };
      }),
    );
    const last = pageLinks.at(-1);
    return {
      items,
      nextCursor:
        hasMore && last
          ? encodeMediaCursor({
              ...filterKey,
              workspaceId: context.workspaceId,
              revision,
              afterId: last.id,
            })
          : null,
    };
  }

  async attach(context: MediaActorContext, payload: unknown) {
    if (!this.ready)
      throw unavailableError(
        "Media associations are unavailable until Creative media access is configured.",
      );
    const parsed = bulkAttachSchema.safeParse(payload);
    if (!parsed.success)
      throw validationError("Media association request is invalid.");
    const collectionProduct = assertMediaCollection(
      parsed.data.usage,
      parsed.data.productId,
    );
    const { assets, usage } = parsed.data;
    const orderedAssets: AttachRequest[] = [...assets];
    return this.mutate(
      context,
      "media.attach",
      { usage, productId: collectionProduct, assets },
      async (tx, profileId) =>
        this.ready!.withReadyAssociation(
          context.transaction,
          orderedAssets.map((asset) => ({
            workspaceId: context.workspaceId,
            assetId: asset.assetId,
            usage,
            expectedVersion: asset.expectedAssetVersion,
          })),
          async (authoritative) => {
            if (authoritative.length !== orderedAssets.length)
              throw unavailableError(
                "Creative returned an incomplete ready-asset response.",
              );
            const expectedIds = new Set(
              orderedAssets.map((asset) => asset.assetId),
            );
            const seenIds = new Set<string>();
            for (let index = 0; index < authoritative.length; index += 1) {
              const asset = authoritative[index]!;
              if (asset.workspaceId !== context.workspaceId)
                throw notFoundError();
              if (asset.status !== "ready") throw notFoundError();
              if (
                !expectedIds.has(asset.assetId) ||
                asset.assetId !== orderedAssets[index]?.assetId ||
                seenIds.has(asset.assetId) ||
                asset.usage !== usage ||
                !asset.version
              ) {
                throw unavailableError(
                  "Creative returned a mismatched ready-asset response.",
                );
              }
              seenIds.add(asset.assetId);
            }
            if (seenIds.size !== expectedIds.size)
              throw unavailableError(
                "Creative returned an incomplete ready-asset response.",
              );
            if (
              collectionProduct &&
              !(await this.repository.activeProduct(
                tx,
                context.workspaceId,
                profileId,
                collectionProduct,
              ))
            )
              throw notFoundError();
            const limit = await this.getAssociationLimit(
              context.transaction,
              context.workspaceId,
              usage,
              collectionProduct,
            );
            const collection = await this.repository.listCollectionState(
              tx,
              context.workspaceId,
              profileId,
              usage,
              collectionProduct,
              limit,
            );
            if (collection.hasMore)
              throw conflictError(
                "Media collection exceeds Creative's configured association limit.",
              );
            if (
              usage === "demo" &&
              collectionProduct !== null &&
              collection.items.length > 0
            )
              throw conflictError(
                "This product already has a demo. Use the product demo replacement command.",
              );
            if (collection.items.length + authoritative.length > limit)
              throw validationError(
                `This media collection allows at most ${limit} associations.`,
              );
            const added: BrandMediaLink[] = [];
            for (let index = 0; index < authoritative.length; index += 1) {
              const asset = authoritative[index]!;
              if (
                collection.items.some((link) => link.assetId === asset.assetId)
              )
                throw conflictError(
                  "This asset is already associated with the selected collection.",
                );
              added.push(
                await this.repository.insertLink(tx, {
                  id: crypto.randomUUID(),
                  workspaceId: context.workspaceId,
                  profileId,
                  assetId: asset.assetId,
                  assetVersion: asset.version,
                  usage,
                  productId: collectionProduct,
                }),
              );
            }
            return added;
          },
        ),
    );
  }

  /** Creates a product and its selected photos/demo under one Brand receipt,
   * one profile revision increment, and the supplied transaction. */
  async submitProduct(context: MediaActorContext, payload: unknown) {
    const parsed = productSubmissionSchema.safeParse(payload);
    if (!parsed.success)
      throw validationError("Product submission is invalid.");
    const { photos = [], demo, expectedRevision, ...details } = parsed.data;
    if (expectedRevision !== context.expectedRevision)
      throw validationError(
        "Expected revision must match the authorized command context.",
      );
    const selected = [
      ...photos.map((asset) => ({ ...asset, usage: "product_image" as const })),
      ...(demo ? [{ ...demo, usage: "demo" as const }] : []),
    ];
    if (selected.length && !this.ready)
      throw unavailableError(
        "Product media is unavailable until Creative media access is configured.",
      );

    return this.mutate(
      context,
      "product.submit",
      parsed.data,
      async (tx, profileId) => {
        if (
          (await this.repository.countActiveProducts(
            tx,
            context.workspaceId,
            profileId,
          )) >= 24
        )
          throw validationError("A maximum of 24 active products is allowed.");

        const now = this.now().toISOString();
        const product: Product = {
          id: crypto.randomUUID(),
          name: details.name,
          description: details.description,
          priceDisplay: details.priceDisplay,
          archivedAt: null,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        };
        const persist = async (authoritative: ReadyBrandAsset[] = []) => {
          const byId = new Map(
            authoritative.map((asset) => [asset.assetId, asset]),
          );
          if (
            byId.size !== selected.length ||
            authoritative.length !== selected.length
          )
            throw unavailableError(
              "Creative returned an incomplete ready-asset response.",
            );
          for (const ref of selected) {
            const asset = byId.get(ref.assetId);
            if (
              !asset ||
              asset.workspaceId !== context.workspaceId ||
              asset.assetId !== ref.assetId ||
              asset.status !== "ready" ||
              asset.usage !== ref.usage ||
              !asset.version
            )
              throw notFoundError();
          }

          if (photos.length) {
            const photoLimit = await this.getAssociationLimit(
              tx,
              context.workspaceId,
              "product_image",
              product.id,
            );
            if (photos.length > photoLimit)
              throw validationError(
                `This product allows at most ${photoLimit} photo associations.`,
              );
          }
          if (demo)
            await this.getAssociationLimit(
              tx,
              context.workspaceId,
              "demo",
              product.id,
            );

          await this.repository.insertProduct(
            tx,
            context.workspaceId,
            profileId,
            product,
          );
          for (let ordinal = 0; ordinal < photos.length; ordinal += 1) {
            const photo = byId.get(photos[ordinal]!.assetId)!;
            await this.repository.insertLink(tx, {
              workspaceId: context.workspaceId,
              profileId,
              assetId: photo.assetId,
              assetVersion: photo.version,
              usage: "product_image",
              productId: product.id,
              ordinal,
            });
          }
          if (demo) {
            const asset = byId.get(demo.assetId)!;
            await this.repository.insertLink(tx, {
              workspaceId: context.workspaceId,
              profileId,
              assetId: asset.assetId,
              assetVersion: asset.version,
              usage: "demo",
              productId: product.id,
              ordinal: 0,
            });
          }
          return product;
        };

        if (!selected.length) return persist();
        const orderedForLocking = [...selected].sort((a, b) =>
          a.assetId.localeCompare(b.assetId),
        );
        return this.ready!.withReadyAssociation(
          tx,
          orderedForLocking.map((asset) => ({
            workspaceId: context.workspaceId,
            assetId: asset.assetId,
            usage: asset.usage,
            expectedVersion: asset.expectedAssetVersion,
          })),
          persist,
        );
      },
    );
  }

  /** Attach or replace a product's sole demo while preserving the link ID. */
  async setProductDemo(context: MediaActorContext, payload: unknown) {
    if (!this.ready)
      throw unavailableError(
        "Product demos are unavailable until Creative media access is configured.",
      );
    const parsed = productDemoSchema.safeParse(payload);
    if (!parsed.success)
      throw validationError("Product demo request is invalid.");
    const { productId, assetId, expectedAssetVersion } = parsed.data;
    return this.mutate(
      context,
      "media.product-demo.set",
      parsed.data,
      async (tx, profileId) => {
        if (
          !(await this.repository.activeProduct(
            tx,
            context.workspaceId,
            profileId,
            productId,
          ))
        )
          throw notFoundError();

        return this.ready!.withReadyAssociation(
          tx,
          [
            {
              workspaceId: context.workspaceId,
              assetId,
              usage: "demo",
              expectedVersion: expectedAssetVersion,
            },
          ],
          async (assets) => {
            const asset = assets[0];
            if (
              assets.length !== 1 ||
              !asset ||
              asset.workspaceId !== context.workspaceId ||
              asset.assetId !== assetId ||
              asset.usage !== "demo" ||
              asset.status !== "ready" ||
              !asset.version
            )
              throw notFoundError();
            const limit = await this.getAssociationLimit(
              tx,
              context.workspaceId,
              "demo",
              productId,
            );
            const collection = await this.repository.listCollectionState(
              tx,
              context.workspaceId,
              profileId,
              "demo",
              productId,
              limit,
            );
            if (collection.hasMore || collection.items.length > 1)
              throw conflictError(
                "Product demo collection violates its single-demo limit.",
              );
            const existing = collection.items[0];
            return existing
              ? this.repository.replaceLinkAsset(tx, existing, {
                  assetId: asset.assetId,
                  assetVersion: asset.version,
                })
              : this.repository.insertLink(tx, {
                  id: crypto.randomUUID(),
                  workspaceId: context.workspaceId,
                  profileId,
                  assetId: asset.assetId,
                  assetVersion: asset.version,
                  usage: "demo",
                  productId,
                  ordinal: 0,
                });
          },
        );
      },
    );
  }

  /** Detach the product demo without requiring Creative to be available. */
  async clearProductDemo(context: MediaActorContext, payload: unknown) {
    const parsed = clearProductDemoSchema.safeParse(payload);
    if (!parsed.success)
      throw validationError("Product demo detach request is invalid.");
    return this.mutate(
      context,
      "media.product-demo.clear",
      parsed.data,
      async (tx, profileId) => {
        if (
          !(await this.repository.productExists(
            tx,
            context.workspaceId,
            profileId,
            parsed.data.productId,
          ))
        )
          throw notFoundError();
        const collection = await this.repository.listCollectionState(
          tx,
          context.workspaceId,
          profileId,
          "demo",
          parsed.data.productId,
          1,
        );
        if (collection.hasMore || collection.items.length > 1)
          throw conflictError(
            "Product demo collection violates its single-demo limit.",
          );
        const existing = collection.items[0];
        if (existing) await this.repository.deleteLink(tx, existing);
        return null;
      },
    );
  }

  async detach(context: MediaActorContext, payload: unknown) {
    const parsed = detachMediaSchema.safeParse(payload);
    if (!parsed.success)
      throw validationError("Media detach request is invalid.");
    return this.mutate(
      context,
      "media.detach",
      parsed.data,
      async (tx, profileId) => {
        const link = await this.repository.findLink(
          tx,
          context.workspaceId,
          profileId,
          parsed.data.linkId,
        );
        if (!link) throw notFoundError();
        if (link.usage === "pronunciation")
          throw validationError(
            "Detach pronunciation audio through the pronunciation command so confirmation is cleared.",
          );
        await tx.delete(brandMediaLinks).where(andLink(link));
        // Sparse ordinals preserve current ordering and let detach proceed if Creative
        // is unavailable. Later attach uses max(ordinal)+1; reorder may compact explicitly.
        return null;
      },
    );
  }

  /** Audio uses one receipt for the profile reference and association link.
   * Replay returns before Creative readiness and cannot rewrite a later selection. */
  async setPronunciationAudio(context: MediaActorContext, payload: unknown) {
    if (!this.ready)
      throw unavailableError(
        "Pronunciation audio is unavailable until Creative media access is configured.",
      );
    const parsed = pronunciationAudioSchema.safeParse(payload);
    if (!parsed.success)
      throw validationError("Pronunciation audio request is invalid.");
    if (parsed.data.expectedRevision !== context.expectedRevision)
      throw validationError(
        "Expected revision must match the authorized command context.",
      );
    const { assetId, expectedAssetVersion, text } = parsed.data;
    return this.repository.mutate(
      context.transaction,
      {
        workspaceId: context.workspaceId,
        actorId: context.actorId,
        idempotencyKey: context.idempotencyKey,
        expectedRevision: context.expectedRevision,
        operation: "pronunciation.audio.set",
        payload: {
          text,
          assetId,
          expectedAssetVersion: expectedAssetVersion ?? null,
        },
      },
      async (tx, profileId) =>
        this.ready!.withReadyAssociation(
          tx,
          [
            {
              workspaceId: context.workspaceId,
              assetId,
              usage: "pronunciation",
              expectedVersion: expectedAssetVersion,
            },
          ],
          async (assets) => {
            if (assets.length !== 1)
              throw unavailableError(
                "Creative returned an invalid ready-asset response.",
              );
            const asset = assets[0];
            if (
              !asset ||
              asset.workspaceId !== context.workspaceId ||
              asset.assetId !== assetId ||
              asset.usage !== "pronunciation" ||
              asset.status !== "ready" ||
              !asset.version
            )
              throw notFoundError();
            const current = await this.repository.getPronunciation(
              tx,
              context.workspaceId,
              profileId,
            );
            if (!current) throw notFoundError();
            const pronunciation = savePronunciation(
              current,
              context.actorId,
              text,
              { assetId: asset.assetId, version: asset.version },
            );
            await this.repository.updatePronunciation(
              tx,
              context.workspaceId,
              profileId,
              pronunciation,
            );
            await this.repository.replacePronunciationLink(
              context.transaction,
              {
                workspaceId: context.workspaceId,
                profileId,
                assetId: asset.assetId,
                assetVersion: asset.version,
              },
            );
            return pronunciation;
          },
        ),
    );
  }

  async clearPronunciationAudio(context: MediaActorContext, payload: unknown) {
    const parsed = clearPronunciationAudioSchema.safeParse(payload);
    if (!parsed.success)
      throw validationError("Pronunciation audio detach request is invalid.");
    if (parsed.data.expectedRevision !== context.expectedRevision)
      throw validationError(
        "Expected revision must match the authorized command context.",
      );
    return this.repository.mutate(
      context.transaction,
      {
        workspaceId: context.workspaceId,
        actorId: context.actorId,
        idempotencyKey: context.idempotencyKey,
        expectedRevision: context.expectedRevision,
        operation: "pronunciation.audio.clear",
        payload: { text: parsed.data.text },
      },
      async (tx, profileId) => {
        const current = await this.repository.getPronunciation(
          tx,
          context.workspaceId,
          profileId,
        );
        if (!current) throw notFoundError();
        const pronunciation = savePronunciation(
          current,
          context.actorId,
          parsed.data.text,
          null,
        );
        await this.repository.updatePronunciation(
          tx,
          context.workspaceId,
          profileId,
          pronunciation,
        );
        await this.repository.replacePronunciationLink(tx, {
          workspaceId: context.workspaceId,
          profileId,
          assetId: null,
          assetVersion: null,
        });
        return pronunciation;
      },
    );
  }

  async confirmPronunciationAudio(
    context: MediaActorContext,
    payload: unknown,
  ) {
    if (!this.ready)
      throw unavailableError(
        "Pronunciation confirmation is unavailable until Creative media access is configured.",
      );
    const parsed = confirmPronunciationSchema.safeParse(payload);
    if (!parsed.success)
      throw validationError("Pronunciation confirmation request is invalid.");
    if (parsed.data.expectedRevision !== context.expectedRevision)
      throw validationError(
        "Expected revision must match the authorized command context.",
      );
    return this.repository.mutate(
      context.transaction,
      {
        workspaceId: context.workspaceId,
        actorId: context.actorId,
        idempotencyKey: context.idempotencyKey,
        expectedRevision: context.expectedRevision,
        operation: "pronunciation.confirm.audio",
        payload: {},
      },
      async (tx, profileId) => {
        const current = await this.repository.getPronunciation(
          tx,
          context.workspaceId,
          profileId,
        );
        if (!current?.text?.value || !current.audio)
          throw conflictError(
            "Save pronunciation text and ready audio before confirming it.",
          );
        const audio = current.audio;
        return this.ready!.withReadyAssociation(
          tx,
          [
            {
              workspaceId: context.workspaceId,
              assetId: audio.assetId,
              usage: "pronunciation",
              expectedVersion: audio.version,
            },
          ],
          async (assets) => {
            if (assets.length !== 1)
              throw unavailableError(
                "Creative returned an invalid ready-asset response.",
              );
            const asset = assets[0];
            if (
              !asset ||
              asset.workspaceId !== context.workspaceId ||
              asset.assetId !== audio.assetId ||
              asset.usage !== "pronunciation" ||
              asset.status !== "ready"
            )
              throw notFoundError();
            if (asset.version !== audio.version)
              throw conflictError(
                "Pronunciation audio changed. Reload before confirming.",
              );
            const pronunciation = confirmPronunciation(
              current,
              context.actorId,
              new Date().toISOString(),
            );
            await this.repository.updatePronunciation(
              tx,
              context.workspaceId,
              profileId,
              pronunciation,
            );
            return pronunciation;
          },
        );
      },
    );
  }

  async classify(context: MediaActorContext, payload: unknown) {
    if (!this.ready)
      throw unavailableError(
        "Media classification is unavailable until Creative media access is configured.",
      );
    const parsed = classifyMediaSchema.safeParse(payload);
    if (!parsed.success)
      throw validationError("Media classification request is invalid.");
    const productId = assertMediaCollection(
      parsed.data.usage,
      parsed.data.productId,
    );
    return this.mutate(
      context,
      "media.classify",
      parsed.data,
      async (tx, profileId) => {
        const existing = await this.repository.findLink(
          tx,
          context.workspaceId,
          profileId,
          parsed.data.linkId,
        );
        if (!existing) throw notFoundError();
        if (existing.usage === "pronunciation")
          throw validationError(
            "Pronunciation audio must be changed through the pronunciation command.",
          );
        if (
          existing.usage === parsed.data.usage &&
          existing.productId === productId
        )
          return existing;
        return this.ready!.withReadyAssociation(
          context.transaction,
          [
            {
              workspaceId: context.workspaceId,
              assetId: existing.assetId,
              usage: parsed.data.usage,
              expectedVersion: existing.assetVersion,
            },
          ],
          async (assets) => {
            if (assets.length !== 1)
              throw unavailableError(
                "Creative returned an invalid ready-asset response.",
              );
            const asset = assets[0];
            if (
              !asset ||
              asset.workspaceId !== context.workspaceId ||
              asset.assetId !== existing.assetId ||
              asset.usage !== parsed.data.usage ||
              asset.status !== "ready" ||
              !asset.version
            )
              throw notFoundError();
            const link = await this.repository.findLink(
              tx,
              context.workspaceId,
              profileId,
              parsed.data.linkId,
            );
            if (!link || asset.assetId !== link.assetId) throw notFoundError();
            if (
              productId &&
              !(await this.repository.activeProduct(
                tx,
                context.workspaceId,
                profileId,
                productId,
              ))
            )
              throw notFoundError();
            const oldLimit = await this.getAssociationLimit(
              tx,
              context.workspaceId,
              link.usage,
              link.productId,
            );
            const oldCollection = await this.repository.listCollectionState(
              tx,
              context.workspaceId,
              profileId,
              link.usage,
              link.productId,
              oldLimit,
            );
            if (oldCollection.hasMore)
              throw conflictError(
                "Media collection exceeds Creative's configured association limit.",
              );
            const targetLimit = await this.getAssociationLimit(
              tx,
              context.workspaceId,
              parsed.data.usage,
              productId,
            );
            const targetCollection = await this.repository.listCollectionState(
              tx,
              context.workspaceId,
              profileId,
              parsed.data.usage,
              productId,
              targetLimit,
            );
            if (targetCollection.hasMore)
              throw conflictError(
                "Media collection exceeds Creative's configured association limit.",
              );
            if (
              parsed.data.usage === "demo" &&
              productId !== null &&
              targetCollection.items.length > 0
            )
              throw conflictError(
                "This product already has a demo. Use the product demo replacement command.",
              );
            if (targetCollection.items.length + 1 > targetLimit)
              throw validationError(
                `This media collection allows at most ${targetLimit} associations.`,
              );
            if (
              targetCollection.items.some(
                (item) => item.assetId === link.assetId,
              )
            )
              throw conflictError(
                "This asset is already associated with the selected collection.",
              );
            await this.updateLink(tx, link, {
              usage: parsed.data.usage,
              productId,
              ordinal: await this.repository.nextOrdinal(
                tx,
                context.workspaceId,
                profileId,
                parsed.data.usage,
                productId,
              ),
              assetVersion: asset.version,
            });
            await this.compact(
              tx,
              oldCollection.items.filter((item) => item.id !== link.id),
            );
            return this.repository.findLink(
              tx,
              context.workspaceId,
              profileId,
              link.id,
            );
          },
        );
      },
    );
  }

  async order(context: MediaActorContext, payload: unknown) {
    const parsed = orderMediaSchema.safeParse(payload);
    if (!parsed.success)
      throw validationError("Media order request is invalid.");
    const productId = assertMediaCollection(
      parsed.data.usage,
      parsed.data.productId,
    );
    return this.mutate(
      context,
      "media.order",
      parsed.data,
      async (tx, profileId) => {
        if (
          productId &&
          !(await this.repository.activeProduct(
            tx,
            context.workspaceId,
            profileId,
            productId,
          ))
        )
          throw notFoundError();
        const limit = await this.getAssociationLimit(
          tx,
          context.workspaceId,
          parsed.data.usage,
          productId,
        );
        const collection = await this.repository.listCollectionState(
          tx,
          context.workspaceId,
          profileId,
          parsed.data.usage,
          productId,
          limit,
        );
        if (collection.hasMore)
          throw conflictError(
            "Media collection exceeds Creative's configured ordering limit.",
          );
        if (
          parsed.data.usage === "demo" &&
          productId !== null &&
          collection.items.length > 1
        )
          throw conflictError(
            "Product demo collection violates its single-demo limit.",
          );
        if (
          collection.items.length !== parsed.data.linkIds.length ||
          collection.items.some(
            (item) => !parsed.data.linkIds.includes(item.id),
          )
        )
          throw conflictError(
            "Order must include every link in this collection exactly once.",
          );
        await this.setOrdinals(
          tx,
          context.workspaceId,
          profileId,
          parsed.data.linkIds,
        );
        return parsed.data.linkIds;
      },
    );
  }

  private mutate<T>(
    context: MediaActorContext,
    operation: string,
    payload: unknown,
    apply: (
      tx: import("../infrastructure/drizzle-brand-media-repository").MediaTransaction,
      profileId: string,
    ) => Promise<T>,
  ) {
    if (
      payload &&
      typeof payload === "object" &&
      "expectedRevision" in payload &&
      payload.expectedRevision !== context.expectedRevision
    ) {
      throw validationError(
        "Expected revision must match the authorized command context.",
      );
    }
    return this.repository.mutate(
      context.transaction,
      { ...context, operation, payload },
      apply,
    );
  }

  private async getAssociationLimit(
    transaction: object,
    workspaceId: string,
    usage: BrandMediaUsage,
    productId: string | null,
  ): Promise<number> {
    if (!this.ready)
      throw unavailableError("Creative media policy is unavailable.");
    const limit = await this.ready.associationLimit(
      transaction,
      workspaceId,
      usage,
      productId,
    );
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
      throw unavailableError(
        "Creative did not provide a supported, bounded media collection limit.",
      );
    return limit;
  }

  private async updateLink(
    tx: object,
    link: BrandMediaLink,
    set: {
      usage: BrandMediaUsage;
      productId: string | null;
      ordinal: number;
      assetVersion: string;
    },
  ) {
    await (
      tx as import("../infrastructure/drizzle-brand-media-repository").MediaTransaction
    )
      .update(brandMediaLinks)
      .set(set)
      .where(andLink(link));
  }

  private async setOrdinals(
    tx: object,
    workspaceId: string,
    profileId: string,
    orderedIds: string[],
  ) {
    const typed =
      tx as import("../infrastructure/drizzle-brand-media-repository").MediaTransaction;
    const current = await typed
      .select({ id: brandMediaLinks.id, ordinal: brandMediaLinks.ordinal })
      .from(brandMediaLinks)
      .where(
        and(
          eq(brandMediaLinks.workspaceId, workspaceId),
          eq(brandMediaLinks.profileId, profileId),
          inArray(brandMediaLinks.id, orderedIds),
        ),
      );
    if (current.length !== orderedIds.length) throw notFoundError();
    const occupied = new Set(current.map((item) => item.ordinal));
    let temporaryStart = 0;
    for (;;) {
      let nextCandidate = -1;
      for (let index = 0; index < orderedIds.length; index += 1) {
        const candidate = temporaryStart + index;
        if (occupied.has(candidate)) {
          nextCandidate = candidate + 1;
          break;
        }
      }
      if (nextCandidate < 0) break;
      temporaryStart = nextCandidate;
    }
    if (temporaryStart + orderedIds.length - 1 > 2_147_483_647)
      throw conflictError(
        "Media order cannot be updated because collection ordinals are exhausted.",
      );
    for (let index = 0; index < orderedIds.length; index += 1) {
      await typed
        .update(brandMediaLinks)
        .set({ ordinal: temporaryStart + index })
        .where(
          and(
            eqId(orderedIds[index]!),
            eq(brandMediaLinks.workspaceId, workspaceId),
            eq(brandMediaLinks.profileId, profileId),
          ),
        );
    }
    for (let index = 0; index < orderedIds.length; index += 1) {
      await typed
        .update(brandMediaLinks)
        .set({ ordinal: index })
        .where(
          and(
            eqId(orderedIds[index]!),
            eq(brandMediaLinks.workspaceId, workspaceId),
            eq(brandMediaLinks.profileId, profileId),
          ),
        );
    }
  }

  private async compact(tx: object, links: BrandMediaLink[]) {
    const groups = new Map<string, BrandMediaLink[]>();
    for (const item of links) {
      const key = `${item.usage}:${item.productId ?? ""}`;
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id));
      const first = group[0];
      if (first)
        await this.setOrdinals(
          tx,
          first.workspaceId,
          first.profileId,
          group.map((item) => item.id),
        );
    }
  }
}

function andLink(link: BrandMediaLink) {
  return and(
    eq(brandMediaLinks.id, link.id),
    eq(brandMediaLinks.workspaceId, link.workspaceId),
    eq(brandMediaLinks.profileId, link.profileId),
  );
}

function eqId(id: string) {
  return eq(brandMediaLinks.id, id);
}

function matchesLinkInspection(
  inspection: BrandAssetInspection | undefined,
  link: BrandMediaLink,
  workspaceId: string,
): inspection is BrandAssetInspection {
  return Boolean(
    inspection &&
      inspection.workspaceId === workspaceId &&
      inspection.assetId === link.assetId &&
      inspection.version === link.assetVersion &&
      inspection.status !== "foreign",
  );
}

function inspectionUnavailableReason(
  inspection: BrandAssetInspection,
): BrandMediaUnavailableReason | null {
  if (inspection.status === "revoked") return "revoked";
  if (inspection.status === "stale") return "version_changed";
  return null;
}

type MediaCursor = {
  workspaceId: string;
  revision: number;
  usage: BrandMediaUsage | null;
  productId: string | null | "*";
  afterId: string;
};

const mediaCursorSchema = z
  .object({
    workspaceId: z.string().uuid(),
    revision: z.number().int().nonnegative().safe(),
    usage: z.enum(brandMediaUsages).nullable(),
    productId: z.union([z.string().uuid(), z.null(), z.literal("*")]),
    afterId: z.string().uuid(),
  })
  .strict();

function encodeMediaCursor(cursor: MediaCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeMediaCursor(cursor: string): MediaCursor {
  try {
    const parsed = mediaCursorSchema.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Fall through to the same safe validation response for malformed tokens.
  }
  throw validationError("Media cursor is invalid.");
}
