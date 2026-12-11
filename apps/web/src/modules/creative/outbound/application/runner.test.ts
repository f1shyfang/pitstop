import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { hasGeneratedProductPossessive } from "../infrastructure/product-possessive-policy";
import type { DurableJob, ProviderEvidence } from "./ports";
import { runOutboundJobs } from "./runner";

const job: DurableJob = {
  id: "job-1",
  scope: { workspaceId: "workspace-1", actorId: "actor-1" },
  kind: "generation",
  state: "running",
  cycle: 1,
  attemptCount: 0,
  fence: 1,
  leaseToken: "lease-1",
  deadline: new Date(120_000),
};
const contextFacts = [
  ["sender", "Maya, founder"],
  ["offer", "A tool for deployment reviews"],
  ["audience", "Engineering leaders"],
  ["cta", "Would a short overview help?"],
  ["tone", "Clear and conversational"],
  ["recipient_name", "Alex"],
  ["recipient_role", "Engineering leader"],
  ["recipient_company", "Northstar"],
].map(([subject, text]) => ({
  id: `fact-${subject}`,
  subject,
  text,
  classification: "confirmed" as const,
}));
const context = {
  id: "context-1",
  workspaceId: "workspace-1",
  prospectId: "prospect-1",
  briefRevisionId: "brief-r1",
  prospectRevisionId: "prospect-r1",
  briefSnapshot: {
    sender: "Maya, founder",
    offer: "A tool for deployment reviews",
    audience: "Engineering leaders",
    cta: "Would a short overview help?",
    tone: "Clear and conversational",
    language: "en" as const,
    facts: [],
  },
  prospectSnapshot: {
    name: "Alex",
    role: "Engineering leader",
    company: "Northstar",
    facts: [],
  },
  requiredFactIds: [],
  fieldBindings: {
    sender: "fact-sender",
    offer: "fact-offer",
    audience: "fact-audience",
    cta: "fact-cta",
    tone: "fact-tone",
    recipient_name: "fact-recipient_name",
    recipient_role: "fact-recipient_role",
    recipient_company: "fact-recipient_company",
  },
  reviewVersion: 1,
  reviewerVersion: "validator-v1",
  status: "clear" as const,
  confirmedReviewVersion: 1,
  facts: contextFacts,
  conflicts: [],
};

function generationFixture() {
  const calls: string[] = [];
  let staged: unknown = null;
  const evidence: ProviderEvidence = {
    requestKey: "attempt-1",
    providerRequestId: "provider-1",
    modelVersion: "model-v1",
    settingsVersion: "settings-v1",
  };
  const worker = {
    loadWork: async () => ({
      kind: "generation" as const,
      draft: {
        id: "draft-1",
        workspaceId: "workspace-1",
        prospectId: "prospect-1",
        mode: "connection_request" as const,
        version: 1,
        contextId: "context-1",
        contextEpoch: 1,
        selected: {},
        acceptances: {},
      },
      context,
      fingerprint: {
        draftId: "draft-1",
        prospectId: "prospect-1",
        mode: "connection_request" as const,
        contextId: "context-1",
        contextReviewVersion: 1,
        contextEpoch: 1,
        generatorVersion: "generator-v1",
        slots: ["note"] as const,
        targetRevisionIds: [null],
        precedingRevisionIds: [],
      },
      operation: "whole_set" as const,
      requestedSlots: ["note", "note", "note"] as const,
      precedingTexts: [],
      promptVersion: "prompt-v1",
      schemaVersion: "schema-v1",
    }),
    readStagedGeneration: async () => staged as never,
    saveProviderEvidence: async () => {},
    bindSuccessfulProviderEvidence: async () => {
      calls.push("bind");
    },
    stageGeneration: async (
      output: { candidates: readonly unknown[]; conflicts: readonly unknown[] },
      evidence: ProviderEvidence,
    ) => {
      calls.push("stage");
      staged = {
        fingerprint: {
          draftId: "draft-1",
          prospectId: "prospect-1",
          mode: "connection_request",
          contextId: "context-1",
          contextReviewVersion: 1,
          contextEpoch: 1,
          generatorVersion: "generator-v1",
          slots: ["note"],
          targetRevisionIds: [null],
          precedingRevisionIds: [],
        },
        request: {
          kind: "generation_request",
          operation: "whole_set",
          promptVersion: "prompt-v1",
          schemaVersion: "schema-v1",
          precedingTexts: [],
        },
        candidates: output.candidates,
        conflicts: output.conflicts,
        evidence,
      };
    },
    blockStagedGenerationConflicts: async (): Promise<"blocked" | null> => {
      calls.push("check-staged-conflicts");
      return null;
    },
    beginSettlement: async () => {
      calls.push("begin-settlement");
    },
    getObligation: async () => ({
      id: "obligation-1",
      generationRequestId: "request-1",
      workspaceId: "workspace-1",
      quoteId: "quote-1",
      reservationId: "reservation-1",
      quotedAmount: "3",
      policyVersion: "price-v1",
      publication: "unpublished" as const,
      discardReason: null,
      fence: 1,
    }),
    publishCandidates: async () => {
      calls.push("publish");
      return { published: true as const, disposition: "publish" as const };
    },
    markUndeliverable: async () => {
      calls.push("mark-undeliverable");
    },
    finishDiscardedGeneration: async () => {
      calls.push("finish-discarded");
    },
  };
  const jobRepository = {
    claim: async () => job,
    attemptRecords: async () => [],
    prepareAttempt: async () => ({
      ordinal: 1,
      key: "attempt-1",
      fence: 1,
      deadline: new Date(30_000),
    }),
    renewLease: async () => true,
    markDispatched: async () => true,
    recordAttemptState: async () => true,
    transition: async () => true,
  };
  const transactions = {
    serviceMutation: async <T>(_id: string, run: (tx: AppTx) => Promise<T>) =>
      run({} as AppTx),
  };
  const generationProvider = {
    generate: vi.fn(async (input: { slots: readonly string[] }) => {
      calls.push("provider");
      expect(input.slots).toEqual(["note", "note", "note"]);
      return {
        ok: true as const,
        evidence,
        value: {
          candidates: [
            { slot: "note" as const, text: "A note.", factIds: [] },
            { slot: "note" as const, text: "Another note.", factIds: [] },
            { slot: "note" as const, text: "One more note.", factIds: [] },
          ],
          conflicts: [],
        },
      };
    }),
    reconcile: vi.fn(async () => "unknown" as const),
    cancel: vi.fn(async () => {}),
  };
  const billing = {
    settle: vi.fn(async () => {
      calls.push("settle");
      return "debited" as const;
    }),
    release: vi.fn(async () => {
      calls.push("release");
      return "released" as const;
    }),
  };
  return {
    calls,
    worker,
    jobRepository,
    transactions,
    generationProvider,
    billing,
  };
}

describe("durable outbound execution service", () => {
  it("releases a product-possessive rejection without staging, debit, publication or another attempt", async () => {
    const fixture = generationFixture();
    const rejectedText =
      "I thought my interview scheduling software might be relevant.";
    expect(
      hasGeneratedProductPossessive(
        rejectedText,
        "interview scheduling software",
      ),
    ).toBe(true);
    const evidence = {
      requestKey: "attempt-1",
      providerRequestId: "completed-product-possessive-response",
      modelVersion: "model-v1",
      settingsVersion: "settings-v1",
      safeCode: "MODEL_OUTPUT_PRODUCT_POSSESSIVE_INVALID",
    };
    fixture.generationProvider.generate.mockImplementationOnce(async () => {
      fixture.calls.push("provider");
      return {
        ok: false,
        failure: { kind: "terminal", safeCode: evidence.safeCode, evidence },
      } as never;
    });
    const savedEvidence = vi.spyOn(fixture.worker, "saveProviderEvidence");
    const staged = vi.spyOn(fixture.worker, "stageGeneration");
    const published = vi.spyOn(fixture.worker, "publishCandidates");
    const summary = await runOutboundJobs(
      {
        discoverRunnableIds: async () => [job.id],
        transactions: fixture.transactions as never,
        jobs: fixture.jobRepository as never,
        worker: (() => fixture.worker) as never,
        generationProvider: fixture.generationProvider as never,
        semanticReviewer: {} as never,
        billing: fixture.billing as never,
        clock: { now: () => new Date(0) },
        ids: { next: () => "result-1" },
        config: {
          generationEnabled: true,
          generatorVersion: "generator-v1",
          generationModelVersion: "model-v1",
          reviewerModelVersion: "reviewer-v1",
          settingsVersion: "settings-v1",
          promptVersion: "prompt-v1",
          schemaVersion: "schema-v1",
          validatorVersion: "validator-v1",
        },
      },
      1,
    );
    expect(summary).toMatchObject({
      claimed: 1,
      completed: 0,
      needsAttention: 1,
    });
    expect(fixture.generationProvider.generate).toHaveBeenCalledOnce();
    expect(savedEvidence).toHaveBeenCalledWith("attempt-1", evidence);
    expect(staged).not.toHaveBeenCalled();
    expect(published).not.toHaveBeenCalled();
    expect(fixture.billing.settle).not.toHaveBeenCalled();
    expect(fixture.billing.release).toHaveBeenCalledOnce();
    expect(fixture.calls).toEqual([
      "provider",
      "mark-undeliverable",
      "release",
      "finish-discarded",
    ]);
  });
  it("renews the fenced lease before each bounded dispatch across the original lease expiry", async () => {
    const fixture = generationFixture();
    let current = 0;
    let ordinal = 0;
    const attempts: {
      ordinal: number;
      key: string;
      fence: number;
      deadline: number;
      state: string;
    }[] = [];
    const renewals: number[] = [];
    const mutableJobs = fixture.jobRepository as unknown as Record<
      string,
      unknown
    >;
    mutableJobs.renewLease = vi.fn(
      async (
        _tx: unknown,
        _jobId: string,
        _fence: number,
        _token: string,
        at: Date,
      ) => {
        renewals.push(at.getTime());
        return true;
      },
    );
    mutableJobs.attemptRecords = async () => attempts as never;
    mutableJobs.prepareAttempt = async (
      _tx: unknown,
      _job: unknown,
      at: Date,
    ) => {
      ordinal += 1;
      const deadline = at.getTime() + 30_000;
      const attempt = {
        ordinal,
        key: `attempt-${ordinal}`,
        fence: 1,
        deadline,
        state: "prepared",
      };
      attempts.push(attempt);
      return { ...attempt, deadline: new Date(deadline) };
    };
    mutableJobs.markDispatched = async (
      _tx: unknown,
      _job: unknown,
      key: string,
    ) => {
      const attempt = attempts.find((entry) => entry.key === key);
      if (!attempt) return false;
      attempt.state = "dispatched";
      return true;
    };
    mutableJobs.recordAttemptState = async (
      _tx: unknown,
      _job: unknown,
      key: string,
      state: string,
    ) => {
      const attempt = attempts.find((entry) => entry.key === key);
      if (!attempt) return false;
      attempt.state = state === "failed" ? "transient_failed" : state;
      return true;
    };
    const successfulGenerate = fixture.generationProvider.generate;
    const mutableProvider = fixture.generationProvider as unknown as Record<
      string,
      unknown
    >;
    mutableProvider.generate = vi.fn(
      async (input: { slots: readonly string[] }) => {
        current += 29_000;
        if (ordinal < 3)
          return {
            ok: false as const,
            failure: { kind: "transient" as const, safeCode: "TEMPORARY" },
          };
        return successfulGenerate(input as never) as never;
      },
    );
    const summary = await runOutboundJobs(
      {
        discoverRunnableIds: async () => [job.id],
        transactions: fixture.transactions as never,
        jobs: fixture.jobRepository as never,
        worker: (() => fixture.worker) as never,
        generationProvider: fixture.generationProvider as never,
        semanticReviewer: {} as never,
        billing: fixture.billing as never,
        clock: { now: () => new Date(current) },
        ids: { next: () => "result-1" },
        config: {
          generationEnabled: true,
          generatorVersion: "generator-v1",
          generationModelVersion: "model-v1",
          reviewerModelVersion: "reviewer-v1",
          settingsVersion: "settings-v1",
          promptVersion: "prompt-v1",
          schemaVersion: "schema-v1",
          validatorVersion: "validator-v1",
        },
      },
      1,
    );

    expect(summary).toMatchObject({ claimed: 1, completed: 1 });
    expect(renewals).toEqual([0, 29_000, 58_000]);
    expect(fixture.generationProvider.generate).toHaveBeenCalledTimes(3);
    expect(attempts.map(({ state }) => state)).toEqual([
      "transient_failed",
      "transient_failed",
      "succeeded",
    ]);
  });

  it("uses exact whole-set note cardinality and settles before publication", async () => {
    const fixture = generationFixture();
    const summary = await runOutboundJobs(
      {
        discoverRunnableIds: async () => [job.id],
        transactions: fixture.transactions as never,
        jobs: fixture.jobRepository as never,
        worker: (() => fixture.worker) as never,
        generationProvider: fixture.generationProvider as never,
        semanticReviewer: {} as never,
        billing: fixture.billing as never,
        clock: { now: () => new Date(0) },
        ids: { next: () => "result-1" },
        config: {
          generationEnabled: true,
          generatorVersion: "generator-v1",
          generationModelVersion: "model-v1",
          reviewerModelVersion: "reviewer-v1",
          settingsVersion: "settings-v1",
          promptVersion: "prompt-v1",
          schemaVersion: "schema-v1",
          validatorVersion: "validator-v1",
        },
      },
      1,
    );

    expect(summary).toMatchObject({ claimed: 1, completed: 1 });
    expect(fixture.calls).toEqual([
      "provider",
      "bind",
      "stage",
      "check-staged-conflicts",
      "begin-settlement",
      "settle",
      "publish",
    ]);
  });

  it("does not overlap an unknown provider request after its deadline", async () => {
    const fixture = generationFixture();
    fixture.jobRepository.attemptRecords = async () =>
      [
        {
          ordinal: 1,
          fence: 1,
          key: "attempt-1",
          deadline: 30_000,
          state: "unknown",
          providerEvidence: {
            requestKey: "attempt-1",
            providerRequestId: "provider-1",
            modelVersion: "model-v1",
            settingsVersion: "settings-v1",
          },
        },
      ] as never;
    const summary = await runOutboundJobs(
      {
        discoverRunnableIds: async () => [job.id],
        transactions: fixture.transactions as never,
        jobs: fixture.jobRepository as never,
        worker: (() => fixture.worker) as never,
        generationProvider: fixture.generationProvider as never,
        semanticReviewer: {} as never,
        billing: fixture.billing as never,
        clock: { now: () => new Date(31_000) },
        ids: { next: () => "result-1" },
        config: {
          generationEnabled: true,
          generatorVersion: "generator-v1",
          generationModelVersion: "model-v1",
          reviewerModelVersion: "reviewer-v1",
          settingsVersion: "settings-v1",
          promptVersion: "prompt-v1",
          schemaVersion: "schema-v1",
          validatorVersion: "validator-v1",
        },
      },
      1,
    );

    expect(summary).toMatchObject({ claimed: 1, needsAttention: 1 });
    expect(fixture.generationProvider.generate).not.toHaveBeenCalled();
    expect(fixture.generationProvider.cancel).not.toHaveBeenCalled();
    expect(fixture.billing.release).toHaveBeenCalledOnce();
    expect(fixture.calls).toEqual([
      "mark-undeliverable",
      "release",
      "finish-discarded",
    ]);
  });

  it("completes context review from semantic findings shaped responses", async () => {
    const fixture = generationFixture();
    const reviewJob = { ...job, kind: "context_review" as const };
    fixture.jobRepository.claim = async () => reviewJob;
    const worker = {
      ...fixture.worker,
      loadWork: async () => ({
        kind: "context_review" as const,
        context,
        contentDigest: "digest-1",
      }),
      completeContextReview: async () => {
        fixture.calls.push("complete-context-review");
      },
    };
    const semanticReviewer = {
      review: vi.fn(async () => ({
        ok: true as const,
        evidence: {
          requestKey: "attempt-1",
          providerRequestId: "provider-1",
          modelVersion: "reviewer-v1",
          settingsVersion: "settings-v1",
        },
        value: { conflicts: [], findings: [], mappings: [] },
      })),
      reconcile: vi.fn(async () => "unknown" as const),
    };
    const summary = await runOutboundJobs(
      {
        discoverRunnableIds: async () => [reviewJob.id],
        transactions: fixture.transactions as never,
        jobs: fixture.jobRepository as never,
        worker: (() => worker) as never,
        generationProvider: fixture.generationProvider as never,
        semanticReviewer: semanticReviewer as never,
        billing: fixture.billing as never,
        clock: { now: () => new Date(0) },
        ids: { next: () => "result-1" },
        config: {
          generationEnabled: false,
          generatorVersion: "generator-v1",
          generationModelVersion: "model-v1",
          reviewerModelVersion: "reviewer-v1",
          settingsVersion: "settings-v1",
          promptVersion: "prompt-v1",
          schemaVersion: "schema-v1",
          validatorVersion: "validator-v1",
        },
      },
      1,
    );

    expect(summary).toMatchObject({
      claimed: 1,
      completed: 1,
      needsAttention: 0,
    });
    expect(semanticReviewer.review).toHaveBeenCalledOnce();
    expect(fixture.calls).toContain("complete-context-review");
  });

  it("blocks late generation conflicts and releases before any debit", async () => {
    const fixture = generationFixture();
    const generationProvider = {
      ...fixture.generationProvider,
      generate: vi.fn(async () => {
        fixture.calls.push("provider");
        return {
          ok: true as const,
          evidence: {
            requestKey: "attempt-1",
            providerRequestId: "provider-1",
            modelVersion: "model-v1",
            settingsVersion: "settings-v1",
          },
          value: {
            candidates: [
              { slot: "note" as const, text: "A note.", factIds: [] },
              { slot: "note" as const, text: "Another note.", factIds: [] },
              { slot: "note" as const, text: "One more note.", factIds: [] },
            ],
            conflicts: [
              {
                id: "conflict-1",
                factIds: ["fact-offer", "fact-audience"],
                reason: "Evidence disagrees about the intended audience.",
              },
            ],
          },
        };
      }),
    };
    fixture.worker.blockStagedGenerationConflicts = async () => {
      fixture.calls.push("check-staged-conflicts");
      fixture.calls.push("block-context");
      return "blocked";
    };
    const summary = await runOutboundJobs(
      {
        discoverRunnableIds: async () => [job.id],
        transactions: fixture.transactions as never,
        jobs: fixture.jobRepository as never,
        worker: (() => fixture.worker) as never,
        generationProvider: generationProvider as never,
        semanticReviewer: {} as never,
        billing: fixture.billing as never,
        clock: { now: () => new Date(0) },
        ids: { next: () => "result-1" },
        config: {
          generationEnabled: true,
          generatorVersion: "generator-v1",
          generationModelVersion: "model-v1",
          reviewerModelVersion: "reviewer-v1",
          settingsVersion: "settings-v1",
          promptVersion: "prompt-v1",
          schemaVersion: "schema-v1",
          validatorVersion: "validator-v1",
        },
      },
      1,
    );

    expect(summary).toMatchObject({ completed: 1, needsAttention: 0 });
    expect(fixture.billing.settle).not.toHaveBeenCalled();
    expect(fixture.billing.release).toHaveBeenCalledOnce();
    expect(fixture.calls).toEqual([
      "provider",
      "bind",
      "stage",
      "check-staged-conflicts",
      "block-context",
      "mark-undeliverable",
      "begin-settlement",
      "release",
      "finish-discarded",
    ]);
  });
});
