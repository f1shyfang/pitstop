import { createCreativeService } from "../application/creative-service";
import { createGenerationRunner, createGenerationService, type GenerationRepository, type GenerationAccessPort, type GenerationBillingPort, type GenerationCapabilityPort, type OutputMaterializer } from "../application/generation-jobs";
import type { CreativeIdentityPort, CreativeRepository } from "../domain/contracts";
import { createCreativeCollectionHandlers, createCreativeVariantHandler } from "../presentation/creative-handlers";
import { createGenerationHandlers } from "../presentation/generation-handlers";
import { createCreativeRunnerHandler } from "../presentation/runner-handler";
import { createAnnotationService } from "../application/annotations";
import { postgresAnnotationRepository } from "./postgres-annotation-repository";
import { createAnnotationHandlers } from "../presentation/annotation-handlers";
import { createScriptService } from "../application/scripts";
import { postgresScriptRepository } from "./postgres-script-repository";
import { createScriptHandlers } from "../presentation/script-handlers";
import type { GenerationProvider } from "./providers/contracts";
import { createAppCreativeSql } from "./app-creative-sql";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";
import { sharedCreativeIdentity } from "./shared-identity";
import { requireServiceCapability } from "@/lib/jobs/service";
import { GenerationUnavailableError } from "../application/generation-jobs";

export type CreativeRuntime = {
  collections: ReturnType<typeof createCreativeCollectionHandlers>;
  variants: ReturnType<typeof createCreativeVariantHandler>;
  generation: ReturnType<typeof createGenerationHandlers>;
  annotations: ReturnType<typeof createAnnotationHandlers>;
  scripts: ReturnType<typeof createScriptHandlers>;
  runner: ReturnType<typeof createCreativeRunnerHandler>;
};

/** Build from finalized Identity/Billing/storage adapters. No auth or billing implementation is synthesized here. */
export function createCreativeRuntime(input: {
  identity: CreativeIdentityPort;
  creativeRepository: CreativeRepository;
  generationRepository: GenerationRepository;
  access: GenerationAccessPort;
  capabilities: GenerationCapabilityPort;
  billing: GenerationBillingPort;
  providerFor: (input: { operation: string; model: string }) => GenerationProvider | null;
  materializer: OutputMaterializer;
  authorizeRunner: (request: Request) => Promise<void>;
  logError?: (error: unknown) => void;
}): CreativeRuntime {
  const creativeService = createCreativeService(input.creativeRepository);
  const generationService = createGenerationService({
    repository: input.generationRepository,
    access: input.access,
    capabilities: input.capabilities,
    billing: input.billing,
  });
  const runner = createGenerationRunner({
    repository: input.generationRepository,
    access: input.access,
    billing: input.billing,
    providerFor: (job) => input.providerFor({
      operation: job.operation,
      model: String(job.inputSnapshot.model ?? ""),
    }),
    materializer: input.materializer,
  });
  return {
    collections: createCreativeCollectionHandlers({ identity: input.identity, service: creativeService, logError: input.logError }),
    variants: createCreativeVariantHandler({ identity: input.identity, service: creativeService, logError: input.logError }),
    generation: createGenerationHandlers({ identity: input.identity, service: generationService, logError: input.logError }),
    annotations: createAnnotationHandlers({ identity: input.identity, service: createAnnotationService(postgresAnnotationRepository), logError: input.logError }),
    scripts: createScriptHandlers({ identity: input.identity, service: createScriptService(postgresScriptRepository), logError: input.logError }),
    runner: createCreativeRunnerHandler({ authorize: input.authorizeRunner, runner, logError: input.logError }),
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
    activeRuntime = createCreativeRuntime({
      identity: sharedCreativeIdentity,
      creativeRepository: createPostgresCreativeRepository(),
      generationRepository: createPostgresGenerationRepository(sql),
      access: {
        async resolveAndAuthorize() { throw new GenerationUnavailableError("Generation access is not configured."); },
        async revalidateBeforeDispatch() { return false; },
      },
      capabilities: {
        async resolve() { return { enabled: false, version: "unconfigured", reason: "Generation capabilities are not configured." }; },
      },
      billing: {
        async quote() { throw new GenerationUnavailableError("Billing is not configured."); },
        async reserve() { return { status: "unknown" }; },
        async capture() { return "unknown"; },
        async release() { return "unknown"; },
        async lookup() { return { status: "unknown" }; },
      },
      providerFor: () => null,
      materializer: { async verifyAndStore() { throw new GenerationUnavailableError("Private output storage is not configured."); } },
      authorizeRunner(request) {
        requireServiceCapability(request, "creative.jobs.run");
        throw new GenerationUnavailableError("Creative job runner dependencies are not configured.");
      },
    });
    return activeRuntime;
  } catch {
    return undefined;
  }
}

export function creativeUnavailableResponse() {
  return Response.json(
    { error: { code: "PROVIDER_UNAVAILABLE", message: "Creative workspace services are not configured.", requestId: crypto.randomUUID() } },
    { status: 503, headers: { "Cache-Control": "no-store", "Vary": "Cookie" } },
  );
}
