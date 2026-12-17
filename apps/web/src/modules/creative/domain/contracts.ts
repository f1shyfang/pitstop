import { z } from "zod";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  hasExactSlideSelection,
  slideCompositionSchema,
} from "./slideshow-draft";
import {
  staticTextCompositionSchema,
  staticTextInputSchema,
} from "./static-text-draft";
import type { VariantCreationReceipt } from "./variant-creation";
import {
  type DraftWritingLanguage,
  optionLanguage,
  writingLanguageSchema,
} from "./writing-language";

export const creativeModeSchema = z.enum([
  "slideshow",
  "ai:image",
  "ai:video",
  "video",
  "image",
]);

export const createCreativeSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    formatKey: z.string().trim().min(1).max(120),
    modeKey: creativeModeSchema,
    origin: z.record(z.string(), z.unknown()).default({}),
  })
  .strict()
  .refine(
    (input) => input.formatKey !== "wall-of-text" || input.modeKey === "image",
    { message: "Wall of Text drafts use image mode.", path: ["modeKey"] },
  );

const draftAsset = z.strictObject({
  assetId: z.uuid().toLowerCase(),
  version: z.number().int().positive(),
});
const draftSet = z.strictObject({
  setId: z.uuid().toLowerCase(),
  version: z.number().int().positive(),
  members: z.array(draftAsset).min(1).max(100),
});

// Incomplete drafts may omit media. Supplied references must identify one
// exact selection, even if the rest of the format is still unfinished.
const draftInput = z
  .looseObject({
    media: z.array(draftAsset).max(10).optional(),
    sets: z.array(draftSet).max(10).optional(),
    slideComposition: slideCompositionSchema.optional(),
    staticTextComposition: staticTextCompositionSchema.optional(),
  })
  .refine(({ media = [], sets = [] }) => {
    const assets = [...media, ...sets.flatMap((set) => set.members)];
    return (
      new Set(sets.map((set) => set.setId)).size === sets.length &&
      new Set(assets.map((asset) => asset.assetId)).size === assets.length
    );
  }, "Media and set references must be unique.")
  .refine(
    (input) =>
      !input.slideComposition ||
      (input.formatKey === "slideshow" &&
        input.modeKey === "slideshow" &&
        hasExactSlideSelection(input.slideComposition, input)),
    "Slide compositions require an exact slideshow source selection.",
  );

export const createVariantSchema = z
  .object({
    creationId: z
      .uuid()
      .transform((value) => value.toLowerCase())
      .optional(),
    parentVariantId: z.string().uuid().optional(),
    input: draftInput.default({}),
    script: z.string().trim().max(10_000).optional(),
    language: writingLanguageSchema.optional(),
    languagePreference: z
      .strictObject({
        language: writingLanguageSchema,
        version: z.number().int().positive().max(2_147_483_647),
      })
      .optional(),
  })
  .strict()
  .refine(
    ({
      language,
      languagePreference,
      input,
      creationId,
      parentVariantId,
      script,
    }) => {
      if (
        Object.hasOwn(input, "staticTextComposition") &&
        (script !== undefined ||
          !staticTextInputSchema.safeParse(input).success)
      )
        return false;
      if (creationId && !parentVariantId) return false;
      if (language && languagePreference) return false;
      // Only the server can attach provenance. Older clients may have sent
      // their explicit choice solely in the options.
      if (
        Object.hasOwn(input, "writingLanguage") ||
        Object.hasOwn(input, "creationReceipt")
      )
        return false;
      const option = optionLanguage(input);
      return (
        option !== null &&
        (!option ||
          option === (language ?? languagePreference?.language ?? option))
      );
    },
  );

export type CreateCreative = z.infer<typeof createCreativeSchema>;
export type CreateVariant = z.infer<typeof createVariantSchema>;

/** Produced by Identity after checking current membership and permissions. */
export type CreativePrincipal = {
  actorId: string;
  workspaceId: string;
  permissions: ReadonlySet<"read" | "write" | "generate" | "archive">;
};

/** Query surface bound to the shared Identity workspace transaction. */
export interface CreativeTransaction {
  /** Present only for Identity-owned application transactions. */
  appTx?: AppTx;
  workspaceContext?: WorkspaceContext;
  unsafe<T extends Record<string, unknown>>(
    query: string,
    values?: readonly unknown[],
  ): Promise<T[]>;
  audit?(event: {
    action: string;
    targetType: string;
    targetId: string;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}

export type CreativeRecord = {
  id: string;
  workspaceId: string;
  title: string;
  formatKey: string;
  modeKey: z.infer<typeof creativeModeSchema>;
  origin: Record<string, unknown>;
  version: number;
  createdAt: string;
  updatedAt?: string;
  latestJob?: {
    id: string;
    executionState: string;
    settlementState: string;
    hasVerifiedOutput: boolean;
  } | null;
};

export type CreativeVariantRecord = {
  id: string;
  creativeId: string;
  parentVariantId: string | null;
  lifecycle: "draft" | "queued" | "running" | "ready" | "failed" | "archived";
  input: Record<string, unknown>;
  inputHash: string;
  writingLanguage?: DraftWritingLanguage;
  creationReceipt?: VariantCreationReceipt;
  replayed?: boolean;
  scriptId: string | null;
  createdAt: string;
  version?: number;
  submittedInput?: Record<string, unknown> | null;
  resultManifest?: Record<string, unknown> | null;
  /** Local attachment marker only; not generation or distribution readiness. */
  customAttachmentId?: string;
  script?: {
    id: string;
    revision: number;
    language: string;
    body: Record<string, unknown>;
  } | null;
  annotation?: {
    revisionId: string;
    revision: number;
    caption: string;
    feedback: string | null;
    headVersion: number;
    createdAt: string;
  } | null;
  job?: { id: string; executionState: string; settlementState: string } | null;
};

export type CreativeListQuery = {
  limit: number;
  search?: string;
  kind?: "image" | "video" | "slideshow";
  formatKey?: string;
  cursor?: { createdAt: string; id: string };
};
export type CreativeListResult = {
  creatives: CreativeRecord[];
  nextCursor: { createdAt: string; id: string } | null;
};

export interface CreativeRepository {
  createCreative(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
    input: CreateCreative,
  ): Promise<CreativeRecord>;
  updateCreativeTitle(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
    creativeId: string,
    expectedVersion: number,
    title: string,
  ): Promise<CreativeRecord | null>;
  getCreative(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
    creativeId: string,
  ): Promise<CreativeRecord | null>;
  archiveCreative(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
    creativeId: string,
    expectedVersion: number,
  ): Promise<CreativeRecord | null>;
  listVariants(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
    creativeId: string,
  ): Promise<CreativeVariantRecord[] | null>;
  listCreatives(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
    query: CreativeListQuery,
  ): Promise<CreativeListResult>;
  createVariant(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
    creativeId: string,
    input: CreateVariant,
  ): Promise<CreativeVariantRecord>;
}

export interface CreativeIdentityPort {
  guardMutation(request: Request, options?: { maxBytes: number }): void;
  /** Membership and the read query share one current workspace transaction. */
  withWorkspaceRead<T>(
    request: Request,
    run: (principal: CreativePrincipal, tx: CreativeTransaction) => Promise<T>,
  ): Promise<T>;
  /** Implemented with Identity's workspace-lock-first mutation transaction. */
  withWorkspaceMutation<T>(
    request: Request,
    required: "member" | "owner",
    run: (principal: CreativePrincipal, tx: CreativeTransaction) => Promise<T>,
  ): Promise<T>;
  /** Consumer-owned consistent snapshot + durable intent transaction. */
  withWorkspaceSnapshot?<T>(
    request: Request,
    run: (principal: CreativePrincipal, tx: CreativeTransaction) => Promise<T>,
  ): Promise<T>;
}

export class CreativeAuthorizationError extends Error {
  constructor() {
    super("Creative access is unavailable for this workspace.");
    this.name = "CreativeAuthorizationError";
  }
}

export class CreativeNotFoundError extends Error {
  constructor() {
    super("Creative not found.");
    this.name = "CreativeNotFoundError";
  }
}

export class CreativeConflictError extends Error {
  constructor(message = "Creative changed. Refresh and try again.") {
    super(message);
    this.name = "CreativeConflictError";
  }
}

export class CreativeUnavailableError extends Error {
  constructor() {
    super("Creative storage is not configured.");
    this.name = "CreativeUnavailableError";
  }
}
