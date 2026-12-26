import { formats as studioFormats } from "@/components/fastlane/data";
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

/** Build from the real shared Identity adapters and explicit provider/storage ports. */
export function createCreativeRuntime(input: {
  identity: CreativeIdentityPort;
  creativeRepository: CreativeRepository;
  generationRepository: GenerationRepository;
  access: GenerationAccessPort;
  capabilities: GenerationCapabilityPort;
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
  const creativeService = createCreativeService(input.creativeRepository);
  const generationService = createGenerationService({
    repository: input.generationRepository,
    access: input.access,
    capabilities: input.capabilities,
    referenceImages: input.referenceImages,
    billing: input.billing,
    fundingQuotes: input.fundingQuotes,
    pilotActions: input.pilotActions,
    outputMaterializer: input.materializer,
    outputAdmission: input.outputAdmission,
  });
  const runner = createGenerationRunner({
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
    const videoCapability = replicate.preflight({
      operation: "video",
      model: "replicate-video",
      clientReference: "creative:capability-metadata",
      prompt: "Validate configured capability metadata",
      options: {},
    });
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
          const models = openAI
            .capabilities()
            .filter(
              (capability) =>
                capability.model === OPENAI_BRAND_IMAGE_MODEL_KEY &&
                capability.operation === "image",
            )
            .map((capability) => ({
              id: capability.model,
              label: "Brand reference image",
              operation: capability.operation,
            }));
          if (videoCapability.ok)
            models.push(
              ...replicate
                .capabilities()
                .filter(
                  (capability) =>
                    capability.operation === "video" &&
                    capability.model === "replicate-video",
                )
                .map((capability) => ({
                  id: capability.model,
                  label: "Configured video",
                  operation: capability.operation,
                })),
            );
          return studioFormats.flatMap((format) => {
            const formatKey = format.slug.split("?")[0];
            const modeKeys =
              formatKey === "ai"
                ? ["ai:image", "ai:video"]
                : formatKey === "wall-of-text"
                  ? ["image"]
                  : formatKey === "slideshow"
                    ? ["slideshow"]
                    : ["video"];
            return modeKeys.map((modeKey) => {
              const operation =
                modeKey === "ai:image" || modeKey === "image"
                  ? "image"
                  : "video";
              const supportedModels = models.filter(
                (model) => model.operation === operation,
              );
              const available =
                terminalConfigured &&
                formatKey === "ai" &&
                (modeKey === "ai:image" || modeKey === "ai:video") &&
                supportedModels.length > 0;
              return {
                formatKey,
                modeKey,
                available,
                ...(available
                  ? {}
                  : {
                      reason:
                        formatKey === "wall-of-text"
                          ? "Wall of Text static image composition is unavailable. You can save an image draft; generation is not enabled."
                          : formatKey === "ai" && modeKey === "ai:image"
                            ? "Image generation is not configured for this workspace."
                            : formatKey === "ai" && modeKey === "ai:video"
                              ? "Video generation is not configured for this workspace."
                              : "This generation format is unavailable.",
                    }),
                models: supportedModels,
                options: [],
              };
            });
          });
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
