import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import type {
  ContextInput,
  LiveContext,
} from "@/modules/creative/social-posts/domain/contracts";
import type { Operation } from "@/modules/creative/social-posts/domain/operations";
import {
  conflictError,
  notFoundError,
  unavailableError,
  validationError,
} from "../domain/errors";
import {
  type BrandExtractionSuggestion,
  type BrandFieldKey,
  type BrandProfile,
  brandFieldKeys,
  confirmPronunciation,
  fieldLimits,
  invalidatePronunciationConfirmation,
  isValidCalendarDate,
  normalizeRule,
  type Product,
  type ProfilePatch,
  type Provenance,
  savePronunciation,
  validateWebsite,
} from "../domain/model";
import type { BrandMediaService } from "./brand-media-service";
import type {
  BrandContext,
  BrandRepository,
  CommandContext,
} from "./brand-repository";
import { productSubmissionSchema } from "./product-command";

export {
  createSocialBrand,
  type SocialBrandEvidence,
} from "./brand-consumer-snapshot";

export type SocialBrandScope = { actor: Actor; workspaceId: string };
export type SocialBrandRequest = SocialBrandScope & {
  operationId: string;
  purpose: Operation["purpose"];
  inputHash: string;
  contextId: string;
  use: ContextInput["use"];
  target: ContextInput["target"];
};

export interface SocialBrand {
  brand_confirmed_purposes(
    tx: AppTx,
    scope: SocialBrandScope,
  ): Promise<readonly ContextInput["mode"][]>;
  authorize(
    tx: AppTx,
    key: SocialBrandRequest,
  ): Promise<{
    facts: ContextInput["facts"];
    rules: ContextInput["rules"];
    live: Pick<
      LiveContext,
      "workspaceId" | "facts" | "rules" | "mandatoryRuleFingerprint"
    >;
  }>;
}

const patchShape = Object.fromEntries(
  brandFieldKeys.map((key) => [
    key,
    z.string().max(fieldLimits[key]).nullable().optional(),
  ]),
) as unknown as Record<BrandFieldKey, z.ZodTypeAny>;
const profilePatchSchema = z
  .object({
    ...patchShape,
    website: z.string().max(2048).nullable().optional(),
    sellingMode: z.enum(["products", "service"]).optional(),
    serviceDescription: z.string().max(8000).nullable().optional(),
  })
  .strict();
const productSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(4000).default(""),
    priceDisplay: z.string().max(200).default(""),
    photos: z
      .array(
        z
          .object({
            assetId: z.string().uuid(),
            expectedAssetVersion: z.string().min(1).max(160).optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
  })
  .strict();
const promotionSchema = z
  .object({
    text: z.string().min(1).max(2000),
    lastDay: z.string().nullable().optional(),
  })
  .strict();
const ruleSchema = z
  .object({
    kind: z.enum(["do", "dont"]),
    text: z.string().trim().min(1).max(500),
  })
  .strict();

export type IdempotentCommand = CommandContext & { expectedRevision: number };

// Keep diagnostics out of JSON responses and stored receipts.
export const brandMutationDetails = Symbol("brand.mutationDetails");

export class BrandService {
  constructor(
    private readonly repository: BrandRepository,
    private readonly now = () => new Date(),
  ) {}

  getProfile(workspaceId: string, transaction?: object) {
    return this.repository.getProfile(workspaceId, transaction);
  }

  findPronunciationConfirmationReceipt(input: {
    workspaceId: string;
    actorId: string;
    idempotencyKey: string;
    expectedRevision: number;
    transaction: object;
  }): Promise<{ committedRevision: number } | null> {
    return (
      this.repository.findPronunciationConfirmationReceipt?.(
        input.transaction,
        input,
      ) ?? Promise.resolve(null)
    );
  }

  async patchProfile(command: IdempotentCommand & { patch: unknown }) {
    const parsed = profilePatchSchema.safeParse(command.patch);
    if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0)
      throw validationError("Provide at least one supported profile field.");
    const patch = parsed.data as ProfilePatch;
    if (patch.website) {
      try {
        patch.website = validateWebsite(patch.website);
      } catch (error) {
        throw validationError(
          error instanceof Error ? error.message : "Invalid website URL.",
        );
      }
    }
    const provenance: Provenance = { source: "user", actorId: command.actorId };
    let corrections = 0;
    const receipt = await this.repository.mutate({
      ...command,
      operation: "profile.patch",
      payload: patch,
      execute: (profile) => {
        const currentName = profile.fields.name?.value ?? null;
        const fields = { ...profile.fields };
        corrections = 0;
        for (const field of brandFieldKeys)
          if (field in patch) {
            const value = patch[field];
            if (typeof value !== "string" || value === "") delete fields[field];
            else fields[field] = { value: value.trim(), provenance };
            const previous = profile.fields[field];
            if (
              previous?.provenance.source === "extraction" &&
              previous.value !== fields[field]?.value
            )
              corrections++;
          }
        const next: BrandProfile = { ...profile, fields };
        if ("website" in patch)
          next.website = patch.website
            ? { value: patch.website, provenance }
            : null;
        if (patch.sellingMode) next.sellingMode = patch.sellingMode;
        if ("serviceDescription" in patch)
          next.serviceDescription = patch.serviceDescription?.trim()
            ? { value: patch.serviceDescription.trim(), provenance }
            : null;
        if (
          ("name" in patch && currentName !== (fields.name?.value ?? null)) ||
          (profile.pronunciation.text && !next.pronunciation.text)
        )
          next.pronunciation = invalidatePronunciationConfirmation(
            next.pronunciation,
          );
        return { profile: next, result: null };
      },
    });
    return {
      ...receipt,
      [brandMutationDetails]: { correctionCount: corrections },
    };
  }

  addRule(command: IdempotentCommand & { rule: unknown }) {
    const parsed = ruleSchema.safeParse(command.rule);
    if (!parsed.success)
      throw validationError(
        "Rule must have a kind and non-empty text up to 500 characters.",
      );
    const normalized = normalizeRule(parsed.data.text);
    return this.repository.mutate({
      ...command,
      operation: "rule.add",
      payload: parsed.data,
      execute: (profile) => {
        const sameKind = profile.rules.filter(
          (rule) => rule.kind === parsed.data.kind,
        );
        if (
          sameKind.some(
            (rule) => rule.normalizedText === normalized.normalizedText,
          )
        )
          return {
            profile,
            result: sameKind.find(
              (rule) => rule.normalizedText === normalized.normalizedText,
            )!,
          };
        if (sameKind.length >= 10)
          throw validationError("A maximum of ten rules is allowed per kind.");
        const rule = {
          id: crypto.randomUUID(),
          kind: parsed.data.kind,
          ...normalized,
          ordinal: sameKind.length,
        };
        return {
          profile: { ...profile, rules: [...profile.rules, rule] },
          result: rule,
        };
      },
    });
  }

  removeRule(command: IdempotentCommand & { ruleId: string }) {
    const id = z.string().uuid().safeParse(command.ruleId);
    if (!id.success) throw validationError("Invalid rule ID.");
    return this.repository.mutate({
      ...command,
      operation: "rule.remove",
      payload: { ruleId: id.data },
      execute: (profile) => {
        const rule = profile.rules.find((item) => item.id === id.data);
        if (!rule) throw notFoundError();
        const remaining = profile.rules.filter((item) => item.id !== id.data);
        const sameKind = remaining
          .filter((item) => item.kind === rule.kind)
          .sort((a, b) => a.ordinal - b.ordinal)
          .map((item, ordinal) => ({ ...item, ordinal }));
        return {
          profile: {
            ...profile,
            rules: [
              ...remaining.filter((item) => item.kind !== rule.kind),
              ...sameKind,
            ],
          },
          result: null,
        };
      },
    });
  }

  putPromotion(command: IdempotentCommand & { promotion: unknown }) {
    const parsed = promotionSchema.safeParse(command.promotion);
    if (!parsed.success || !parsed.data.text.trim())
      throw validationError("Promotion text is required.");
    if (
      parsed.data.lastDay !== undefined &&
      parsed.data.lastDay !== null &&
      !isValidCalendarDate(parsed.data.lastDay)
    )
      throw validationError("lastDay must be a valid YYYY-MM-DD date.");
    return this.repository.mutate({
      ...command,
      operation: "promotion.put",
      payload: parsed.data,
      execute: (profile) => ({
        profile: {
          ...profile,
          promotion: {
            text: parsed.data.text,
            lastDay: parsed.data.lastDay ?? null,
          },
        },
        result: null,
      }),
    });
  }

  clearPromotion(command: IdempotentCommand) {
    return this.repository.mutate({
      ...command,
      operation: "promotion.clear",
      payload: {},
      execute: (profile) => ({
        profile: { ...profile, promotion: null },
        result: null,
      }),
    });
  }

  setPronunciation(
    command: IdempotentCommand & {
      text: string;
      audio?: { assetId: string; version: string } | null;
    },
  ) {
    const text = z.string().trim().min(1).max(500).safeParse(command.text);
    if (!text.success)
      throw validationError(
        "Pronunciation text is required and must be at most 500 characters.",
      );
    const audio = command.audio === undefined ? undefined : command.audio;
    return this.repository.mutate({
      ...command,
      operation: "pronunciation.set",
      payload: { text: text.data, audio },
      execute: (profile) => ({
        profile: {
          ...profile,
          pronunciation: savePronunciation(
            profile.pronunciation,
            command.actorId,
            text.data,
            audio === undefined ? profile.pronunciation.audio : audio,
          ),
        },
        result: null,
      }),
    });
  }

  confirmPronunciation(command: IdempotentCommand) {
    return this.repository.mutate({
      ...command,
      operation: "pronunciation.confirm",
      payload: {},
      execute: (profile) => {
        const text = profile.pronunciation.text?.value;
        if (!text)
          throw conflictError("Save pronunciation text before confirming it.");
        return {
          profile: {
            ...profile,
            pronunciation: confirmPronunciation(
              profile.pronunciation,
              command.actorId,
              this.now().toISOString(),
            ),
          },
          result: null,
        };
      },
    });
  }

  createProduct(command: IdempotentCommand & { product: unknown }) {
    const parsed = productSchema.safeParse(command.product);
    if (!parsed.success)
      throw validationError(
        "Product name, description or display price is invalid.",
      );
    return this.repository.mutate({
      ...command,
      operation: "product.create",
      payload: parsed.data,
      execute: (profile) => {
        if (profile.products.filter((item) => !item.archivedAt).length >= 24)
          throw validationError("A maximum of 24 active products is allowed.");
        const now = this.now().toISOString();
        const { photos: _photos, ...productData } = parsed.data;
        const product: Product = {
          id: crypto.randomUUID(),
          ...productData,
          archivedAt: null,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        };
        return {
          profile: { ...profile, products: [...profile.products, product] },
          result: product,
        };
      },
    });
  }

  /** Public product submission entry point. Media associations join the same
   * command receipt and revision through BrandMediaService's internal writer. */
  async submitProduct(
    command: IdempotentCommand & { product: unknown },
    mediaService?: Pick<BrandMediaService, "submitProduct">,
  ) {
    const parsed = productSubmissionSchema.safeParse({
      ...(command.product as Record<string, unknown>),
      expectedRevision: command.expectedRevision,
    });
    if (!parsed.success)
      throw validationError("Product name, details, or media are invalid.");
    const { expectedRevision: _expectedRevision, ...product } = parsed.data;
    if (!mediaService) {
      if ((product.photos?.length ?? 0) || product.demo)
        throw unavailableError(
          "Product media is unavailable until Creative access is configured.",
        );
      return this.createProduct({
        ...command,
        product: {
          name: product.name,
          description: product.description,
          priceDisplay: product.priceDisplay,
        },
      });
    }
    if (!command.transaction)
      throw unavailableError(
        "Product submission requires the authorized workspace transaction.",
      );

    const committed = await mediaService.submitProduct(
      {
        workspaceId: command.workspaceId,
        actorId: command.actorId,
        idempotencyKey: command.idempotencyKey,
        expectedRevision: command.expectedRevision,
        transaction: command.transaction,
      },
      parsed.data,
    );
    return {
      profile: await this.repository.getProfile(
        command.workspaceId,
        command.transaction,
      ),
      result: committed.result,
      committedRevision: committed.revision,
      replayed: committed.replayed,
      [brandMutationDetails]: {
        associated: Boolean(product.photos?.length || product.demo),
      },
    };
  }

  archiveProduct(command: IdempotentCommand & { productId: string }) {
    const parsed = z.string().uuid().safeParse(command.productId);
    if (!parsed.success) throw validationError("Invalid product ID.");
    return this.repository.mutate({
      ...command,
      operation: "product.archive",
      payload: { productId: parsed.data },
      execute: (profile) => {
        const product = profile.products.find(
          (item) => item.id === parsed.data && !item.archivedAt,
        );
        if (!product) throw notFoundError();
        const archived = {
          ...product,
          archivedAt: this.now().toISOString(),
          revision: product.revision + 1,
          updatedAt: this.now().toISOString(),
        };
        return {
          profile: {
            ...profile,
            products: profile.products.map((item) =>
              item.id === product.id ? archived : item,
            ),
          },
          result: archived,
        };
      },
    });
  }

  applyExtraction(
    command: IdempotentCommand & {
      jobId: string;
      jobRevision: number;
      selectedSuggestions: BrandExtractionSuggestion[];
    },
  ) {
    const selectedSchema = z
      .array(
        z
          .object({
            id: z.string().uuid(),
            field: z.enum(["name", "whatYouDo"]),
            value: z.string().max(4000),
            sourceUrl: z.string().url().max(2048),
            retrievedAt: z.string().datetime(),
          })
          .strict(),
      )
      .max(2);
    const selected = selectedSchema.safeParse(command.selectedSuggestions);
    if (
      !selected.success ||
      new Set(selected.data.map((item) => item.id)).size !==
        selected.data.length
    )
      throw validationError("Selected extraction suggestions are invalid.");
    const jobId = z.string().uuid().safeParse(command.jobId);
    if (
      !jobId.success ||
      !Number.isSafeInteger(command.jobRevision) ||
      command.jobRevision < 1
    )
      throw validationError("Refresh job version is invalid.");
    return this.repository.mutate({
      ...command,
      operation: "refresh.apply",
      payload: {
        jobId: jobId.data,
        jobRevision: command.jobRevision,
        selectedSuggestionIds: selected.data.map((item) => item.id),
      },
      execute: (profile) => {
        const currentName = profile.fields.name?.value ?? null;
        const fields = { ...profile.fields };
        for (const suggestion of selected.data) {
          const provenance: Provenance = {
            source: "extraction",
            actorId: command.actorId,
            jobId: jobId.data,
            sourceUrl: suggestion.sourceUrl,
            retrievedAt: suggestion.retrievedAt,
          };
          fields[suggestion.field] = { value: suggestion.value, provenance };
        }
        const nextPronunciation = selected.data.some(
          (suggestion) =>
            suggestion.field === "name" &&
            currentName !== (fields.name?.value ?? null),
        )
          ? invalidatePronunciationConfirmation(profile.pronunciation)
          : profile.pronunciation;
        return {
          profile: { ...profile, fields, pronunciation: nextPronunciation },
          result: {
            selectedSuggestionIds: selected.data.map((item) => item.id),
          },
        };
      },
    });
  }

  async readContext(
    workspaceId: string,
    timezone?: string,
    transaction?: object,
  ): Promise<BrandContext> {
    let selectedTimezone = timezone || "UTC";
    let timezoneSource: "workspace" | "utc-fallback" = timezone
      ? "workspace"
      : "utc-fallback";
    try {
      new Intl.DateTimeFormat("en", { timeZone: selectedTimezone }).format(
        this.now(),
      );
    } catch {
      selectedTimezone = "UTC";
      timezoneSource = "utc-fallback";
    }
    const context = await this.repository.readContext(
      workspaceId,
      selectedTimezone,
      transaction,
    );
    return { ...context, timezoneSource };
  }
}
