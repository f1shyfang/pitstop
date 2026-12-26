import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { createSocialBillingPort } from "@/modules/billing/application/consumer-contracts";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import { createSocialSettlement } from "@/modules/billing/infrastructure/social-settlement";
import { createSocialBrand } from "@/modules/brand/application/brand-service";
import {
  defaultSelection,
  readBrand,
} from "@/modules/brand/infrastructure/social-generation-evidence";
import { socialIdentity } from "@/modules/identity/application/social-access";
import type {
  SocialAccess,
  SocialDispatchAccess,
  SocialMode,
  SocialOperationBinding,
  SocialOperationId,
  SocialSelection,
} from "../application/ports";
import {
  authorizeOperationSource,
  type SourcePolicy,
} from "../application/source-authorization";
import { canonical } from "../domain/context";
import {
  type Context,
  type Platform,
  SocialPostError,
  type SocialRequestKey,
} from "../domain/contracts";
import { createSocialTextRunner, socialTextKey } from "../domain/operations";
import { createSocialTextModel, type ModelManifest } from "./ai";
import { loadSocialModelConfig } from "./model-runtime";
import { checkSocialStorage, deployment, socialHealth } from "./readiness";
import { createSocialReceipts } from "./social-receipts";
import {
  loadOperationSource,
  type PreparationInput,
  type SocialWork,
  saveOperationSource,
} from "./source-repository";

type RunnerServices = Parameters<typeof createSocialTextRunner>[0];
type Access = SocialAccess | SocialDispatchAccess;
type RetrievalFactory = (
  manifest: ModelManifest,
  service?: ServiceCapability,
) => {
  sources: NonNullable<SourcePolicy["retrieval"]>;
  stage: NonNullable<RunnerServices["retrieval"]>;
  canRetrieve(
    tx: AppTx,
    access: Access,
    selection: SocialSelection,
  ): Promise<boolean>;
};
const hook = Symbol.for("slowlane.social.retrieval.v1");
const registry = globalThis as typeof globalThis & {
  [hook]?: RetrievalFactory;
};
// Only the adapter factory crosses Next bundle boundaries. No actor, model,
// approval or probe result is shared between requests.
export function registerSocialRetrieval(factory: RetrievalFactory) {
  if (!registry[hook])
    Object.defineProperty(registry, hook, { value: factory });
}
function optionalRetrieval(
  manifest: ModelManifest,
  service?: ServiceCapability,
) {
  try {
    const adapter = registry[hook]?.(manifest, service);
    if (
      typeof adapter?.sources?.assertExamples === "function" &&
      typeof adapter.stage?.reserve === "function" &&
      typeof adapter.stage.rank === "function" &&
      typeof adapter.stage.recheck === "function" &&
      typeof adapter.canRetrieve === "function"
    )
      return adapter;
  } catch {
    // A broken optional adapter cannot enable RAG or block text-only work.
  }
  return undefined;
}
function unavailable(): never {
  throw new SocialPostError("FOUNDATION_UNAVAILABLE", 503);
}
function sameActor(access: SocialAccess, id: SocialOperationId) {
  if (
    access.workspaceId !== id.workspaceId ||
    access.actor.userId !== id.actorId
  )
    throw new SocialPostError("NOT_FOUND", 404);
}

export function socialServices(
  platform: Platform,
  service?: ServiceCapability,
) {
  const cfg = deployment();
  const settings = loadSocialModelConfig(platform);
  if (!settings) return unavailable();
  const { manifest } = settings;
  if (!manifest.generationServedId || !manifest.checkerServedId)
    return unavailable();
  const model = createSocialTextModel(settings);
  const receipts = createSocialReceipts({
    settlementPolicyVersion: cfg.settlementPolicyVersion,
    stagePlanVersion: cfg.stagePlanVersion,
    manifest: {
      ...manifest,
      generationServedId: manifest.generationServedId,
      checkerServedId: manifest.checkerServedId,
    },
  });
  const settlement = createSocialSettlement(receipts);
  const retrieval = model.available(platform, "rag")
    ? optionalRetrieval(manifest, service)
    : undefined;
  const policy: SourcePolicy = {
    manifest,
    stagePlanVersion: cfg.stagePlanVersion,
    policyVersion: cfg.policyVersion,
    inputBudgeter: settings.inputBudgeter,
    retrieval: retrieval?.sources,
  };
  const gates = async (
    tx: AppTx,
    access: Access,
    mode: SocialMode,
    selection: SocialSelection,
    preparing = false,
  ) => {
    if (
      platform !== selection.platform ||
      access.permission !== "generate" ||
      !model.available(platform, mode) ||
      !(
        await socialHealth(tx, access.workspaceId, manifest.version)
      )?.enabledModes.includes(mode)
    )
      unavailable();
    if (
      mode === "rag" &&
      (!retrieval ||
        (preparing && !(await retrieval.canRetrieve(tx, access, selection))))
    )
      unavailable();
  };
  return { policy, model, receipts, settlement, retrieval, gates };
}
export function socialRuntime(access: SocialAccess, platform: Platform) {
  const services = socialServices(platform);
  const { policy, receipts, model, retrieval, gates } = services;
  const brand = createSocialBrand(readBrand);
  const { authorization, resolveLookupContext } = createBillingIdentityRuntime({
    actor: async () => access.actor,
  }).consumer;
  const billing = createSocialBillingPort({
    authorization,
    resolveLookupContext,
    resolveEvidence: receipts.resolveEvidence,
  });
  const ensureMode = (
    tx: AppTx,
    mode: SocialMode,
    selection: SocialSelection,
    preparing = false,
  ) => gates(tx, access, mode, selection, preparing);
  const authorize = async (tx: AppTx, id: SocialOperationId) => {
    sameActor(access, id);
    const current = await socialIdentity.authorize(
      tx,
      access,
      access.permission,
    );
    return authorizeOperationSource(tx, current, id, policy);
  };
  const runner = createSocialTextRunner({
    db: getDb(),
    model,
    authorize,
    receipts,
    retrieval: retrieval?.stage,
    billing: {
      reserve: billing.reserve,
      lookup: async (tx, id) => {
        sameActor(access, id);
        const { binding } = await loadOperationSource(tx, id);
        return billing.lookup(tx, { ...binding, actor: access.actor });
      },
    },
  });
  return { ...services, runner, brand, billing, authorize, ensureMode };
}

export function socialWorkerRuntime(
  service: ServiceCapability,
  platform: Platform,
) {
  assertServiceCapability(service, "creative.jobs.run");
  const services = socialServices(platform, service);
  const { policy, receipts, model, retrieval, settlement, gates } = services;
  const runner = createSocialTextRunner({
    db: getDb(),
    model,
    receipts,
    retrieval: retrieval?.stage,
    authorize: async (tx, id) => {
      let access: SocialDispatchAccess;
      try {
        access = await socialIdentity.authorizeDispatch(tx, service, id);
      } catch (error) {
        // A revoked service scope must still stop the worker. A denied
        // initiator only stops their own dispatch, never the whole tenant.
        assertServiceCapability(service, "creative.jobs.run");
        if (
          error instanceof IdentityError &&
          (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")
        )
          throw new SocialPostError("DISPATCH_DENIED", 403);
        throw error;
      }
      const source = await authorizeOperationSource(tx, access, id, policy);
      await gates(tx, access, source.context.mode, source.context.brief);
      return source;
    },
    billing: {
      reserve: async () => {
        throw new SocialPostError("FORBIDDEN", 403);
      },
      lookup: (tx, id) => settlement.lookup(tx, service, id),
    },
  });
  return { ...services, runner };
}

// Called after current Identity authorization, inside the request transaction.
export async function capabilityServices(tx: AppTx, access: SocialAccess) {
  if (access.permission !== "generate") return unavailable();
  const selection = await defaultSelection(tx, access);
  if (!selection) return null;
  const runtime = socialRuntime(access, selection.platform);
  const { model, retrieval, billing, runner } = runtime;
  const health = await socialHealth(
    tx,
    access.workspaceId,
    model.manifest.version,
  );
  if (!health?.enabledModes.length) return unavailable();
  await checkSocialStorage(tx);
  return {
    brand_confirmed_purposes: createSocialBrand(
      async (client, scope, request) => {
        const evidence = await readBrand(client, scope, request);
        return evidence?.platform === selection.platform &&
          canonical(evidence.subject) === canonical(selection.subject)
          ? evidence
          : null;
      },
    ).brand_confirmed_purposes,
    billing_social_actions: billing.billing_social_actions,
    async creative_text_runner() {
      const modes = await runner.creative_text_runner(tx, access);
      return health.enabledModes.filter(
        (mode) =>
          modes.includes(mode) && model.available(selection.platform, mode),
      );
    },
    async canRetrieve() {
      return !!retrieval && retrieval.canRetrieve(tx, access, selection);
    },
  };
}

export function operationIdentity(access: SocialAccess, operationId: string) {
  return {
    workspaceId: access.workspaceId,
    actorId: access.actor.userId,
    operationId,
  };
}

export async function quoteSocialWork(
  tx: AppTx,
  access: SocialAccess,
  operationId: string,
  context: Context | PreparationInput,
  work: SocialWork,
) {
  const { workspaceId, actor } = access;
  const id = operationIdentity(access, operationId);
  const runtime = socialRuntime(access, context.brief.platform);
  await runtime.ensureMode(
    tx,
    context.mode,
    context.brief,
    work.purpose === "prepare",
  );
  const key = socialTextKey(
    { workspaceId, actor },
    operationId,
    context,
    work,
    runtime.model.manifest,
  );
  const [existing] = await tx.execute<{
    quoteId: string;
    inputHash: string;
    units: string;
    expiresAt: string;
  }>(sql`
  SELECT o.quote_id as "quoteId",o.input_hash as "inputHash",q.units::text as units,q.expires_at as "expiresAt"
  FROM creative_social_operation_bindings o JOIN billing_quotes q ON q.id=o.quote_id
  WHERE o.workspace_id=${workspaceId} AND o.actor_id=${id.actorId} AND o.operation_id=${operationId}`);
  if (existing) {
    if (existing.inputHash !== key.inputHash)
      throw new SocialPostError("IDEMPOTENCY_CONFLICT");
    await runtime.authorize(tx, id);
    return {
      operationId,
      quoteId: existing.quoteId,
      units: existing.units,
      expiresAt: new Date(existing.expiresAt).toISOString(),
    };
  }
  const quote = await runtime.billing.quote(tx, key);
  const { brief } = context;
  const binding = {
    ...id,
    contextId: context.id,
    purpose: key.purpose,
    inputHash: key.inputHash,
    use: context.use,
    target: context.target,
    platform: brief.platform,
    subject: brief.subject,
    mode: context.mode,
    briefRevision: brief.revision,
    briefHeadVersion: brief.headVersion,
    bindingVersion: access.bindingVersion,
    modelManifestVersion: context.modelManifestVersion,
    stagePlanVersion: context.stagePlanVersion,
    policyVersion: context.policyVersion,
    quoteId: quote.quoteId,
    requestHash: quote.requestHash,
  } as SocialOperationBinding;
  await saveOperationSource(tx, access, binding, work);
  await runtime.authorize(tx, id);
  return {
    operationId,
    quoteId: quote.quoteId,
    units: quote.units,
    expiresAt: quote.expiresAt,
  };
}
export async function enqueueSocialWork(
  tx: AppTx,
  access: SocialAccess,
  operationId: string,
  quoteId: string,
) {
  const id = operationIdentity(access, operationId);
  const { binding, context, work } = await loadOperationSource(tx, id);
  if (binding.quoteId !== quoteId)
    throw new SocialPostError("IDEMPOTENCY_CONFLICT");
  const rt = socialRuntime(access, context.brief.platform);
  const key: SocialRequestKey = socialTextKey(
    access,
    operationId,
    context,
    work,
    rt.model.manifest,
  );
  if (key.inputHash !== binding.inputHash)
    throw new SocialPostError("IDEMPOTENCY_CONFLICT");
  await rt.authorize(tx, id);
  const existing = await rt.runner.lookup(tx, key);
  if (existing) return existing;
  await rt.ensureMode(
    tx,
    context.mode,
    context.brief,
    work.purpose === "prepare",
  );
  return rt.runner.enqueue(tx, key, context, quoteId);
}
