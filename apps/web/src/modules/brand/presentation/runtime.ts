import "server-only";
import type { ErrorCode } from "@/lib/api/contracts";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { getDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  BrandMediaService,
  type BrandReadyAssociationPort,
} from "../application/brand-media-service";
import type { Actor } from "../application/brand-repository";
import type { BrandService } from "../application/brand-service";
import { BrandService as BrandServiceImpl } from "../application/brand-service";
import { unavailableError } from "../domain/errors";
import { DurableBrandRefreshRunner } from "../infrastructure/brand-refresh-runner";
import { createCreativeReadyAssociationAdapter } from "../infrastructure/creative-ready-association-adapter";
import { DrizzleBrandMediaRepository } from "../infrastructure/drizzle-brand-media-repository";
import {
  type BrandDatabase,
  DrizzleBrandRepository,
} from "../infrastructure/drizzle-brand-repository";
import {
  BrandRefreshJobs,
  DurableBrandExtractionPort,
  type RefreshEnqueueResult,
} from "../infrastructure/refresh-jobs";
import { createSafeWebsiteExtractor } from "../infrastructure/safe-website-extractor";
import { registerBrandAuditActions } from "./audit";

export type AuthorizedBrandRequest = {
  actor: Actor;
  workspaceId: string;
  timezone?: string;
};

/** Identity owns implementation: resolve membership/workspace per request and
 * run the callback on the same AppTx as the membership read or locked mutation. */
export interface BrandIdentityPort {
  identityRoute<T>(
    handler: (request: Request) => Promise<T>,
  ): (request: Request) => Promise<Response>;
  guardMutation(request: Request, options?: { maxBytes?: number }): void;
  toApiError(error: {
    code: string;
    message: string;
    status: number;
    fields?: Record<string, string>;
  }): Error;
  withAuthorizedRead<T>(
    request: Request,
    workspaceId: string,
    required: "member",
    run: (transaction: AppTx, context: AuthorizedBrandRequest) => Promise<T>,
  ): Promise<T>;
  withWorkspaceMutation<T>(
    request: Request,
    workspaceId: string,
    required: "member",
    run: (transaction: AppTx, context: AuthorizedBrandRequest) => Promise<T>,
  ): Promise<T>;
}

/** Brand association service calls the Creative transaction-safe port. */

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
  get(
    workspaceId: string,
    jobId: string,
    transaction: object,
  ): Promise<BrandRefreshJobView>;
  findReceipt(
    transaction: object,
    input: {
      workspaceId: string;
      actorId: string;
      idempotencyKey: string;
      operation: string;
      expectedRevision: number;
      payload: unknown;
    },
  ): Promise<unknown | undefined>;
  storeReceipt(
    transaction: object,
    input: {
      workspaceId: string;
      actorId: string;
      idempotencyKey: string;
      operation: string;
      expectedRevision: number;
      payload: unknown;
      response: unknown;
    },
  ): Promise<void>;
  markApplied(
    transaction: object,
    input: { workspaceId: string; jobId: string; jobRevision: number },
  ): Promise<void>;
  dismiss(
    transaction: object,
    input: { workspaceId: string; jobId: string; jobRevision: number },
  ): Promise<void>;
}

export interface BrandExtractionPort extends BrandRefreshJobPort {
  readonly adapterVersion: string;
  enqueue(input: {
    workspaceId: string;
    actorId: string;
    expectedRevision: number;
    idempotencyKey: string;
    transaction: object;
  }): Promise<RefreshEnqueueResult>;
}

/** Must validate brand.jobs.run service capability and recheck initiator membership. */
export interface BrandRefreshRunnerPort {
  run(
    request: Request,
    maxJobs: number,
  ): Promise<{
    claimed: number;
    succeeded: number;
    failed: number;
    fenced: number;
  }>;
}

export type BrandComposition = {
  identity: BrandIdentityPort;
  service: BrandService;
  mediaService?: BrandMediaService;
  extraction?: BrandExtractionPort;
  refreshRunner?: BrandRefreshRunnerPort;
};

export function createBrandMediaService(
  readyAssociation?: BrandReadyAssociationPort,
) {
  return new BrandMediaService(
    new DrizzleBrandMediaRepository(),
    readyAssociation,
  );
}

function createIdentityAdapter(): BrandIdentityPort {
  return {
    identityRoute,
    guardMutation,
    toApiError: ({ code, message, status, fields }) =>
      new IdentityError(code as ErrorCode, message, status, fields),
    withAuthorizedRead: async (request, workspaceId, required, run) => {
      const actor = await requireActor();
      return withWorkspaceMutation(
        actor,
        workspaceId,
        required,
        (transaction, context) =>
          run(transaction, {
            actor: {
              userId: actor.userId,
              role: context.role,
              clerkUserId: actor.clerkUserId,
              sessionId: actor.sessionId,
            } satisfies Actor,
            workspaceId: context.workspaceId,
          }),
      );
    },
    withWorkspaceMutation: async (_request, workspaceId, required, run) => {
      const actor = await requireActor();
      return withWorkspaceMutation(
        actor,
        workspaceId,
        required,
        (transaction, context) =>
          run(transaction, {
            actor: {
              userId: actor.userId,
              role: context.role,
              clerkUserId: actor.clerkUserId,
              sessionId: actor.sessionId,
            } satisfies Actor,
            workspaceId: context.workspaceId,
          }),
      );
    },
  };
}

function createProductionComposition(): BrandComposition {
  registerBrandAuditActions();
  // Brand's tables are supplied by its domain migration; the shared AppDb
  // client executes the Brand Drizzle table objects through this single cast.
  const db = getDb() as unknown as BrandDatabase;
  const repository = new DrizzleBrandRepository(db);
  const jobs = new BrandRefreshJobs(db);
  const extractor = createSafeWebsiteExtractor();
  let runnerConfigured =
    process.env.BRAND_REFRESH_SCHEDULE_CONFIGURED === "true";
  if (runnerConfigured) {
    try {
      serviceCapabilityForCli("brand.jobs.run");
    } catch {
      runnerConfigured = false;
    }
  }
  return {
    identity: createIdentityAdapter(),
    service: new BrandServiceImpl(repository),
    mediaService: createBrandMediaService(
      createCreativeReadyAssociationAdapter(),
    ),
    // Do not accept work that cannot be drained by the authenticated runner.
    extraction: runnerConfigured
      ? new DurableBrandExtractionPort(jobs)
      : undefined,
    // Keep refresh admission unavailable until the authenticated service
    // capability is configured. This is not evidence that a production
    // schedule exists; schedule setup is an explicit deployment operation.
    refreshRunner: runnerConfigured
      ? new DurableBrandRefreshRunner(jobs, (website) =>
          extractor.extract(website),
        )
      : undefined,
  };
}

const runtimeKey = Symbol.for("slowlane.brand.composition");
type BrandGlobal = typeof globalThis & { [runtimeKey]?: BrandComposition };

/** Explicit test override; production routes use the lazy real composition below. */
export function installBrandCompositionForTests(
  composition: BrandComposition,
): void {
  (globalThis as BrandGlobal)[runtimeKey] = composition;
}

export function resetBrandCompositionForTests(): void {
  delete (globalThis as BrandGlobal)[runtimeKey];
}

export function getBrandComposition(): BrandComposition {
  // The shared audit registry is module-local while this composition survives
  // hot reloads on globalThis. Re-register against the current module instance
  // even when the production composition itself is already cached.
  registerBrandAuditActions();
  const installed = (globalThis as BrandGlobal)[runtimeKey];
  if (installed) return installed;
  try {
    const composition = createProductionComposition();
    (globalThis as BrandGlobal)[runtimeKey] = composition;
    return composition;
  } catch {
    throw unavailableError("Brand backend composition is not configured.");
  }
}
