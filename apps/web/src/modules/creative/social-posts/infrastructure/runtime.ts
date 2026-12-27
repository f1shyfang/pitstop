import "server-only";
import { datasetConfiguration } from "@repo/env/datasets";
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
import { createSocialRetrieval } from "../application/rag-preparation";
import {
  authorizeOperationSource,
  authorizeRunStatus,
  currentAccess,
  type SourcePolicy,
} from "../application/source-authorization";
import { canonical, hash } from "../domain/context";
import {
  type Context,
  type Platform,
  SocialPostError,
  type SocialRequestKey,
} from "../domain/contracts";
import { socialModelIdentity } from "../domain/model-identity";
import { createSocialTextRunner, socialTextKey } from "../domain/operations";
import { createSocialTextModel, type ModelManifest } from "./ai";
import { loadSocialModelConfig } from "./model-runtime";
import { checkSocialStorage, deployment, socialModeHealth } from "./readiness";
import { createSocialReceipts } from "./social-receipts";
import { createSocialReconciler } from "./social-reconciliation";
import {
  loadOperationSource,
  type PreparationInput,
  type SocialWork,
  saveOperationSource,
} from "./source-repository";

type Access = SocialAccess | SocialDispatchAccess;
function optionalRetrieval(
  manifest: ModelManifest,
  service?: ServiceCapability,
) {
  try {
    const adapter = createSocialRetrieval(manifest, service);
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

// Bind the settlement version before a provider can be called. There is
// no delivery receipt yet at quote time. Retain only noncontent identifiers.
const pinAction = "creative.social_settlement_policy.pinned";
function pin(binding: SocialOperationBinding, settlementPolicyVersion: string) {
  const {
    actorId,
    inputHash,
    requestHash,
    modelManifestVersion,
    stagePlanVersion,
    policyVersion,
  } = binding;
  return {
    actorId,
    inputHash,
    requestHash,
    modelManifestVersion,
    stagePlanVersion,
    settlementPolicyVersion,
    policyVersion,
  };
}
async function requirePinnedPolicy(
  tx: AppTx,
  id: SocialOperationId,
  settlementVersion: string,
) {
  const [row] = await tx.execute(sql`
    SELECT 1 FROM creative_social_operation_bindings b
    WHERE b.workspace_id=${id.workspaceId} AND b.actor_id=${id.actorId} AND b.operation_id=${id.operationId}
    AND (EXISTS (
      SELECT 1 FROM identity_audit_events e WHERE e.id=b.quote_id AND e.workspace_id=b.workspace_id
      AND e.actor_kind='system' AND e.action=${pinAction} AND e.target_type='social_operation' AND e.target_id=b.operation_id
      AND e.metadata=jsonb_build_object('actorId',b.actor_id,'inputHash',b.input_hash,'requestHash',b.request_hash,
        'modelManifestVersion',b.model_manifest_version,'stagePlanVersion',b.stage_plan_version,
        'settlementPolicyVersion',${settlementVersion}::text,'policyVersion',b.policy_version)
      FOR SHARE OF e)
      OR (
        b.policy_version NOT LIKE 'v2@%'
        AND NOT EXISTS (SELECT 1 FROM identity_audit_events e WHERE e.id=b.quote_id)
        AND EXISTS (
          SELECT 1 FROM creative_social_delivery_receipts r
          JOIN creative_social_text_operations o USING(workspace_id,actor_id,operation_id,reservation_id)
          WHERE (r.workspace_id,r.actor_id,r.operation_id,r.reservation_id)=(b.workspace_id,b.actor_id,b.operation_id,b.reservation_id)
          AND r.purpose=b.purpose AND r.input_hash=b.input_hash AND r.request_hash=b.request_hash
          AND r.settlement_policy_version=${settlementVersion}
          AND r.operation_version<=(o.state->>'version')::integer
          FOR SHARE OF r
        )
      ))
    FOR SHARE OF b`);
  if (!row) throw new SocialPostError("SETTLEMENT_POLICY_UNAVAILABLE", 503);
}

export function socialServices(
  platform: Platform,
  service?: ServiceCapability,
) {
  const cfg = deployment();
  const settings = loadSocialModelConfig(platform);
  if (!settings) return unavailable();
  const { manifest, pins } = settings;
  if (!manifest.generationServedId || !manifest.checkerServedId)
    return unavailable();
  const model = createSocialTextModel(settings);
  const approved = createSocialReceipts({
    platform,
    settlementPolicyVersion: cfg.settlementPolicyVersion,
    stagePlanVersion: cfg.stagePlanVersion,
    manifest: {
      ...manifest,
      generationServedId: manifest.generationServedId,
      checkerServedId: manifest.checkerServedId,
    },
  });
  const requirePolicy = (tx: AppTx, id: SocialOperationId) =>
    requirePinnedPolicy(tx, id, cfg.settlementPolicyVersion);
  // Cancellation and watchdog expiry can issue a receipt without dispatch.
  // Never re-label an existing hold with the current deployment's version.
  const receipts = {
    ...approved,
    async issue(tx: AppTx, id: SocialOperationId, version: number) {
      await requirePolicy(tx, id);
      return approved.issue(tx, id, version);
    },
  };
  const settlement = createSocialSettlement(receipts);
  const retrieval = model.available(platform, "rag")
    ? optionalRetrieval(manifest, service)
    : undefined;
  const policy: SourcePolicy = {
    manifest,
    stagePlanVersion: cfg.stagePlanVersion,
    policyVersion: `v2@${cfg.policyVersion}`,
    pins,
    inputBudgeter: settings.inputBudgeter,
    retrieval: retrieval?.sources,
  };
  if (policy.policyVersion.length > 200) unavailable();
  // Local configuration only. Health and live authority are independent
  // gates. Post-embedding work must not require a second unused allowance.
  const modeReady = (mode: SocialMode) => {
    if (!model.available(platform, mode)) return false;
    try {
      socialModelIdentity(manifest, mode, pins);
      if (mode === "brand_only") return true;
      if (!retrieval) return false;
      const config = datasetConfiguration();
      return (
        config.enabled === "true" &&
        config.embeddingModel === manifest.embeddingServedId &&
        config.maxAiCalls > 0
      );
    } catch {
      return false;
    }
  };
  const gates = async (
    tx: AppTx,
    access: Access,
    mode: SocialMode,
    selection: SocialSelection,
    preparing = false,
    exclusions: string[] = [],
  ) => {
    if (
      platform !== selection.platform ||
      access.permission !== "generate" ||
      !modeReady(mode) ||
      !(await socialModeHealth(tx, access.workspaceId, platform, mode, policy))
    )
      unavailable();
    if (
      mode === "rag" &&
      preparing &&
      !(await retrieval?.canRetrieve(tx, access, selection, exclusions))
    )
      unavailable();
  };
  return {
    policy,
    model,
    receipts,
    settlement,
    retrieval,
    gates,
    modeReady,
    requirePolicy,
    settlementPolicyVersion: cfg.settlementPolicyVersion,
  };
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
    exclusions: string[] = [],
  ) => gates(tx, access, mode, selection, preparing, exclusions);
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
    pins: policy.pins,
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
    pins: policy.pins,
    receipts,
    reconcile: createSocialReconciler(getDb(), service),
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
      await services.requirePolicy(tx, id);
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
  const { modeReady, policy, retrieval, billing, runner } = runtime;
  const enabled: SocialMode[] = [];
  for (const mode of ["brand_only", "rag"] as const) {
    if (
      modeReady(mode) &&
      (await socialModeHealth(
        tx,
        access.workspaceId,
        selection.platform,
        mode,
        policy,
      ))
    )
      enabled.push(mode);
  }
  if (!enabled.length) return unavailable();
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
      return enabled.filter((mode) => modes.includes(mode));
    },
    async canRetrieve() {
      if (!retrieval || !enabled.includes("rag")) return false;
      try {
        return await retrieval.canRetrieve(tx, access, selection);
      } catch (error) {
        if (error instanceof IdentityError) throw error;
        return false;
      }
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

function conflict(): never {
  throw new SocialPostError("IDEMPOTENCY_CONFLICT");
}

type Stored = Awaited<ReturnType<typeof loadOperationSource>>;
async function priorSource(tx: AppTx, id: SocialOperationId) {
  const [found] =
    await tx.execute(sql`SELECT 1 FROM creative_social_operation_bindings
    WHERE workspace_id=${id.workspaceId} AND actor_id=${id.actorId} AND operation_id=${id.operationId}`);
  return found ? loadOperationSource(tx, id) : null;
}

// A binding exists as soon as a quote is issued, before a job or reservation.
// Verify the immutable funding coordinates before returning either kind of replay.
async function verifiedQuote(
  tx: AppTx,
  id: SocialOperationId,
  { binding: b }: Stored,
  key: SocialRequestKey,
  billing: ReturnType<typeof createSocialBillingPort>,
) {
  const { workspaceId, actorId, operationId } = id;
  const { purpose, contextId, inputHash, use, target } = key;
  const requestHash = hash({
    ...id,
    purpose,
    contextId,
    inputHash,
    use,
    target,
  });
  if (
    b.workspaceId !== workspaceId ||
    b.actorId !== actorId ||
    b.operationId !== operationId ||
    b.purpose !== purpose ||
    b.contextId !== contextId ||
    b.inputHash !== inputHash ||
    b.requestHash !== requestHash
  )
    conflict();
  if (!b.reservationId) {
    // Billing locks the funding account before checking the original quote.
    // Only an accepted operation can replay without current funding.
    const { quoteId, units, expiresAt } = await billing.quote(
      tx,
      key,
      b.quoteId,
    );
    return { operationId, quoteId, units, expiresAt };
  }
  const action =
    purpose === "full"
      ? "generate"
      : purpose === "recovery_prepare"
        ? "prepare"
        : purpose;
  const [row] = await tx.execute<{ units: string; expiresAt: string }>(sql`
    SELECT q.units::text AS units,q.expires_at AS "expiresAt" FROM billing_quotes q
    WHERE q.id=${b.quoteId} AND q.actor_id=${actorId} AND q.workspace_id=${workspaceId}
      AND q.action=${`creative.social.${action}`} AND q.input_hash=${hash({ requestHash })}
      AND q.accepted_operation_id::text=${b.reservationId}
      AND EXISTS (
        SELECT 1 FROM billing_operations f JOIN creative_social_text_operations o ON o.reservation_id=f.id::text
        WHERE f.id=q.accepted_operation_id AND f.quote_id=q.id AND f.account_id=q.account_id
          AND f.action=q.action AND f.payload_hash=q.input_hash AND f.actor_id=q.actor_id AND f.workspace_id=q.workspace_id
          AND o.workspace_id=${workspaceId} AND o.actor_id=${actorId} AND o.operation_id=${operationId})
    FOR SHARE OF q`);
  if (!row) conflict();
  return {
    operationId,
    quoteId: b.quoteId,
    units: row.units,
    expiresAt: new Date(row.expiresAt).toISOString(),
  };
}
async function boundWork(
  tx: AppTx,
  access: SocialAccess,
  id: SocialOperationId,
  source: Stored,
) {
  const { context, work, binding } = source;
  const rt = socialRuntime(access, context.brief.platform);
  const key = socialTextKey(
    access,
    id.operationId,
    context,
    work,
    rt.model.manifest,
    rt.policy.pins,
  );
  const quote = await verifiedQuote(tx, id, source, key, rt.billing);
  const existing = await rt.runner.lookup(tx, key);
  if (
    !!existing !== !!binding.reservationId ||
    (existing &&
      (existing.id !== id.operationId || existing.purpose !== work.purpose))
  )
    conflict();
  if (
    existing?.phase === "completed" &&
    (work.purpose === "full" || work.purpose === "refine")
  ) {
    // Do not require a published refinement's parent to still be a head.
    // GET resolves current heads and checks under the live source guard.
    await authorizeRunStatus(tx, access, id, rt.policy);
    return { rt, key, quote, existing: { ...existing, checks: {} } };
  }
  await rt.authorize(tx, id);
  if (!existing) {
    await rt.requirePolicy(tx, id);
    await rt.ensureMode(
      tx,
      context.mode,
      context.brief,
      work.purpose === "prepare",
      context.exclusions,
    );
  }
  return { rt, key, quote, existing };
}

// Called before a generation quote resolves a *new* revision target.
export async function replayGenerationQuote(
  tx: AppTx,
  access: SocialAccess,
  operationId: string,
  contextId: string,
  refine?: {
    revisionId: string;
    expectedSelectionVersion: number;
    instruction: string;
    processing: "allowed";
  },
) {
  await currentAccess(tx, access, true);
  const id = operationIdentity(access, operationId);
  const source = await priorSource(tx, id);
  if (!source) return null;
  const { work, context } = source;
  if (
    context.id !== contextId ||
    (refine
      ? work.purpose !== "refine" ||
        work.revisionId !== refine.revisionId ||
        work.expectedSelectionVersion !== refine.expectedSelectionVersion ||
        work.refinement.instruction !== refine.instruction ||
        work.refinement.processing !== refine.processing
      : work.purpose !== "full" || work.setId !== operationId)
  )
    conflict();
  return (await boundWork(tx, access, id, source)).quote;
}

export async function quoteSocialWork(
  tx: AppTx,
  access: SocialAccess,
  operationId: string,
  context: Context | PreparationInput,
  work: SocialWork,
) {
  await currentAccess(tx, access, true);
  const id = operationIdentity(access, operationId);
  const previous = await priorSource(tx, id);
  if (previous) {
    if (
      canonical(previous.work) !== canonical(work) ||
      canonical(previous.context) !== canonical(context)
    )
      conflict();
    return (await boundWork(tx, access, id, previous)).quote;
  }
  const runtime = socialRuntime(access, context.brief.platform);
  await runtime.ensureMode(
    tx,
    context.mode,
    context.brief,
    work.purpose === "prepare",
    context.exclusions,
  );
  const key = socialTextKey(
    access,
    operationId,
    context,
    work,
    runtime.model.manifest,
    runtime.policy.pins,
  );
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
  await tx.execute(sql`INSERT INTO identity_audit_events(id,workspace_id,actor_kind,action,target_type,target_id,metadata)
    VALUES (${quote.quoteId},${id.workspaceId},'system',${pinAction},'social_operation',${operationId},
      ${JSON.stringify(pin(binding, runtime.settlementPolicyVersion))}::jsonb)`);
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
  await currentAccess(tx, access, true);
  const id = operationIdentity(access, operationId);
  const source = await loadOperationSource(tx, id);
  if (source.binding.quoteId !== quoteId) conflict();
  const { rt, key, existing } = await boundWork(tx, access, id, source);
  if (existing) return existing;
  return rt.runner.enqueue(tx, key, source.context, quoteId);
}
