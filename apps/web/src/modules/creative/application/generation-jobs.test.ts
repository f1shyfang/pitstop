import { describe, expect, it, vi } from "vitest";
import type { CreativeTransaction } from "../domain/contracts";
import {
  createGenerationRunner,
  createGenerationService,
  type GenerationBillingPort,
  GenerationConflictError,
  type GenerationJob,
  GenerationLeaseLostError,
  type GenerationRepository,
  GenerationUnavailableError,
  GenerationValidationError,
} from "./generation-jobs";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000002";
const variantId = "10000000-0000-4000-8000-000000000003";
const annotationRevisionId = "10000000-0000-4000-8000-000000000004";

function service(
  canonicalInput: Record<string, unknown>,
  authorizedSources: Record<string, unknown> = { media: [] },
) {
  return createGenerationService({
    repository: {} as GenerationRepository,
    access: {
      resolveAndAuthorize: vi.fn(async () => ({
        canonicalInput,
        authorizedSources,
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
  it.each(["media", "sets"] as const)(
    "rejects authorized video %s before a quote can be issued",
    async (kind) => {
      const media = [{ assetId: variantId, version: 2 }];
      const sets = [
        { setId: annotationRevisionId, version: 3, members: media },
      ];
      const sources = {
        media: kind === "media" ? media : [],
        sets: kind === "sets" ? sets : [],
      };
      const useCase = service(
        {
          operation: "video",
          modeKey: "ai:video",
          model: "replicate-video",
          prompt: "Animate this reference",
          options: {},
        },
        sources,
      );
      await expect(
        useCase.prepareQuote({
          tx: {} as CreativeTransaction,
          workspaceId,
          actorId,
          request: {
            ...request,
            variantId: undefined,
            annotationRevisionId: undefined,
            operation: "video",
            modeKey: "ai:video",
            model: "replicate-video",
            options: {},
            ...sources,
          },
        }),
      ).rejects.toThrow(/video.*references/i);
    },
  );

  it("still prepares prompt-only video without substituting or dropping inputs", async () => {
    const useCase = service(
      {
        operation: "video",
        modeKey: "ai:video",
        model: "replicate-video",
        prompt: "A moving landscape",
        options: {},
      },
      { media: [], sets: [] },
    );
    const prepared = await useCase.prepareQuote({
      tx: {} as CreativeTransaction,
      workspaceId,
      actorId,
      request: {
        ...request,
        variantId: undefined,
        annotationRevisionId: undefined,
        operation: "video",
        modeKey: "ai:video",
        model: "replicate-video",
        options: {},
      },
    });
    expect(prepared.snapshot).toMatchObject({
      operation: "video",
      references: { media: [], sets: [] },
    });
  });

  it("does not issue a new quote from an old prepared video snapshot but preserves an exact persisted quote readback", async () => {
    const useCase = service({});
    const prepared = {
      workspaceId,
      actorId,
      request: {
        ...request,
        operation: "video" as const,
        modeKey: "ai:video" as const,
      },
      snapshot: {
        operation: "video",
        modeKey: "ai:video",
        references: { media: [{ id: variantId, version: 2 }] },
      },
      inputHash: "a".repeat(64),
      capabilityVersion: "old-cap",
    };
    await expect(
      useCase.issueQuote(prepared, {} as CreativeTransaction),
    ).rejects.toThrow(/video.*references/i);
    const existingQuote = {
      id: "original",
      price: {},
      expiresAt: "2027-01-01T00:00:00Z",
    };
    expect(
      await useCase.issueQuote({ ...prepared, existingQuote }),
    ).toMatchObject({ existingQuote });
  });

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

  it("reuses a frozen Brand preparation and never resolves a new snapshot for the same key", async () => {
    const frozen = {
      operation: "image",
      references: {
        brand: {
          schemaVersion: 2,
          workspaceId,
          knowledgeRevision: 7,
          capturedAt: "2026-01-01T00:00:00.000Z",
          contentHash: "a".repeat(64),
        },
      },
    };
    const findBrandPreparation = vi.fn(async () => ({
      id: "30000000-0000-4000-8000-000000000001",
      snapshot: frozen,
      inputHash: "b".repeat(64),
      capabilityVersion: "cap-v1",
      status: "prepared",
      quote: null,
    }));
    const resolveAndAuthorize = vi.fn();
    const useCase = createGenerationService({
      repository: {
        findBrandPreparation,
        getOrCreateBrandPreparation: vi.fn(),
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize,
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({
          enabled: true,
          version: "new-capability",
        })),
      },
      billing: {
        quote: vi.fn(),
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    const prepared = await useCase.prepareQuote({
      tx: {} as CreativeTransaction,
      workspaceId,
      actorId,
      request: {
        ...request,
        variantId: undefined,
        annotationRevisionId: undefined,
        brandRef: { id: workspaceId, version: "7" },
      },
      idempotencyKey: "brand-prepare-001",
    });
    expect(prepared).toMatchObject({
      preparationId: "30000000-0000-4000-8000-000000000001",
      snapshot: frozen,
      inputHash: "b".repeat(64),
      capabilityVersion: "cap-v1",
    });
    expect(resolveAndAuthorize).not.toHaveBeenCalled();
  });

  it("returns an expiry marker so the transaction can commit the durable expiry transition", async () => {
    const capabilityResolve = vi.fn(async () => ({
      enabled: false,
      version: "disabled",
    }));
    const useCase = createGenerationService({
      repository: {
        findBrandPreparation: vi.fn(async () => ({
          id: "30000000-0000-4000-8000-000000000001",
          snapshot: {},
          inputHash: "b".repeat(64),
          capabilityVersion: "cap-v1",
          status: "expired",
          quote: null,
        })),
        getOrCreateBrandPreparation: vi.fn(),
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: { resolve: capabilityResolve },
      billing: {
        quote: vi.fn(),
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    const prepared = await useCase.prepareQuote({
      tx: {} as CreativeTransaction,
      workspaceId,
      actorId,
      request: {
        ...request,
        variantId: undefined,
        annotationRevisionId: undefined,
        brandRef: { id: workspaceId, version: "7" },
      },
      idempotencyKey: "brand-prepare-expired",
    });
    expect(prepared).toMatchObject({ preparationError: "expired" });
    expect(capabilityResolve).not.toHaveBeenCalled();
  });

  it("does not quote a captured Brand snapshot with media the provider cannot accept", async () => {
    const getOrCreateBrandPreparation = vi.fn();
    const useCase = createGenerationService({
      repository: {
        getOrCreateBrandPreparation,
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(async () => ({
          canonicalInput: {
            operation: "image",
            prompt: "Use the product photo",
          },
          authorizedSources: {
            media: [],
            sets: [],
            brand: {
              schemaVersion: 2,
              media: {
                completeness: "complete",
                assets: [{ assetId: "asset-1", version: "1" }],
              },
            },
          },
        })),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: vi.fn(),
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request: {
          ...request,
          variantId: undefined,
          annotationRevisionId: undefined,
          brandRef: { id: workspaceId, version: "3" },
        },
        idempotencyKey: "brand-media-unsupported-01",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(getOrCreateBrandPreparation).not.toHaveBeenCalled();
  });

  it("prepares only immutable captured media metadata when the reference port approves", async () => {
    const mediaAsset = {
      assetId: "10000000-0000-4000-8000-000000000099",
      version: "2",
      mimeType: "image/png",
      measuredBytes: 128,
    };
    const brand = {
      schemaVersion: 2,
      workspaceId,
      knowledgeRevision: 7,
      contentHash: "a".repeat(64),
      capturedAt: "2026-10-26T00:00:00.000Z",
      facts: { website: null, fields: {} },
      rules: [],
      promotion: null,
      sellingMode: "products",
      selectedMode: { mode: "products", products: [] },
      pronunciation: { text: null, confirmed: false, audio: null },
      media: { completeness: "complete", assets: [mediaAsset] },
    };
    const getOrCreateBrandPreparation = vi.fn(async (input) => ({
      id: "30000000-0000-4000-8000-000000000088",
      snapshot: input.snapshot,
      inputHash: "b".repeat(64),
      capabilityVersion: input.capabilityVersion,
      status: "prepared",
    }));
    const canPrepare = vi.fn(() => true);
    const useCase = createGenerationService({
      repository: {
        getOrCreateBrandPreparation,
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(async () => ({
          canonicalInput: {
            operation: "image",
            modeKey: "ai:image",
            model: "replicate-brand-image",
            prompt: "Create an image",
            options: {},
          },
          authorizedSources: { media: [], sets: [], brand },
        })),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({
          enabled: true,
          version: "pinned-cap-v1",
        })),
      },
      referenceImages: {
        canPrepare,
        materialize: vi.fn(),
      },
      billing: {
        quote: vi.fn(),
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });

    const prepared = await useCase.prepareQuote({
      tx: {} as CreativeTransaction,
      workspaceId,
      actorId,
      request: {
        ...request,
        model: "replicate-brand-image",
        variantId: undefined,
        annotationRevisionId: undefined,
        brandRef: { id: workspaceId, version: "7" },
      },
      idempotencyKey: "brand-media-approved-01",
    });

    expect(canPrepare).toHaveBeenCalledWith({
      workspaceId,
      operation: "image",
      model: "replicate-brand-image",
      modeKey: "ai:image",
      capabilityVersion: "pinned-cap-v1",
      sources: { media: [], sets: [], brand },
    });
    expect(prepared.snapshot).toMatchObject({
      references: { brand: { media: { assets: [mediaAsset] } } },
    });
    expect(JSON.stringify(prepared.snapshot)).not.toContain("dataUri");
    expect(JSON.stringify(prepared.snapshot)).not.toContain("data:image/");
  });

  it("does not quote when the captured Brand media view is incomplete", async () => {
    const getOrCreateBrandPreparation = vi.fn();
    const useCase = createGenerationService({
      repository: {
        getOrCreateBrandPreparation,
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(async () => ({
          canonicalInput: {
            operation: "image",
            prompt: "Make an image",
            options: {},
          },
          authorizedSources: {
            media: [],
            sets: [],
            brand: {
              schemaVersion: 2,
              media: { completeness: "unavailable", assets: [] },
            },
          },
        })),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: vi.fn(),
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request: {
          ...request,
          variantId: undefined,
          annotationRevisionId: undefined,
          brandRef: { id: workspaceId, version: "3" },
        },
        idempotencyKey: "brand-media-incomplete-01",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(getOrCreateBrandPreparation).not.toHaveBeenCalled();
  });

  it("rejects an oversized valid Brand prompt before durable preparation or Billing", async () => {
    const getOrCreateBrandPreparation = vi.fn();
    const billingQuote = vi.fn();
    const useCase = createGenerationService({
      repository: {
        getOrCreateBrandPreparation,
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(async () => ({
          canonicalInput: {
            operation: "image",
            prompt: "Make an image",
            options: {},
          },
          authorizedSources: {
            media: [],
            sets: [],
            brand: {
              schemaVersion: 2,
              workspaceId,
              knowledgeRevision: 3,
              contentHash: "a".repeat(64),
              capturedAt: "2026-10-26T00:00:00.000Z",
              facts: {
                fields: {
                  whatYouDo: {
                    value: "x".repeat(7900),
                    provenance: { source: "user" },
                  },
                },
                website: null,
              },
              rules: [],
              promotion: null,
              sellingMode: "products",
              selectedMode: { mode: "products", products: [] },
              pronunciation: { text: null, confirmed: false, audio: null },
              media: { completeness: "complete", assets: [] },
            },
          },
        })),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: billingQuote,
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request: {
          ...request,
          variantId: undefined,
          annotationRevisionId: undefined,
          brandRef: { id: workspaceId, version: "3" },
        },
        idempotencyKey: "brand-context-too-large",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(getOrCreateBrandPreparation).not.toHaveBeenCalled();
    expect(billingQuote).not.toHaveBeenCalled();
  });
});
describe("Brand context dispatch", () => {
  it("passes the frozen captured Brand context through the real runner provider boundary", async () => {
    const brand = {
      schemaVersion: 2,
      workspaceId,
      knowledgeRevision: 7,
      contentHash: "a".repeat(64),
      capturedAt: "2026-10-26T00:00:00.000Z",
      facts: {
        website: null,
        fields: {
          name: { value: "Saved name", provenance: { source: "user" } },
        },
      },
      rules: [{ id: "r1", kind: "do", text: "Use a warm tone", ordinal: 1 }],
      promotion: { text: "Offer from saved prep", lastDay: "2026-12-31" },
      sellingMode: "products",
      selectedMode: {
        mode: "products",
        products: [
          {
            name: "Saved mug",
            description: "Blue ceramic",
            priceDisplay: "$12",
            photos: [],
            demo: null,
          },
        ],
      },
      pronunciation: {
        text: { value: "SAVED", provenance: { source: "user" } },
        confirmed: true,
        audio: null,
      },
      media: { completeness: "complete", assets: [] },
    };
    const inputSnapshot = {
      operation: "image",
      modeKey: "ai:image",
      model: "image-v1",
      prompt: "Create an image",
      options: {},
      references: { media: [], sets: [], brand },
    };
    const job: GenerationJob = {
      id: "job-1",
      workspaceId,
      actorId,
      quoteId: "quote-1",
      billingQuoteId: "billing-1",
      operation: "image",
      inputSnapshot,
      inputHash: "b".repeat(64),
      providerKey: "provider",
      providerClientRef: "client-ref",
      providerExternalId: null,
      reservationId: "reservation-1",
      executionState: "queued",
      settlementState: "reserved",
      resultManifest: null,
      outputQuotaReservationId: "output-reservation",
      outputQuotaKey: "output-key",
      outputQuotaBytes: 1,
      outputQuotaState: "reserved",
      claimFence: 1,
    };
    const submit = vi.fn(async (_input: unknown) => ({
      provider: "controlled",
      status: "accepted" as const,
      outputUrls: [],
    }));
    const repository = {
      getDueWork: vi.fn(async () => [
        { id: "work-1", workspaceId, jobId: job.id, kind: "dispatch" as const },
      ]),
      claimWork: vi.fn(async () => true),
      getClaimedJob: vi.fn(async () => job),
      markProvider: vi.fn(async () => {}),
      rescheduleWork: vi.fn(async () => {}),
      finishWork: vi.fn(async () => {}),
      setOutputQuotaState: vi.fn(async () => {}),
    } as unknown as GenerationRepository;
    const runner = createGenerationRunner({
      repository,
      billing: {} as never,
      outputQuota: {
        lookup: vi.fn(async () => ({
          state: "held",
          reservationId: "output-reservation",
        })),
        reserve: vi.fn(),
      } as never,
      access: { revalidateBeforeDispatch: vi.fn(async () => true) } as never,
      providerFor: () => ({
        id: "controlled",
        capabilities: () => [],
        submit,
        get: vi.fn(),
        cancel: vi.fn(),
      }),
      materializer: {} as never,
    });

    await runner.runBatch();

    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "Create an image",
        brandContext: expect.objectContaining({
          workspaceId,
          knowledgeRevision: 7,
          contentHash: "a".repeat(64),
          facts: [{ key: "name", value: "Saved name", source: "user" }],
          rules: { do: ["Use a warm tone"], dont: [] },
          products: [
            {
              name: "Saved mug",
              description: "Blue ceramic",
              priceDisplay: "$12",
            },
          ],
        }),
      }),
    );
    expect(
      (job.inputSnapshot.references as Record<string, unknown>).brand,
    ).toEqual(brand);
  });
});

describe("Brand reference image dispatch", () => {
  const asset = {
    assetId: "10000000-0000-4000-8000-000000000099",
    version: "2",
    mimeType: "image/png",
    measuredBytes: 128,
  };
  const brandContentHash = "a".repeat(64);
  const referenceImage = {
    assetId: asset.assetId,
    version: asset.version,
    mime: "image/png" as const,
    dataUri: `data:image/png;base64,${Buffer.from("verified-image").toString("base64")}`,
  };

  function fixture(
    options: {
      materialized?: {
        referenceImage: typeof referenceImage;
        brandContentHash: string;
      };
      revalidate?: () => Promise<boolean>;
      beforeSubmit?: () => void;
      outputUrls?: string[];
      outputCount?: number;
      executionState?: string;
      terminalConfigured?: boolean;
    } = {},
  ) {
    const events: string[] = [];
    const brand = {
      schemaVersion: 2,
      workspaceId,
      knowledgeRevision: 7,
      contentHash: brandContentHash,
      capturedAt: "2026-10-26T00:00:00.000Z",
      facts: { website: null, fields: {} },
      rules: [],
      promotion: null,
      sellingMode: "products",
      selectedMode: { mode: "products", products: [] },
      pronunciation: { text: null, confirmed: false, audio: null },
      media: { completeness: "complete", assets: [asset] },
    };
    const inputSnapshot = {
      operation: "image",
      modeKey: "ai:image",
      model: "replicate-brand-image",
      capabilityVersion: "pinned-cap-v1",
      prompt: "Create an image",
      options: {},
      references: { media: [], sets: [], brand },
    };
    const job: GenerationJob = {
      id: "job-reference-1",
      workspaceId,
      actorId,
      quoteId: "quote-1",
      billingQuoteId: "billing-1",
      operation: "image",
      inputSnapshot,
      inputHash: "b".repeat(64),
      capabilityVersion: "pinned-cap-v1",
      providerKey: "replicate",
      providerClientRef: "client-reference-1",
      providerExternalId:
        options.executionState === "running" ? "pred-1" : null,
      reservationId: "credit-reservation",
      executionState: options.executionState ?? "queued",
      settlementState: "reserved",
      resultManifest: null,
      outputQuotaReservationId:
        options.executionState === "running" ? "output-reservation" : null,
      outputQuotaKey:
        options.executionState === "running" ? "output-key" : null,
      outputQuotaBytes:
        options.executionState === "running" ? 10_485_760 : null,
      outputQuotaState:
        options.executionState === "running" ? "reserved" : "none",
      claimFence: 1,
    };
    const submit = vi.fn(async (_input: unknown) => ({
      provider: "controlled",
      status: "accepted" as const,
      outputUrls: [],
    }));
    const get = vi.fn(async () => ({
      provider: "controlled",
      status: "succeeded" as const,
      outputUrls: options.outputUrls ?? ["https://files.example/out.png"],
      ...(options.outputCount === undefined
        ? {}
        : { outputCount: options.outputCount }),
    }));
    const markProvider = vi.fn(async ({ state }: { state: string }) => {
      events.push(`provider:${state}`);
      if (state === "submitting") options.beforeSubmit?.();
    });
    const verifyAndStore = vi.fn(async () => {
      events.push("materialize-output");
      return { outputs: [] };
    });
    const recordTerminalFailure = vi.fn(async () => ({
      id: "never-dispatched-receipt",
    }));
    const repository = {
      recordTerminalFailure,
      getDueWork: vi.fn(async () => [
        {
          id: "work-reference-1",
          workspaceId,
          jobId: job.id,
          kind: "dispatch" as const,
        },
      ]),
      claimWork: vi.fn(async () => true),
      getClaimedJob: vi.fn(async () => job),
      markProvider,
      markOutputQuotaIntent: vi.fn(async () => {
        events.push("quota-intent");
      }),
      setOutputQuotaState: vi.fn(async () => {}),
      finishWork: vi.fn(async () => {}),
      rescheduleWork: vi.fn(async () => {}),
      markVerifiedAndQueueCapture: vi.fn(async () => {}),
    } as unknown as GenerationRepository;
    const revalidateBeforeDispatch = vi.fn(async () => {
      events.push("revalidate");
      return options.revalidate ? options.revalidate() : true;
    });
    const canPrepare = vi.fn(() => true);
    const materializeReference = vi.fn(async () => {
      events.push("materialize-reference");
      return options.materialized ?? { referenceImage, brandContentHash };
    });
    const reserve = vi.fn(async () => {
      events.push("quota-reserve");
      return { id: "output-reservation" };
    });
    const runner = createGenerationRunner({
      repository,
      billing: {} as never,
      outputQuota: {
        lookup: vi.fn(async () => ({ state: "absent" as const })),
        reserve,
        commit: vi.fn(),
        release: vi.fn(),
      },
      access: { revalidateBeforeDispatch } as never,
      referenceImages: {
        canPrepare,
        materialize: materializeReference,
      },
      ...(options.terminalConfigured
        ? {
            terminalSettlement: {
              assertHeld: vi.fn(),
              capture: vi.fn(),
              release: vi.fn(),
            },
          }
        : {}),
      providerFor: () => ({
        id: "controlled",
        capabilities: () => [],
        submit: vi.fn(async (input) => {
          events.push("provider-submit");
          return submit(input as never);
        }),
        get,
        cancel: vi.fn(),
      }),
      materializer: { verifyAndStore } as never,
    });
    return {
      events,
      job,
      recordTerminalFailure,
      canPrepare,
      get,
      markProvider,
      materializeReference,
      revalidateBeforeDispatch,
      reserve,
      runner,
      submit,
      verifyAndStore,
    };
  }

  it.each(["media", "sets"] as const)(
    "does not dispatch queued video with unsupported %s or reserve output",
    async (kind) => {
      const run = fixture();
      run.job.operation = "video";
      run.job.inputSnapshot = {
        operation: "video",
        modeKey: "ai:video",
        model: "replicate-video",
        prompt: "Animate the image",
        options: {},
        references: { [kind]: [{ assetId: variantId, version: 2 }] },
      };
      await run.runner.runBatch();
      expect(run.submit).not.toHaveBeenCalled();
      expect(run.reserve).not.toHaveBeenCalled();
      expect(run.markProvider).toHaveBeenCalledWith(
        expect.objectContaining({ state: "failed_definitive" }),
      );
    },
  );

  it("still dispatches prompt-only video without a source substitution", async () => {
    const run = fixture();
    run.job.operation = "video";
    run.job.inputSnapshot = {
      operation: "video",
      modeKey: "ai:video",
      model: "replicate-video",
      prompt: "A moving landscape",
      options: {},
      references: { media: [], sets: [] },
    };
    await run.runner.runBatch();
    expect(run.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "video",
        prompt: "A moving landscape",
        model: "replicate-video",
      }),
    );
    expect(run.recordTerminalFailure).not.toHaveBeenCalled();
    expect(run.markProvider).not.toHaveBeenCalledWith(
      expect.objectContaining({ state: "failed_definitive" }),
    );
  });

  it("records atomic never-dispatched proof for unsupported video inputs under terminal settlement", async () => {
    const run = fixture({ terminalConfigured: true });
    run.job.operation = "video";
    run.job.inputSnapshot = {
      operation: "video",
      modeKey: "ai:video",
      references: { sets: [{ id: variantId, version: 2 }] },
    };
    expect(await run.runner.runBatch()).toEqual({ claimed: 1, completed: 1 });
    expect(run.recordTerminalFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "VIDEO_REFERENCES_UNSUPPORTED",
        evidence: expect.objectContaining({
          receiptType: "never_dispatched",
          workspaceId,
          jobId: run.job.id,
          claimFence: 1,
          payload: expect.objectContaining({
            preflightErrorCode: "VIDEO_REFERENCES_UNSUPPORTED",
          }),
        }),
      }),
    );
    expect(run.submit).not.toHaveBeenCalled();
    expect(run.reserve).not.toHaveBeenCalled();
    expect(run.markProvider).not.toHaveBeenCalled();
  });

  it.each(["running", "reconciling", "submitting"])(
    "keeps original %s video effects in readback rather than failing or submitting again",
    async (executionState) => {
      const run = fixture({ executionState });
      run.job.operation = "video";
      run.job.inputSnapshot = {
        operation: "video",
        modeKey: "ai:video",
        model: "replicate-video",
        prompt: "Original",
        options: {},
        references: { media: [{ assetId: variantId, version: 2 }] },
      };
      await run.runner.runBatch();
      expect(run.get).toHaveBeenCalled();
      expect(run.submit).not.toHaveBeenCalled();
      expect(run.markProvider).not.toHaveBeenCalledWith(
        expect.objectContaining({ state: "failed_definitive" }),
      );
    },
  );

  it("materializes under the lease after one-image quota, revalidates, then passes only transient bytes", async () => {
    const run = fixture();
    await run.runner.runBatch();

    expect(run.canPrepare).toHaveBeenCalledWith({
      workspaceId,
      operation: "image",
      model: "replicate-brand-image",
      modeKey: "ai:image",
      capabilityVersion: "pinned-cap-v1",
      sources: run.job.inputSnapshot.references,
    });
    expect(run.reserve).toHaveBeenCalledWith({
      workspaceId,
      actorId,
      bytes: 10_485_760,
      reservationKey: "creative:output:job-reference-1",
    });
    expect(run.materializeReference).toHaveBeenCalledWith({
      jobId: run.job.id,
      leaseToken: expect.any(String),
    });
    expect(run.events.indexOf("quota-reserve")).toBeLessThan(
      run.events.indexOf("materialize-reference"),
    );
    expect(run.events.lastIndexOf("revalidate")).toBeLessThan(
      run.events.indexOf("provider:submitting"),
    );
    expect(run.submit).toHaveBeenCalledWith(
      expect.objectContaining({ brandReferenceImage: referenceImage }),
    );
    expect(JSON.stringify(run.job.inputSnapshot)).not.toContain(
      referenceImage.dataUri,
    );
  });

  it.each([
    ["wrong Brand hash", { referenceImage, brandContentHash: "c".repeat(64) }],
    [
      "wrong captured asset",
      {
        referenceImage: { ...referenceImage, assetId: "other-asset" },
        brandContentHash,
      },
    ],
    [
      "wrong captured version",
      {
        referenceImage: { ...referenceImage, version: "3" },
        brandContentHash,
      },
    ],
  ] as const)(
    "stops before provider submit on %s",
    async (_label, materialized) => {
      const run = fixture({ materialized });
      await run.runner.runBatch();
      expect(run.submit).not.toHaveBeenCalled();
      expect(run.markProvider).toHaveBeenCalledWith(
        expect.objectContaining({ state: "failed_definitive" }),
      );
    },
  );

  it("stops before provider submit when access is revoked after materialization", async () => {
    let count = 0;
    const run = fixture({
      revalidate: async () => {
        count += 1;
        return count === 1;
      },
    });
    await run.runner.runBatch();
    expect(run.materializeReference).toHaveBeenCalled();
    expect(run.revalidateBeforeDispatch).toHaveBeenCalledTimes(2);
    expect(run.submit).not.toHaveBeenCalled();
    expect(run.markProvider).toHaveBeenCalledWith(
      expect.objectContaining({ state: "failed_definitive" }),
    );
  });

  it.each(["wall clock", "monotonic clock"] as const)(
    "does not submit after a dispatch write exhausts the %s budget",
    async (clock) => {
      const start = Date.now();
      const wall = vi.spyOn(Date, "now").mockReturnValue(start);
      const monotonic = vi.spyOn(performance, "now").mockReturnValue(0);
      try {
        const run = fixture({
          beforeSubmit() {
            if (clock === "wall clock") wall.mockReturnValue(start + 30_001);
            else monotonic.mockReturnValue(30_001);
          },
        });
        expect(await run.runner.runBatch()).toEqual({
          claimed: 1,
          completed: 0,
        });
        expect(run.submit).not.toHaveBeenCalled();
        expect(run.markProvider).toHaveBeenLastCalledWith(
          expect.objectContaining({ state: "reconciling" }),
        );
      } finally {
        wall.mockRestore();
        monotonic.mockRestore();
      }
    },
  );

  it.each([
    { outputUrls: [], outputCount: 0 },
    {
      outputUrls: [
        "https://files.example/one.png",
        "https://files.example/two.png",
      ],
      outputCount: 2,
    },
    { outputUrls: ["https://files.example/one.png"], outputCount: 2 },
  ])(
    "rejects a polled reference output envelope before materialization",
    async ({ outputUrls, outputCount }) => {
      const run = fixture({
        executionState: "running",
        outputUrls,
        outputCount,
      });
      await run.runner.runBatch();
      expect(run.get).toHaveBeenCalled();
      expect(run.verifyAndStore).not.toHaveBeenCalled();
      expect(run.markProvider).toHaveBeenCalledWith(
        expect.objectContaining({ state: "failed_definitive" }),
      );
    },
  );
});

describe("Brand Billing quote retry", () => {
  it("reuses a concurrent finalized quote from the locked persisted preparation", async () => {
    const quote = {
      id: "30000000-0000-4000-8000-000000000099",
      price: { units: "configured" },
      expiresAt: "2027-01-01T00:00:00.000Z",
    };
    const findBrandPreparation = vi.fn(async () => ({
      id: "30000000-0000-4000-8000-000000000098",
      snapshot: {
        operation: "image",
        references: { brand: { schemaVersion: 2 } },
      },
      inputHash: "e".repeat(64),
      capabilityVersion: "cap-v1",
      status: "quoted",
      quote,
    }));
    const billingQuote = vi.fn();
    const revalidateInTransaction = vi.fn();
    const useCase = createGenerationService({
      repository: { findBrandPreparation } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(),
        revalidateInTransaction,
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: billingQuote,
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    const prepared = {
      workspaceId,
      actorId,
      request: {
        ...request,
        variantId: undefined,
        annotationRevisionId: undefined,
        brandRef: { id: workspaceId, version: "7" },
      },
      snapshot: {
        operation: "image",
        references: { brand: { schemaVersion: 2 } },
      },
      inputHash: "e".repeat(64),
      capabilityVersion: "cap-v1",
      preparationId: "30000000-0000-4000-8000-000000000098",
      preparationKey: "brand-concurrent-quote-001",
      requestHash: "f".repeat(64),
    };
    const issued = await useCase.issueQuote(
      prepared,
      {} as CreativeTransaction,
    );
    expect(issued.existingQuote).toEqual(quote);
    expect(findBrandPreparation).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "brand-concurrent-quote-001",
        requestHash: "f".repeat(64),
      }),
    );
    expect(billingQuote).not.toHaveBeenCalled();
  });

  it("rejects an expired preparation even when its old quote row remains attached", async () => {
    const findBrandPreparation = vi.fn(async () => ({
      id: "30000000-0000-4000-8000-000000000098",
      snapshot: { operation: "image" },
      inputHash: "e".repeat(64),
      capabilityVersion: "cap-v1",
      status: "expired",
      quote: {
        id: "30000000-0000-4000-8000-000000000099",
        price: { units: "configured" },
        expiresAt: "2026-01-01T00:00:00.000Z",
      },
    }));
    const billingQuote = vi.fn();
    const useCase = createGenerationService({
      repository: { findBrandPreparation } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(),
        revalidateInTransaction: vi.fn(async () => true),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: billingQuote,
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    await expect(
      useCase.issueQuote(
        {
          workspaceId,
          actorId,
          request: {
            ...request,
            variantId: undefined,
            annotationRevisionId: undefined,
            brandRef: { id: workspaceId, version: "7" },
          },
          snapshot: { operation: "image" },
          inputHash: "e".repeat(64),
          capabilityVersion: "cap-v1",
          preparationId: "30000000-0000-4000-8000-000000000098",
          preparationKey: "brand-expired-quote-001",
          requestHash: "f".repeat(64),
        },
        {} as CreativeTransaction,
      ),
    ).rejects.toBeInstanceOf(GenerationConflictError);
    expect(billingQuote).not.toHaveBeenCalled();
  });
});

function approvalFixture(
  options: {
    workspaceId?: string;
    actorId?: string;
    quote?: Record<string, unknown>;
    reserve?: () => Promise<{
      status: "reserved" | "unknown";
      reservationId?: string;
    }>;
  } = {},
) {
  const approvedWorkspaceId = options.workspaceId ?? workspaceId;
  const approvedActorId = options.actorId ?? actorId;
  const tx = {
    appTx: {},
    workspaceContext: {
      workspaceId: approvedWorkspaceId,
      actor: { userId: approvedActorId },
      role: "member",
    },
  } as unknown as CreativeTransaction;
  const quote = {
    operation: "image",
    snapshot: { operation: "image", prompt: "canonical" },
    inputHash: "a".repeat(64),
    capabilityVersion: "cap-v1",
    billingQuoteId: "20000000-0000-4000-8000-000000000099",
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
    ...options.quote,
  };
  let existingJob: {
    id: string;
    executionState: string;
    requestHash: string;
  } | null = null;
  const getQuoteForApproval = vi.fn(async () => ({
    ...quote,
    existingJob,
  }));
  const consumeQuoteAndEnqueue = vi.fn(
    async (input: { requestHash: string }) => {
      existingJob = {
        id: "30000000-0000-4000-8000-000000000099",
        executionState: "queued",
        requestHash: input.requestHash,
      };
      return {
        jobId: existingJob.id,
        state: existingJob.executionState,
        reused: false,
      };
    },
  );
  const reserveForApproval = vi.fn<
    NonNullable<GenerationBillingPort["reserveForApproval"]>
  >(
    options.reserve ??
      (async () => ({
        status: "reserved" as const,
        reservationId: "40000000-0000-4000-8000-000000000099",
      })),
  );
  const revalidateInTransaction = vi.fn(async () => true);
  const useCase = createGenerationService({
    repository: {
      getQuoteForApproval,
      consumeQuoteAndEnqueue,
    } as unknown as GenerationRepository,
    access: {
      resolveAndAuthorize: vi.fn(),
      revalidateInTransaction,
      revalidateBeforeDispatch: vi.fn(async () => true),
    },
    capabilities: {
      resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
    },
    billing: {
      quote: vi.fn(),
      reserveForApproval,
      reserve: vi.fn(),
      capture: vi.fn(),
      release: vi.fn(),
      lookup: vi.fn(),
    },
  });
  return {
    useCase,
    tx,
    quote,
    getQuoteForApproval,
    consumeQuoteAndEnqueue,
    reserveForApproval,
    revalidateInTransaction,
  };
}

describe("member generation approval and Billing reservation", () => {
  it("rejects an old unsupported video quote before any new reservation or job", async () => {
    const fixture = approvalFixture({
      quote: {
        operation: "video",
        snapshot: {
          operation: "video",
          modeKey: "ai:video",
          references: { media: [{ assetId: variantId, version: 2 }], sets: [] },
        },
      },
    });
    await expect(
      fixture.useCase.approve({
        tx: fixture.tx,
        workspaceId,
        actorId,
        quoteId: "quote",
        approved: true,
        idempotencyKey: "video-approval",
      }),
    ).rejects.toThrow(/video.*references/i);
    expect(fixture.reserveForApproval).not.toHaveBeenCalled();
    expect(fixture.consumeQuoteAndEnqueue).not.toHaveBeenCalled();
  });

  it("returns an exact existing video approval receipt despite now-unsupported references", async () => {
    const fixture = approvalFixture();
    const input = {
      tx: fixture.tx,
      workspaceId,
      actorId,
      quoteId: "quote",
      approved: true,
      idempotencyKey: "video-approval",
    };
    const original = await fixture.useCase.approve(input);
    fixture.quote.operation = "video";
    fixture.quote.snapshot = {
      operation: "video",
      prompt: "canonical",
      references: { media: [{ assetId: variantId, version: 2 }] },
    } as typeof fixture.quote.snapshot;
    expect(await fixture.useCase.approve(input)).toEqual({
      ...original,
      reused: true,
    });
    expect(fixture.reserveForApproval).toHaveBeenCalledTimes(1);
  });

  it("reserves from the persisted quote and atomically enqueues the same reservation", async () => {
    const fixture = approvalFixture();
    const input = {
      tx: fixture.tx,
      workspaceId,
      actorId,
      quoteId: "50000000-0000-4000-8000-000000000099",
      approved: true,
      idempotencyKey: "member-approval-0001",
    };
    const first = await fixture.useCase.approve(input);
    const retry = await fixture.useCase.approve(input);
    expect(first).toMatchObject({ state: "queued", reused: false });
    expect(retry).toMatchObject({
      jobId: first.jobId,
      state: "queued",
      reused: true,
    });
    expect(fixture.reserveForApproval).toHaveBeenCalledTimes(1);
    expect(fixture.consumeQuoteAndEnqueue).toHaveBeenCalledTimes(1);
    expect(fixture.reserveForApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        tx: fixture.tx,
        workspaceId,
        actorId,
        operation: "image",
        inputHash: "a".repeat(64),
        capabilityVersion: "cap-v1",
        billingQuoteId: fixture.quote.billingQuoteId,
        idempotencyKey: expect.stringMatching(
          /^creative:approval:[a-f0-9]{64}$/,
        ),
      }),
    );
    expect(fixture.consumeQuoteAndEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        tx: fixture.tx,
        quoteId: input.quoteId,
        billingReservationId: "40000000-0000-4000-8000-000000000099",
      }),
    );
  });

  it("does not persist a job when Billing reservation fails", async () => {
    const fixture = approvalFixture({
      reserve: async () => {
        throw new Error("insufficient credits");
      },
    });
    await expect(
      fixture.useCase.approve({
        tx: fixture.tx,
        workspaceId,
        actorId,
        quoteId: "50000000-0000-4000-8000-000000000099",
        approved: true,
        idempotencyKey: "member-approval-0002",
      }),
    ).rejects.toThrow("insufficient credits");
    expect(fixture.consumeQuoteAndEnqueue).not.toHaveBeenCalled();
  });

  it("rejects a foreign Identity transaction before loading or reserving a quote", async () => {
    const fixture = approvalFixture({
      actorId: "10000000-0000-4000-8000-000000000099",
    });
    await expect(
      fixture.useCase.approve({
        tx: fixture.tx,
        workspaceId,
        actorId,
        quoteId: "50000000-0000-4000-8000-000000000099",
        approved: true,
        idempotencyKey: "member-approval-0003",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(fixture.getQuoteForApproval).not.toHaveBeenCalled();
    expect(fixture.reserveForApproval).not.toHaveBeenCalled();
  });

  it("revalidates a Brand quote inside the member transaction before reserving", async () => {
    const snapshot = {
      operation: "image",
      references: { brand: { schemaVersion: 2, knowledgeRevision: 7 } },
    };
    const fixture = approvalFixture({
      quote: {
        snapshot,
        preparation: {
          status: "quoted",
          inputHash: "a".repeat(64),
          capabilityVersion: "cap-v1",
          snapshot,
        },
      },
    });
    fixture.revalidateInTransaction.mockResolvedValue(false);
    await expect(
      fixture.useCase.approve({
        tx: fixture.tx,
        workspaceId,
        actorId,
        quoteId: "50000000-0000-4000-8000-000000000099",
        approved: true,
        idempotencyKey: "member-approval-0004",
      }),
    ).rejects.toBeInstanceOf(GenerationConflictError);
    expect(fixture.revalidateInTransaction).toHaveBeenCalledWith({
      tx: fixture.tx,
      workspaceId,
      snapshot,
    });
    expect(fixture.reserveForApproval).not.toHaveBeenCalled();
  });

  it("rejects a Brand snapshot without its persisted preparation binding", async () => {
    const snapshot = {
      operation: "image",
      references: { brand: { schemaVersion: 2, knowledgeRevision: 7 } },
    };
    const fixture = approvalFixture({ quote: { snapshot, preparation: null } });
    await expect(
      fixture.useCase.approve({
        tx: fixture.tx,
        workspaceId,
        actorId,
        quoteId: "50000000-0000-4000-8000-000000000099",
        approved: true,
        idempotencyKey: "member-approval-0005",
      }),
    ).rejects.toBeInstanceOf(GenerationConflictError);
    expect(fixture.reserveForApproval).not.toHaveBeenCalled();
  });
});

describe("captured cleanup runner", () => {
  function fixture(terminalConfigured: boolean) {
    const job: GenerationJob = {
      id: "captured-job",
      workspaceId,
      actorId,
      quoteId: "original-quote",
      billingQuoteId: null,
      operation: "image",
      inputSnapshot: {},
      inputHash: "a".repeat(64),
      providerKey: "provider",
      providerClientRef: "original-client",
      providerExternalId: "original-provider-job",
      resultManifest: { objects: [] },
      executionState: "output_verified",
      settlementState: "captured",
      pilotActionOperationId: "original-action",
      reservationId: null,
      claimFence: 9,
      materializationIntents: { "0": { cleanupState: "pending" } },
      outputQuotaState: "committed",
    };
    const repository = {
      getDueWork: vi.fn(async () => [
        { id: "cleanup", jobId: job.id, kind: "cleanup" },
      ]),
      claimWork: vi.fn(async () => true),
      getClaimedJob: vi.fn(async () => job),
      finishWork: vi.fn(async () => {}),
      rescheduleWork: vi.fn(async () => {}),
    };
    const cleanup = vi.fn(async () => {});
    const release = vi.fn(async () => {});
    const billing = {
      quote: vi.fn(),
      reserve: vi.fn(),
      capture: vi.fn(),
      release: vi.fn(),
      lookup: vi.fn(),
    };
    const providerFor = vi.fn(() => null);
    const materialize = vi.fn();
    const runner = createGenerationRunner({
      repository: repository as unknown as GenerationRepository,
      billing,
      access: {
        resolveAndAuthorize: vi.fn(),
        revalidateBeforeDispatch: vi.fn(),
      },
      providerFor,
      materializer: { verifyAndStore: materialize, cleanup },
      ...(terminalConfigured
        ? {
            terminalSettlement: {
              assertHeld: vi.fn(),
              capture: vi.fn(),
              release,
            },
          }
        : {}),
      createLeaseToken: () => "lease",
    });
    return {
      runner,
      job,
      repository,
      cleanup,
      release,
      billing,
      providerFor,
      materialize,
    };
  }
  it("uses storage terminal coordination before completing captured cleanup without releasing the action", async () => {
    const f = fixture(true);
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 1,
    });
    expect(f.cleanup).toHaveBeenCalledOnce();
    expect(f.release).toHaveBeenCalledWith({
      job: f.job,
      leaseToken: "lease",
      claimFence: 9,
    });
    expect(f.repository.finishWork).toHaveBeenCalledOnce();
    expect(f.billing.release).not.toHaveBeenCalled();
    expect(f.billing.capture).not.toHaveBeenCalled();
    expect(f.providerFor).not.toHaveBeenCalled();
    expect(f.materialize).not.toHaveBeenCalled();
  });
  it("leaves captured action and storage settlement pending when deletion remains unknown", async () => {
    const f = fixture(true);
    f.cleanup.mockRejectedValue(new Error("OUTPUT_DELETE_OUTCOME_UNKNOWN"));
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 0,
    });
    expect(f.release).not.toHaveBeenCalled();
    expect(f.repository.finishWork).not.toHaveBeenCalled();
    expect(f.repository.rescheduleWork).toHaveBeenCalledOnce();
    expect(f.billing.release).not.toHaveBeenCalled();
    expect(f.job.settlementState).toBe("captured");
  });
  it("lets a later claim finish when cleanup discovers its claim was lost", async () => {
    const f = fixture(true);
    f.repository.getDueWork.mockResolvedValueOnce([
      { id: "expired", jobId: f.job.id, kind: "cleanup" },
      { id: "current", jobId: f.job.id, kind: "cleanup" },
    ]);
    f.cleanup.mockRejectedValueOnce(new GenerationLeaseLostError());
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 2,
      completed: 1,
    });
    expect(f.repository.rescheduleWork).not.toHaveBeenCalled();
    expect(f.repository.finishWork).toHaveBeenCalledExactlyOnceWith({
      workId: "current",
      leaseToken: "lease",
    });
    expect(f.release).toHaveBeenCalledOnce();
  });

  it("treats lease loss during reschedule as incomplete and propagates other reschedule errors", async () => {
    const f = fixture(true);
    f.cleanup.mockRejectedValue(new Error("OUTPUT_DELETE_OUTCOME_UNKNOWN"));
    f.repository.rescheduleWork.mockRejectedValueOnce(
      new GenerationLeaseLostError(),
    );
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 0,
    });
    const authorityError = new GenerationConflictError(
      "Cleanup proof changed.",
    );
    f.repository.rescheduleWork.mockRejectedValueOnce(authorityError);
    await expect(f.runner.runBatch()).rejects.toBe(authorityError);
    expect(f.repository.finishWork).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
  });

  it("keeps captured cleanup pending before any storage effect when terminal coordination is unavailable", async () => {
    const f = fixture(false);
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 0,
    });
    expect(f.cleanup).not.toHaveBeenCalled();
    expect(f.repository.finishWork).not.toHaveBeenCalled();
    expect(f.repository.rescheduleWork).toHaveBeenCalledOnce();
    expect(f.billing.release).not.toHaveBeenCalled();
  });
});
