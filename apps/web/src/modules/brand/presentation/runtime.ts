import "server-only";
import type { BrandService } from "../application/brand-service";
import type { Actor } from "../application/brand-repository";
import { unavailableError } from "../domain/errors";

export type AuthorizedBrandRequest = { actor: Actor; workspaceId: string; timezone?: string };

/** Identity owns implementation: resolve membership/workspace per request and
 * run the callback on the same AppTx as the membership read or locked mutation. */
export interface BrandIdentityPort {
  identityRoute<T>(handler: (request: Request) => Promise<T>): (request: Request) => Promise<Response>;
  guardMutation(request: Request): void;
  toApiError(error: { code: string; message: string; status: number }): Error;
  withAuthorizedRead<T>(request: Request, workspaceId: string, required: "member", run: (transaction: object, context: AuthorizedBrandRequest) => Promise<T>): Promise<T>;
  withWorkspaceMutation<T>(request: Request, workspaceId: string, required: "member", run: (transaction: object, context: AuthorizedBrandRequest) => Promise<T>): Promise<T>;
}

/** Creative owns media readiness, association fencing and private previews. */
export interface BrandMediaPort {
  assertReady(workspaceId: string, assetId: string, usage: string): Promise<{ assetId: string; version: string }>;
  isUsable(workspaceId: string, assetId: string, version: string): Promise<boolean>;
}

export type BrandRefreshJobView = {
  id: string;
  status: string;
  jobRevision: number;
  baseKnowledgeRevision: number;
  websiteSnapshot: string;
  suggestions: unknown;
  errorCode: string | null;
};

/** External extraction must use the hardened transport and a durable runner. */
export interface BrandRefreshJobPort {
  get(workspaceId: string, jobId: string, transaction: object): Promise<BrandRefreshJobView>;
  findReceipt(transaction: object, input: { workspaceId: string; actorId: string; idempotencyKey: string; operation: string; expectedRevision: number; payload: unknown }): Promise<unknown | undefined>;
  storeReceipt(transaction: object, input: { workspaceId: string; actorId: string; idempotencyKey: string; operation: string; expectedRevision: number; payload: unknown; response: unknown }): Promise<void>;
  markApplied(transaction: object, input: { workspaceId: string; jobId: string; jobRevision: number }): Promise<void>;
  dismiss(transaction: object, input: { workspaceId: string; jobId: string; jobRevision: number }): Promise<void>;
}

export interface BrandExtractionPort extends BrandRefreshJobPort {
  readonly adapterVersion: string;
  enqueue(input: { workspaceId: string; actorId: string; expectedRevision: number; idempotencyKey: string; transaction: object }): Promise<{ jobId: string; replayed: boolean }>;
}

/** Must validate brand.jobs.run service capability and recheck initiator membership. */
export interface BrandRefreshRunnerPort {
  run(request: Request, maxJobs: number): Promise<{ claimed: number; succeeded: number; failed: number; fenced: number }>;
}

export type BrandComposition = {
  identity: BrandIdentityPort;
  service: BrandService;
  media?: BrandMediaPort;
  extraction?: BrandExtractionPort;
  refreshRunner?: BrandRefreshRunnerPort;
};

const runtimeKey = Symbol.for("slowlane.brand.composition");
type BrandGlobal = typeof globalThis & { [runtimeKey]?: BrandComposition };

/** Called by server-only application composition after Identity contracts exist. */
export function installBrandComposition(composition: BrandComposition): void {
  (globalThis as BrandGlobal)[runtimeKey] = composition;
}

export function getBrandComposition(): BrandComposition {
  const composition = (globalThis as BrandGlobal)[runtimeKey];
  if (!composition) throw unavailableError("Brand backend composition is not configured.");
  return composition;
}
