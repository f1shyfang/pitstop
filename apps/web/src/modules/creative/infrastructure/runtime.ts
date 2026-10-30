import { formats as studioFormats } from "@/components/fastlane/data";
import { requireServiceCapability } from "@/lib/jobs/service";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createAnnotationService } from "../application/annotations";
import { createCreativeService } from "../application/creative-service";
import {
  createGenerationRunner,
  createGenerationService,
  type GenerationAccessPort,
  type GenerationBillingPort,
  type GenerationCapabilityPort,
  type GenerationRepository,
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
import { createGenerationHandlers } from "../presentation/generation-handlers";
import { createCreativeRunnerHandler } from "../presentation/runner-handler";
import { createScriptHandlers } from "../presentation/script-handlers";
import { createAppCreativeSql } from "./app-creative-sql";
import { createPostgresGenerationAccess } from "./generation-access";
import { createConfiguredMediaProbe } from "./media/configured-media-probe";
import {
  createCreativeMediaQuotaEvidencePort,
  verifyCreativeMediaRecoveryScope,
} from "./media/media-quota-evidence";
import { createCreativeMediaRuntime } from "./media/media-runtime";
import { createCreativeMediaQuotaTerminalReconciler } from "./media/media-storage-quota-facade";
import type { MediaQuotaTerminalReconciler } from "./media/postgres-media-recovery-repository";
import { createRequestMediaQuota } from "./media/request-media-quota";
import { createS3PrivateMediaStorageFromEnv } from "./media/s3-private-storage";
import { createPrivateOutputMaterializer } from "./output-materializer";
import { postgresAnnotationRepository } from "./postgres-annotation-repository";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";
import { postgresScriptRepository } from "./postgres-script-repository";
import type { GenerationProvider } from "./providers/contracts";
import { createReplicateProviderFromEnv } from "./providers/replicate-provider";
import { sharedCreativeIdentity } from "./shared-identity";

export type CreativeRuntime = {
  collections: ReturnType<typeof createCreativeCollectionHandlers>;
  variants: ReturnType<typeof createCreativeVariantHandler>;
  generation: ReturnType<typeof createGenerationHandlers>;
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
  billing: GenerationBillingPort;
  providerFor: (input: {
    operation: string;
    model: string;
  }) => GenerationProvider | null;
  materializer: OutputMaterializer;
  authorizeRunner: (request: Request) => Promise<void>;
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
    billing: input.billing,
    outputMaterializer: input.materializer,
  });
  const runner = createGenerationRunner({
    repository: input.generationRepository,
    access: input.access,
    billing: input.billing,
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
    const replicate = createReplicateProviderFromEnv();
    const privateStorage = (() => {
      try {
        return createS3PrivateMediaStorageFromEnv();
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
    const mediaBilling = createBillingConsumerRuntime({
      ...createCreativeMediaQuotaEvidencePort(),
      verifyMediaRecoveryScope: verifyCreativeMediaRecoveryScope,
    });
    const outputQuota: MediaQuotaPort | null = null;
    const materializer =
      privateStorage && probe && outputQuota
        ? createPrivateOutputMaterializer({
            storage: privateStorage,
            probe,
            quota: outputQuota,
          })
        : {
            async verifyAndStore() {
              throw new GenerationUnavailableError(
                "Private output storage is not configured.",
              );
            },
          };
    const providerFor = (input: { operation: string; model: string }) => {
      const supported = replicate
        .capabilities()
        .some(
          (capability) =>
            capability.model === input.model &&
            capability.operation === input.operation,
        );
      return supported && privateStorage ? replicate : null;
    };
    activeRuntime = createCreativeRuntime({
      identity: sharedCreativeIdentity,
      creativeRepository: createPostgresCreativeRepository(),
      generationRepository: createPostgresGenerationRepository(sql),
      access: createPostgresGenerationAccess(sql),
      capabilities: {
        async resolve(input) {
          const operation =
            input.operation === "persona_base" ? "image" : input.operation;
          const providerAvailable = replicate
            .capabilities()
            .some(
              (capability) =>
                capability.operation === operation &&
                capability.model === input.model,
            );
          const version =
            operation === "image"
              ? (process.env.CREATIVE_REPLICATE_IMAGE_VERSION ?? "unconfigured")
              : (process.env.CREATIVE_REPLICATE_VIDEO_VERSION ??
                "unconfigured");
          return {
            enabled: false,
            version,
            reason: !providerAvailable
              ? "No configured provider supports this model."
              : !privateStorage || !probe
                ? "Private output storage and validation are not configured."
                : "Billing, source authorization, and generated-output quota are not configured.",
          };
        },
        async list() {
          const models = replicate.capabilities().map((capability) => ({
            id: capability.model,
            label: capability.model,
            operation: capability.operation,
          }));
          return studioFormats.flatMap((format) => {
            const formatKey = format.slug.split("?")[0];
            const modeKeys =
              formatKey === "ai"
                ? ["ai:image", "ai:video"]
                : formatKey === "slideshow"
                  ? ["slideshow"]
                  : ["video"];
            return modeKeys.map((modeKey) => {
              const operation = modeKey === "ai:image" ? "image" : "video";
              const supportedModels = models.filter(
                (model) => model.operation === operation,
              );
              return {
                formatKey,
                modeKey,
                available: false,
                reason: !supportedModels.length
                  ? "No generation provider is configured for this operation."
                  : !privateStorage || !probe
                    ? "Private output storage and validation are not configured."
                    : "Billing, source authorization, and generated-output quota are not configured.",
                models: supportedModels,
                options: [],
              };
            });
          });
        },
      },
      billing: {
        async quote() {
          throw new GenerationUnavailableError("Billing is not configured.");
        },
        async reserve() {
          return { status: "unknown" };
        },
        async capture() {
          return "unknown";
        },
        async release() {
          return "unknown";
        },
        async lookup() {
          return { status: "unknown" };
        },
      },
      providerFor,
      materializer,
      authorizeRunner(request) {
        requireServiceCapability(request, "creative.jobs.run");
        return Promise.resolve();
      },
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
