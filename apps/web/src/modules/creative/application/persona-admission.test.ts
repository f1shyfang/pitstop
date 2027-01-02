import { describe, expect, it, vi } from "vitest";
import type { CreativeTransaction } from "../domain/contracts";
import { hashCreativeInput } from "./creative-service";
import {
  createGenerationService,
  type GenerationRepository,
  generationRequestSchema,
} from "./generation-jobs";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000002";
const tx = {
  appTx: {},
  workspaceContext: { workspaceId, actor: { userId: actorId } },
} as CreativeTransaction;
const approval = {
  tx,
  workspaceId,
  actorId,
  quoteId: "training-quote",
  approved: true,
  idempotencyKey: "approve-training",
};
const request = generationRequestSchema.parse({
  operation: "persona_training",
  personaId: "10000000-0000-4000-8000-000000000003",
  formatKey: "ai",
  modeKey: "ai:image",
  model: "training",
  prompt: "Portrait",
});
const quote = {
  operation: request.operation,
  snapshot: { operation: request.operation },
  billingQuoteId: "billing-quote",
  inputHash: "hash",
  capabilityVersion: "v1",
  expiresAt: new Date("2099-01-01"),
};

function fixture() {
  const getQuoteForApproval = vi
    .fn<GenerationRepository["getQuoteForApproval"]>()
    .mockResolvedValue(quote);
  const reserveForApproval = vi.fn();
  const consumeQuoteAndEnqueue = vi.fn();
  const saveQuote = vi.fn();
  const funding = vi.fn();
  const resolve = vi.fn();
  const prepareInTransaction = vi.fn();
  const service = createGenerationService({
    pilotActions: {
      withAdmissionInTransaction: (_tx, _context, run) =>
        run({
          lookupExistingReplayInTransaction: vi.fn().mockResolvedValue(null),
          prepareInTransaction,
          commitInTransaction: vi.fn(),
        }),
    },
    repository: {
      getQuoteForApproval,
      consumeQuoteAndEnqueue,
      saveQuote,
    } as unknown as GenerationRepository,
    capabilities: { resolve },
    access: { resolveAndAuthorize: vi.fn(), revalidateBeforeDispatch: vi.fn() },
    fundingQuotes: { quote: funding },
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
    service,
    prepareInTransaction,
    getQuoteForApproval,
    resolve,
    funding,
    saveQuote,
    reserveForApproval,
    consumeQuoteAndEnqueue,
  };
}

describe("persona training admission without a reviewed meter", () => {
  it("refuses preparation before resolving a provider", async () => {
    const { service, resolve } = fixture();
    await expect(
      service.prepareQuote({ tx, workspaceId, actorId, request }),
    ).rejects.toThrow("Persona training is not enabled");
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each([
    ["persona_training", "persona_training"],
    ["persona_training", "image"],
    ["persona_base", "persona_training"],
  ] as const)(
    "blocks %s with a %s snapshot at every funding boundary",
    async (operation, snapshotOperation) => {
      const {
        service,
        getQuoteForApproval,
        funding,
        saveQuote,
        reserveForApproval,
        consumeQuoteAndEnqueue,
      } = fixture();
      const persisted = {
        ...quote,
        operation,
        snapshot: { operation: snapshotOperation },
      };
      const prepared = {
        ...persisted,
        workspaceId,
        actorId,
        request: { ...request, operation },
      };
      const billingQuote = {
        quoteId: quote.billingQuoteId,
        price: {},
        expiresAt: quote.expiresAt,
      };
      await expect(service.issueQuote(prepared, tx)).rejects.toThrow(
        "Persona training is not enabled",
      );
      expect(funding).not.toHaveBeenCalled();
      await expect(
        service.persistQuote(tx, { prepared, billingQuote }),
      ).rejects.toThrow("Persona training is not enabled");
      expect(saveQuote).not.toHaveBeenCalled();
      getQuoteForApproval.mockResolvedValue(persisted);
      await expect(service.approve(approval)).rejects.toThrow(
        "Persona training is not enabled",
      );
      expect(reserveForApproval).not.toHaveBeenCalled();
      expect(consumeQuoteAndEnqueue).not.toHaveBeenCalled();
    },
  );

  it("rejects a stored static Pilot binding for training before enqueue", async () => {
    const {
      service,
      getQuoteForApproval,
      prepareInTransaction,
      consumeQuoteAndEnqueue,
    } = fixture();
    getQuoteForApproval.mockResolvedValue({
      ...quote,
      billingQuoteId: null,
      pilotFunding: {
        protocol: "pilot_creative_v1",
        grantId: "grant",
        policyVersion: "mvp-free-pilot-v1",
        policyHash: "policy",
        action: "creative.static",
        units: "1",
      },
    });
    await expect(service.approve(approval)).rejects.toThrow(
      "Persona training is not enabled",
    );
    expect(consumeQuoteAndEnqueue).not.toHaveBeenCalled();
    expect(prepareInTransaction).not.toHaveBeenCalled();
  });

  it("requires explicit approval even for replay", async () => {
    const { service, getQuoteForApproval } = fixture();
    await expect(
      service.approve({ ...approval, approved: false }),
    ).rejects.toThrow("Explicit approval");
    expect(getQuoteForApproval).not.toHaveBeenCalled();
  });

  it("returns only the matching existing job without a second reservation", async () => {
    const {
      service,
      getQuoteForApproval,
      reserveForApproval,
      consumeQuoteAndEnqueue,
    } = fixture();
    const existingJob = {
      id: "submitted-job",
      executionState: "submitted",
      requestHash: hashCreativeInput({
        quoteId: approval.quoteId,
        approved: true,
      }),
    };
    getQuoteForApproval.mockResolvedValue({ ...quote, existingJob });
    await expect(service.approve(approval)).resolves.toEqual({
      jobId: existingJob.id,
      state: "submitted",
      reused: true,
    });
    getQuoteForApproval.mockResolvedValue({
      ...quote,
      existingJob: { ...existingJob, requestHash: "different" },
    });
    await expect(service.approve(approval)).rejects.toThrow("different input");
    expect(reserveForApproval).not.toHaveBeenCalled();
    expect(consumeQuoteAndEnqueue).not.toHaveBeenCalled();
  });
});
