import { describe, expect, it, vi } from "vitest";
import type { CreativeTransaction } from "../domain/contracts";
import {
  createGenerationService,
  GenerationConflictError,
  type GenerationRepository,
  GenerationValidationError,
} from "./generation-jobs";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000002";
const variantId = "10000000-0000-4000-8000-000000000003";
const annotationRevisionId = "10000000-0000-4000-8000-000000000004";

function service(canonicalInput: Record<string, unknown>) {
  return createGenerationService({
    repository: {} as GenerationRepository,
    access: {
      resolveAndAuthorize: vi.fn(async () => ({
        canonicalInput,
        authorizedSources: { media: [] },
      })),
      revalidateBeforeDispatch: vi.fn(async () => true),
    },
    capabilities: {
      resolve: vi.fn(async () => ({ enabled: true, version: "capability-v1" })),
    },
    billing: {
      quote: vi.fn(),
      reserve: vi.fn(),
      capture: vi.fn(),
      release: vi.fn(),
      lookup: vi.fn(),
    },
  });
}

const request = {
  operation: "image" as const,
  creativeId: "10000000-0000-4000-8000-000000000005",
  variantId,
  formatKey: "ai",
  modeKey: "ai:image" as const,
  model: "client-model",
  prompt: "A useful, safe prompt",
  options: { aspectRatio: "1:1" as const },
  annotationRevisionId,
  inspiration: [],
  media: [],
  sets: [],
};

describe("generation quote snapshot", () => {
  it("requires the access adapter to return the exact annotation revision for a selected variant", async () => {
    const useCase = service({
      operation: "image",
      model: "server-model",
      prompt: "canonical prompt",
      options: {},
    });
    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request,
      }),
    ).rejects.toBeInstanceOf(GenerationValidationError);
  });

  it("rejects a stale client revision and only snapshots canonical server input", async () => {
    const useCase = service({
      operation: "image",
      model: "server-model",
      prompt: "canonical prompt",
      options: { aspectRatio: "16:9" },
      annotationRevisionId,
      selectedVariantId: variantId,
    });
    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request: {
          ...request,
          annotationRevisionId: "20000000-0000-4000-8000-000000000004",
        },
      }),
    ).rejects.toBeInstanceOf(GenerationConflictError);

    const prepared = await useCase.prepareQuote({
      tx: {} as CreativeTransaction,
      workspaceId,
      actorId,
      request,
    });
    expect(prepared.snapshot).toMatchObject({
      model: "server-model",
      prompt: "canonical prompt",
      annotationRevisionId,
      references: { media: [] },
    });
    expect(prepared.snapshot).not.toHaveProperty("request");
    expect(prepared.snapshot).not.toHaveProperty("rawPrompt");
  });
});
