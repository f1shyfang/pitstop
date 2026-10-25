import { z } from "zod";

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
  .strict();

export const createVariantSchema = z
  .object({
    parentVariantId: z.string().uuid().optional(),
    input: z.record(z.string(), z.unknown()).default({}),
    script: z.string().trim().max(10_000).optional(),
    language: z.enum(["en", "es", "fr", "de"]).default("en"),
  })
  .strict();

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
  unsafe<T extends Record<string, unknown>>(query: string, values?: readonly unknown[]): Promise<T[]>;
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
};

export type CreativeVariantRecord = {
  id: string;
  creativeId: string;
  parentVariantId: string | null;
  lifecycle: "draft";
  input: Record<string, unknown>;
  inputHash: string;
  scriptId: string | null;
  createdAt: string;
};

export interface CreativeRepository {
  createCreative(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
    input: CreateCreative,
  ): Promise<CreativeRecord>;
  updateCreativeTitle(tx: CreativeTransaction, principal: CreativePrincipal, creativeId: string, expectedVersion: number, title: string): Promise<CreativeRecord | null>;
  listCreatives(tx: CreativeTransaction, principal: CreativePrincipal, limit: number): Promise<CreativeRecord[]>;
  createVariant(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
    creativeId: string,
    input: CreateVariant,
  ): Promise<CreativeVariantRecord>;
}

export interface CreativeIdentityPort {
  guardMutation(request: Request): void;
  /** Membership and the read query share one current workspace transaction. */
  withWorkspaceRead<T>(request: Request, run: (principal: CreativePrincipal, tx: CreativeTransaction) => Promise<T>): Promise<T>;
  /** Implemented with Identity's workspace-lock-first mutation transaction. */
  withWorkspaceMutation<T>(
    request: Request,
    required: "member" | "owner",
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
  constructor() {
    super("Creative changed. Refresh and try again.");
    this.name = "CreativeConflictError";
  }
}

export class CreativeUnavailableError extends Error {
  constructor() {
    super("Creative storage is not configured.");
    this.name = "CreativeUnavailableError";
  }
}
