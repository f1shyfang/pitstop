import { createCreativeService } from "../application/creative-service";
import { createGenerationRunner, createGenerationService, type GenerationRepository, type GenerationAccessPort, type GenerationBillingPort, type GenerationCapabilityPort, type OutputMaterializer } from "../application/generation-jobs";
import type { CreativeIdentityPort, CreativeRepository } from "../domain/contracts";
import { createCreativeCollectionHandlers, createCreativeVariantHandler } from "../presentation/creative-handlers";
import { createGenerationHandlers } from "../presentation/generation-handlers";
import { createCreativeRunnerHandler } from "../presentation/runner-handler";
import type { GenerationProvider } from "./providers/contracts";

export type CreativeRuntime = {
  collections: ReturnType<typeof createCreativeCollectionHandlers>;
  variants: ReturnType<typeof createCreativeVariantHandler>;
  generation: ReturnType<typeof createGenerationHandlers>;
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
      model: String((job.inputSnapshot.request as Record<string, unknown> | undefined)?.model ?? ""),
    }),
    materializer: input.materializer,
  });
  return {
    collections: createCreativeCollectionHandlers({ identity: input.identity, service: creativeService, logError: input.logError }),
    variants: createCreativeVariantHandler({ identity: input.identity, service: creativeService, logError: input.logError }),
    generation: createGenerationHandlers({ identity: input.identity, service: generationService, logError: input.logError }),
    runner: createCreativeRunnerHandler({ authorize: input.authorizeRunner, runner, logError: input.logError }),
  };
}

let activeRuntime: CreativeRuntime | undefined;

/** Called only by a future composition root once real shared adapters are present. */
export function configureCreativeRuntime(runtime: CreativeRuntime) {
  activeRuntime = runtime;
}

export function getCreativeRuntime() {
  return activeRuntime;
}

export function creativeUnavailableResponse() {
  return Response.json(
    { error: { code: "PROVIDER_UNAVAILABLE", message: "Creative workspace services are not configured." } },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
