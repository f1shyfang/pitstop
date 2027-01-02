import { getDb } from "@/lib/db";
import {
  requireServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { createAnnotationService } from "../application/annotations";
import { createCreativeService } from "../application/creative-service";
import {
  createGeneratedOutputDeletionService,
  GeneratedOutputDeletionError,
} from "../application/generated-output-deletion";
import {
  createGenerationRunner,
  createGenerationService,
  type GenerationAccessPort,
  type GenerationBillingPort,
  type GenerationCapabilityPort,
  type GenerationOutputAdmissionPort,
  type GenerationReferenceImagePort,
  type GenerationRenderPort,
  type GenerationRepository,
  type GenerationTerminalSettlementPort,
  GenerationUnavailableError,
  type OutputMaterializer,
} from "../application/generation-jobs";
import type {
  MediaProbePort,
  MediaQuotaPort,
  PrivateObjectStoragePort,
} from "../application/media-service";
import { createScriptService } from "../application/scripts";
import type {
  CreativeIdentityPort,
  CreativeRepository,
} from "../domain/contracts";
import {
  type StudioCapability,
  studioCapabilities,
} from "../domain/studio-catalog";
import { createAnnotationHandlers } from "../presentation/annotation-handlers";
import {
  createCreativeCollectionHandlers,
  createCreativeVariantHandler,
} from "../presentation/creative-handlers";
import { createGeneratedOutputDeletionHandler } from "../presentation/generated-output-deletion-handlers";
import { createGenerationHandlers } from "../presentation/generation-handlers";
import { createCreativeRunnerHandler } from "../presentation/runner-handler";
import { createScriptHandlers } from "../presentation/script-handlers";
import { runSocialBatch } from "../social-posts/infrastructure/social-worker";
import { createAppCreativeSql } from "./app-creative-sql";
import { createBrandReferenceImageMaterializer } from "./brand-reference-image-materializer";
import { createGeneratedOutputDeletionRepository } from "./generated-output-deletion-repository";
import { createPostgresGenerationAccess } from "./generation-access";
import { createGenerationBillingAdapter } from "./generation-billing-adapter";
import { createGenerationFundingQuotePort } from "./generation-funding-quote";
import { createGenerationTerminalRuntime } from "./generation-terminal-runtime";
import { createConfiguredMediaProbe } from "./media/configured-media-probe";
import {
  createCreativeMediaQuotaEvidencePort,
  verifyCreativeMediaRecoveryScope,
} from "./media/media-quota-evidence";
import { createCreativeMediaRuntime } from "./media/media-runtime";
import { createCreativeMediaQuotaTerminalReconciler } from "./media/media-storage-quota-facade";
import type { MediaQuotaTerminalReconciler } from "./media/postgres-media-recovery-repository";
import { createR2GeneratedOutputStorageFromEnv } from "./media/r2-generated-output-storage";
import { createR2PrivateMediaStorageFromEnv } from "./media/r2-private-storage";
import { createRequestMediaQuota } from "./media/request-media-quota";
import { createPrivateOutputMaterializer } from "./output-materializer";
import { postgresAnnotationRepository } from "./postgres-annotation-repository";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";
import { postgresScriptRepository } from "./postgres-script-repository";
import type { GenerationProvider } from "./providers/contracts";
import {
  OPENAI_BRAND_IMAGE_MODEL_KEY,
  OPENAI_BRAND_IMAGE_MODEL_VERSION,
} from "./providers/openai-brand-image-reference";
import { createOpenAIProviderFromEnv } from "./providers/openai-provider";
import { createReplicateProviderFromEnv } from "./providers/replicate-provider";
import { resolveRenderEntryForMode } from "./render/registry";
import { sharedCreativeIdentity } from "./shared-identity";

export type CreativeRuntime = {
  collections: ReturnType<typeof createCreativeCollectionHandlers>;
  variants: ReturnType<typeof createCreativeVariantHandler>;
  generation: ReturnType<typeof createGenerationHandlers>;
  generatedOutputDeletion: ReturnType<
    typeof createGeneratedOutputDeletionHandler
  >;
  annotations: ReturnType<typeof createAnnotationHandlers>;
  scripts: ReturnType<typeof createScriptHandlers>;
  runner: ReturnType<typeof createCreativeRunnerHandler>;
  media: ReturnType<typeof createCreativeMediaRuntime>;
};

/** Project trusted adapter metadata onto the catalog. The registry describes
 * shapes only. A matching row still needs a funded, runnable binding. */
export function studioRuntimeCapabilities(
  input: Pick<
    Parameters<typeof createCreativeRuntime>[0],
    | "capabilities"
    | "renders"
    | "fundingQuotes"
    | "billing"
    | "outputAdmission"
    | "terminalSettlement"
    | "providerFor"
  >,
) {
  async function list(): Promise<StudioCapability[]> {
    const fallback = studioCapabilities();
    try {
      const configured = await input.capabilities.list?.();
      if (
        !configured ||
        typeof input.fundingQuotes?.quote !== "function" ||
        typeof input.billing.reserveForApproval !== "function" ||
        typeof input.outputAdmission?.holdInTransaction !== "function" ||
        typeof input.outputAdmission.prepareInTransaction !== "function" ||
        typeof input.terminalSettlement?.assertHeld !== "function" ||
        typeof input.terminalSettlement.capture !== "function" ||
        typeof input.terminalSettlement.release !== "function"
      )
        return fallback;
      return fallback.map((row) => {
        const matches = configured.filter(
          (candidate) =>
            candidate.formatKey === row.formatKey &&
            candidate.modeKey === row.modeKey,
        );
        if (matches.length !== 1 || matches[0].available !== true) return row;
        const entry = resolveRenderEntryForMode(row);
        const ai = row.formatKey === "ai";
        if (!ai && (!entry || typeof input.renders?.prepare !== "function"))
          return row;
        const operation =
          row.modeKey === "ai:image" || entry?.mime === "image/png"
            ? "image"
            : "video";
        const models = matches[0].models
          .filter(
            (model) =>
              model.operation === operation &&
              model.id.trim() === model.id &&
              model.id.length > 0 &&
              model.id.length <= 120 &&
              model.label.trim() &&
              (!ai || input.providerFor({ operation, model: model.id })),
          )
          .map(({ id, label, operation }) => ({ id, label, operation }));
        if (!models.length) return row;
        return {
          formatKey: row.formatKey,
          modeKey: row.modeKey,
          available: true,
          models,
          options: row.modeKey === "ai:video" ? matches[0].options : [],
        };
      });
    } catch {
      return fallback;
    }
  }
  return {
    list,
    async resolve(request) {
      const row = (await list()).find(
        ({ formatKey, modeKey }) =>
          formatKey === request.formatKey && modeKey === request.modeKey,
      );
      const operation =
        request.operation === "persona_base" && request.formatKey === "ai"
          ? "image"
          : request.operation;
      if (
        row?.available &&
        row.models.some(
          (model) =>
            model.operation === operation && model.id === request.model,
        )
      ) {
        try {
          const capability = await input.capabilities.resolve(request);
          if (
            capability.enabled === true &&
            capability.version.trim() &&
            capability.version.trim() === capability.version &&
            capability.version !== "unavailable"
          )
            return capability;
        } catch {
          // A failed version check cannot authorize a quote.
        }
      }
      return {
        enabled: false,
        version: "unavailable",
        reason: row?.reason ?? "This generation format is unavailable.",
      };
    },
  } satisfies GenerationCapabilityPort;
}

/** Build from the real shared Identity adapters and explicit provider/storage ports. */
export function createCreativeRuntime(input: {
  identity: CreativeIdentityPort;
  creativeRepository: CreativeRepository;
  generationRepository: GenerationRepository;
  access: GenerationAccessPort;
  capabilities: GenerationCapabilityPort;
  renders?: GenerationRenderPort;
  referenceImages?: GenerationReferenceImagePort;
  billing: GenerationBillingPort;
  fundingQuotes?: Parameters<
    typeof createGenerationService
  >[0]["fundingQuotes"];
  pilotActions?: Parameters<typeof createGenerationService>[0]["pilotActions"];
  outputAdmission?: GenerationOutputAdmissionPort;
  terminalSettlement?: GenerationTerminalSettlementPort;
  admitGeneratedOutputDeletion?: Parameters<
    typeof createGeneratedOutputDeletionHandler
  >[0]["admit"];
  providerFor: (input: {
    operation: string;
    model: string;
  }) => GenerationProvider | null;
  materializer: OutputMaterializer;
  authorizeRunner: (
    request: Request,
  ) => Promise<void> | Promise<ReturnType<typeof requireServiceCapability>>;
  socialBatch?: typeof runSocialBatch;
  mediaAdapters?: {
    quotaForRequest?: ((request: Request) => MediaQuotaPort) | null;
    billing?: ReturnType<
      typeof import("@/modules/billing/infrastructure/consumer-runtime").createBillingConsumerRuntime
    >;
    storage?: PrivateObjectStoragePort | null;
    probe?: MediaProbePort | null;
    terminalQuotaReconcile?: MediaQuotaTerminalReconciler;
  };
  logError?: (error: unknown) => void;
}): CreativeRuntime {
  const capabilities = studioRuntimeCapabilities(input);
  const creativeService = createCreativeService(
    input.creativeRepository,
    capabilities,
  );
  const generationService = createGenerationService({
    repository: input.generationRepository,
    access: input.access,
    capabilities,
    referenceImages: input.referenceImages,
    billing: input.billing,
    fundingQuotes: input.fundingQuotes,
    pilotActions: input.pilotActions,
    outputMaterializer: input.materializer,
    outputAdmission: input.outputAdmission,
  });
  const runner = createGenerationRunner({
    renders: input.renders,
    repository: input.generationRepository,
    access: input.access,
    referenceImages: input.referenceImages,
    billing: input.billing,
    terminalSettlement: input.terminalSettlement,
    providerFor: (job) =>
      input.providerFor({
        operation: job.operation,
        model: String(job.inputSnapshot.model ?? ""),
      }),
    materializer: input.materializer,
  });
  return {
    collections: createCreativeCollectionHandlers({
      identity: input.identity,
      service: creativeService,
      logError: input.logError,
    }),
    variants: createCreativeVariantHandler({
      identity: input.identity,
      service: creativeService,
      logError: input.logError,
    }),
    generation: createGenerationHandlers({
      identity: input.identity,
      service: generationService,
      logError: input.logError,
    }),
    generatedOutputDeletion: createGeneratedOutputDeletionHandler({
      identity: input.identity,
      admit:
        input.admitGeneratedOutputDeletion ??
        (async () => {
          throw new GeneratedOutputDeletionError(
            "PROVIDER_UNAVAILABLE",
            "Media deletion is not configured.",
          );
        }),
      logError: input.logError,
    }),
    annotations: createAnnotationHandlers({
      identity: input.identity,
      service: createAnnotationService(postgresAnnotationRepository),
      logError: input.logError,
    }),
    scripts: createScriptHandlers({
      identity: input.identity,
      service: createScriptService(postgresScriptRepository),
      logError: input.logError,
    }),
    runner: createCreativeRunnerHandler({
      authorize: input.authorizeRunner,
      runSocialBatch: input.socialBatch,
      runner,
      logError: input.logError,
    }),
    media: createCreativeMediaRuntime(input.identity, createAppCreativeSql(), {
      ...input.mediaAdapters,
      logError: input.logError,
    }),
  };
}

let activeRuntime: CreativeRuntime | undefined;

/** Called only by a future composition root once real shared adapters are present. */
export function configureCreativeRuntime(runtime: CreativeRuntime) {
  activeRuntime = runtime;
}

export function getCreativeRuntime() {
  if (activeRuntime) return activeRuntime;
  if (!process.env.DATABASE_URL) return undefined;
  try {
    const sql = createAppCreativeSql();
    const openAI = createOpenAIProviderFromEnv();
    const replicate = createReplicateProviderFromEnv();
    const videoMetadata = {
      operation: "video" as const,
      model: "replicate-video",
      clientReference: "creative:capability-metadata",
      prompt: "Validate configured capability metadata",
    };
    const videoCapability = replicate.preflight({
      ...videoMetadata,
      options: {},
    });
    // Local preflight limits the public controls to options the configured
    // video adapter accepts under their exact Studio names.
    const videoOptions = Object.entries({
      aspectRatio: "9:16",
      language: "en",
      durationSeconds: 15,
      captionStyle: "Classic",
      mentionBrand: true,
    }).flatMap(([key, value]) =>
      videoCapability.ok &&
      replicate.preflight({
        ...videoMetadata,
        options: { [key]: value },
      }).ok
        ? [key]
        : [],
    );
    const privateStorage = (() => {
      try {
        return createR2PrivateMediaStorageFromEnv();
      } catch {
        return null;
      }
    })();
    const probe = (() => {
      try {
        return createConfiguredMediaProbe();
      } catch {
        return null;
      }
    })();
    const terminalRuntime = createGenerationTerminalRuntime({
      database: getDb(),
      capability: () => serviceCapabilityForCli("creative.jobs.run"),
      billingOptions: {
        ...createCreativeMediaQuotaEvidencePort(),
        verifyMediaRecoveryScope: verifyCreativeMediaRecoveryScope,
      },
    });
    const mediaBilling = terminalRuntime.billing;
    const generatedOutputStorage = (() => {
      try {
        return createR2GeneratedOutputStorageFromEnv();
      } catch {
        return null;
      }
    })();
    const imageReferences =
      privateStorage && probe
        ? createBrandReferenceImageMaterializer({
            sql,
            storage: privateStorage,
            probe,
          })
        : undefined;
    const referenceImages: GenerationReferenceImagePort | undefined =
      imageReferences
        ? {
            canPrepare: (preparation) =>
              imageReferences.canPrepare(preparation),
            materialize: (claim) =>
              imageReferences.materialize({
                ...claim,
                capability: serviceCapabilityForCli("creative.jobs.run"),
              }),
          }
        : undefined;
    const materializer =
      privateStorage && probe && generatedOutputStorage
        ? createPrivateOutputMaterializer({
            storage: privateStorage,
            probe,
            generatedOutputStorage,
          })
        : {
            async verifyAndStore() {
              throw new GenerationUnavailableError(
                "Image generation is not configured for this workspace.",
              );
            },
          };
    const runnerConfigured = (() => {
      try {
        serviceCapabilityForCli("creative.jobs.run");
        return true;
      } catch {
        return false;
      }
    })();
    const terminalConfigured = Boolean(
      privateStorage &&
        probe &&
        generatedOutputStorage &&
        referenceImages &&
        runnerConfigured,
    );
    const providerFor = (input: { operation: string; model: string }) => {
      const operation =
        input.operation === "persona_base" ? "image" : input.operation;
      const supported =
        input.model === OPENAI_BRAND_IMAGE_MODEL_KEY &&
        operation === "image" &&
        openAI
          .capabilities()
          .some(
            (capability) =>
              capability.model === input.model &&
              capability.operation === operation,
          );
      if (supported && terminalConfigured) return openAI;
      const configuredVideo =
        operation === "video" &&
        input.model === "replicate-video" &&
        videoCapability.ok &&
        replicate
          .capabilities()
          .some(
            (capability) =>
              capability.operation === "video" &&
              capability.model === "replicate-video",
          );
      return configuredVideo && terminalConfigured ? replicate : null;
    };
    activeRuntime = createCreativeRuntime({
      identity: sharedCreativeIdentity,
      admitGeneratedOutputDeletion: (tx, principal, input) =>
        createGeneratedOutputDeletionService(
          createGeneratedOutputDeletionRepository(tx),
        ).admit(principal, input),
      creativeRepository: createPostgresCreativeRepository(),
      generationRepository: createPostgresGenerationRepository(sql),
      access: createPostgresGenerationAccess(sql),
      capabilities: {
        async resolve(input) {
          const operation =
            input.operation === "persona_base" ? "image" : input.operation;
          const boundedImage =
            operation === "image" &&
            input.model === OPENAI_BRAND_IMAGE_MODEL_KEY &&
            input.formatKey === "ai" &&
            input.modeKey === "ai:image";
          const providerAvailable = openAI
            .capabilities()
            .some(
              (capability) =>
                capability.operation === "image" &&
                capability.model === OPENAI_BRAND_IMAGE_MODEL_KEY,
            );
          const boundedVideo =
            operation === "video" &&
            input.model === "replicate-video" &&
            input.formatKey === "ai" &&
            input.modeKey === "ai:video";
          const videoAvailable =
            boundedVideo &&
            videoCapability.ok &&
            typeof videoCapability.modelVersion === "string" &&
            replicate
              .capabilities()
              .some(
                (capability) =>
                  capability.operation === "video" &&
                  capability.model === input.model,
              );
          const enabled =
            terminalConfigured &&
            ((boundedImage && providerAvailable) || videoAvailable);
          return {
            enabled,
            version: boundedImage
              ? OPENAI_BRAND_IMAGE_MODEL_VERSION
              : videoAvailable
                ? (videoCapability.modelVersion ?? "unavailable")
                : "unavailable",
            ...(enabled
              ? {}
              : {
                  reason: boundedImage
                    ? "Image generation is not configured for this workspace."
                    : boundedVideo
                      ? "Video generation is not configured for this workspace."
                      : "This generation format is unavailable.",
                }),
          };
        },
        async list() {
          const image = {
            id: OPENAI_BRAND_IMAGE_MODEL_KEY,
            label: "Brand reference image",
            operation: "image" as const,
          };
          const video = {
            id: "replicate-video",
            label: "Configured video",
            operation: "video" as const,
          };
          return studioCapabilities(
            [image, video].filter(
              ({ operation, id }) =>
                providerFor({ operation, model: id }) !== null,
            ),
            videoOptions,
          );
        },
      },
      billing: createGenerationBillingAdapter(mediaBilling),
      fundingQuotes: createGenerationFundingQuotePort(
        createGenerationBillingAdapter(mediaBilling),
      ),
      pilotActions: terminalRuntime.pilotActions,
      outputAdmission: terminalRuntime.admission,
      terminalSettlement: terminalRuntime.settlement,
      referenceImages,
      providerFor,
      materializer,
      async authorizeRunner(request) {
        return requireServiceCapability(request, "creative.jobs.run");
      },
      socialBatch: runSocialBatch,
      mediaAdapters: {
        storage: privateStorage,
        probe,
        billing: mediaBilling,
        quotaForRequest: (request) =>
          createRequestMediaQuota({
            request,
            identity: sharedCreativeIdentity,
            billing: mediaBilling,
          }),
        terminalQuotaReconcile:
          createCreativeMediaQuotaTerminalReconciler(mediaBilling),
      },
    });
    return activeRuntime;
  } catch {
    return undefined;
  }
}

export function creativeUnavailableResponse() {
  return Response.json(
    {
      error: {
        code: "PROVIDER_UNAVAILABLE",
        message: "Creative workspace services are not configured.",
        requestId: crypto.randomUUID(),
      },
    },
    { status: 503, headers: { "Cache-Control": "no-store", Vary: "Cookie" } },
  );
}
