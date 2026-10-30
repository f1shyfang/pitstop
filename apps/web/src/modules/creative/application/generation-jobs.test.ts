import { describe, expect, it, vi } from "vitest";
import type { CreativeTransaction } from "../domain/contracts";
import {
  createGenerationRunner,
  createGenerationService,
  type GenerationBillingPort,
  GenerationConflictError,
  type GenerationJob,
  type GenerationRepository,
  GenerationUnavailableError,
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
    };
    const submit = vi.fn(async () => ({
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
