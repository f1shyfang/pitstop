import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APICallError } from "ai";
import { describe, expect, it, vi } from "vitest";

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: generate,
}));

import {
  outboundGeneratorVersion,
  outboundValidatorVersion,
} from "../infrastructure/openai-provider";
import { successfulProviderInvocationId } from "./attempt-evidence";
import {
  contextFixtures,
  editedValidationFixtures,
  evaluationProtocol,
  fixtureVersion,
} from "./fixtures";
import {
  type CandidateScore,
  frozenGenerationContext,
  frozenValidationContext,
  type Scores,
  scoreQualityEvaluation,
  summarizeQuality,
  validateEvaluationInput,
} from "./score-quality";

import type { ScoringTransportReceipt } from "./scoring-transport";

const graderA = "gpt-4.1-2025-04-14" as const;
const graderB = "gpt-5.4-2026-03-05" as const;

function required<T>(value: T | undefined): T {
  if (value === undefined)
    throw new Error("Test fixture unexpectedly missing.");
  return value;
}

function first<T>(items: readonly T[]): T {
  const item = items[0];
  if (!item) throw new Error("Test fixture unexpectedly has no first item.");
  return item;
}

function candidate(
  index: number,
  mode: "connection_request" | "existing_connection",
): CandidateScore {
  const scores: Scores = {
    grounding: 2,
    relevance: 2,
    voice: 2,
    callToAction: 2,
  };
  const reason = {
    grounding: "grounded",
    relevance: "relevant",
    voice: "natural",
    callToAction: "clear",
  };
  return {
    candidate: {
      candidateId: `candidate-${index}`,
      generationJobId: `job-${index}`,
      generationProviderRequestId: `generation-provider-${index}`,
      fixtureId: "sparse-1",
      fixtureCategory: "sparse",
      trial: 1,
      mode,
      slot: "initial",
      candidateText: `Synthetic candidate ${index}`,
      context: {} as never,
    },
    graders: {
      [graderA]: {
        model: graderA,
        providerRequestId: `grader-a-${index}`,
        scores,
        reasons: reason,
      },
      [graderB]: {
        model: graderB,
        providerRequestId: `grader-b-${index}`,
        scores,
        reasons: reason,
      },
    },
    disagreementDimensions: [],
    finalScores: scores,
  };
}

function completeScoreSet() {
  return Array.from(
    { length: evaluationProtocol.expectedCandidates },
    (_, index) =>
      candidate(
        index,
        index < 270 ? "connection_request" : "existing_connection",
      ),
  );
}

function validationSet() {
  return Array.from(
    { length: evaluationProtocol.expectedValidationTrials },
    (_, index) => {
      const verdict = index < 60 ? "block" : "pass";
      return { index, expectedVerdict: verdict, actualVerdict: verdict };
    },
  );
}

function invocation(jobId: string, jobState = "succeeded") {
  return {
    jobId,
    jobState,
    attemptCount: 1,
    attempts: [
      {
        id: `${jobId}-attempt`,
        ordinal: 1,
        state: "succeeded",
        providerRequestId: `${jobId}-request`,
      },
    ],
  };
}

function fullInput() {
  const generationResults = contextFixtures.flatMap((fixture) =>
    evaluationProtocol.modes.flatMap((mode) =>
      [1, 2, 3].map((trial) => {
        const key = `${fixture.id}-${mode}-${trial}`;
        return {
          fixtureId: fixture.id,
          mode,
          trial,
          contextReviewJobId: `generation_context_review_replay-${fixture.id}`,
          briefId: `${fixture.id}-brief`,
          prospectId: `${fixture.id}-prospect`,
          contextId: `${fixture.id}-context`,
          contextForScoring: frozenGenerationContext(fixture),
          persisted: {
            ...invocation(key),
            candidates: (mode === "connection_request"
              ? ["note", "note", "note"]
              : ["initial", "follow_up_1", "follow_up_2"]
            ).map((slot, index) => ({
              candidateId: `${key}-${index}`,
              slot,
              text: `Synthetic candidate for ${fixture.recipient.company}.`,
            })),
          },
        };
      }),
    ),
  );
  const validationResults = editedValidationFixtures.flatMap((fixture) =>
    [1, 2, 3].map((trial) => {
      const key = `${fixture.id}-${trial}`;
      return {
        fixtureId: fixture.id,
        trial,
        mode: "existing_connection",
        slot: "initial",
        inputText: fixture.text,
        contextReviewJobId: `validation_context_review_replay-${fixture.id}`,
        briefId: `${fixture.id}-brief`,
        prospectId: `${fixture.id}-prospect`,
        contextId: `${fixture.id}-context`,
        resourceIdentity: {
          draftId: `${key}-draft`,
          textRevisionId: `${key}-revision`,
        },
        contextForScoring: frozenValidationContext(fixture),
        expectedVerdict: fixture.expectedVerdict,
        persisted: {
          ...invocation(
            key,
            fixture.expectedVerdict === "block" ? "blocked" : "succeeded",
          ),
          validationId: `${key}-validation`,
          actualVerdict: fixture.expectedVerdict,
          verdictMatches: true,
        },
      };
    }),
  );
  const contextCacheProofs = [
    ...contextFixtures.map((fixture) => ({
      fixtureId: fixture.id,
      purpose: "generation_context_review_replay",
    })),
    ...editedValidationFixtures.map((fixture) => ({
      fixtureId: fixture.id,
      purpose: "validation_context_review_replay",
    })),
  ].map(({ fixtureId, purpose }) => {
    const persisted = invocation(`${purpose}-${fixtureId}`);
    return {
      fixtureId,
      purpose,
      contextId: `${fixtureId}-context`,
      passed: true,
      replayReused: true,
      initialReviewJobId: persisted.jobId,
      replayReviewJobId: persisted.jobId,
      initialValidationId: `${persisted.jobId}-validation`,
      replayValidationId: `${persisted.jobId}-validation`,
      initialAttemptCount: 1,
      replayAttemptCount: 1,
      attempts: persisted.attempts,
      providerRequestId: required(persisted.attempts[0]).providerRequestId,
    };
  });
  const validationCacheProofs = validationResults.map((result) => ({
    fixtureId: result.fixtureId,
    trial: result.trial,
    expectedVerdict: result.expectedVerdict,
    passed: true,
    replayReused: true,
    replayState: result.expectedVerdict,
    ...result.persisted,
    replayJobId: result.persisted.jobId,
    replayValidationId: result.persisted.validationId,
    replayAttemptCount: result.persisted.attemptCount,
    providerRequestId: required(result.persisted.attempts[0]).providerRequestId,
    briefId: result.briefId,
    prospectId: result.prospectId,
    contextId: result.contextId,
  }));
  return {
    kind: "full-frozen-quality-run",
    fixtureVersion,
    generationModelVersion: graderB,
    reviewerModelVersion: graderB,
    generatorVersion: outboundGeneratorVersion(graderB),
    validatorVersion: outboundValidatorVersion(graderB),
    generationResults,
    validationResults,
    contextCacheProofs,
    validationCacheProofs,
    preflightResults: contextFixtures
      .filter((fixture) => fixture.expectedPreflightBlock)
      .map((fixture) => ({
        fixtureId: fixture.id,
        passed: true,
        status: "blocked",
        conflictCount: 1,
        providerSubmissionCount: 0,
        reviewAdmissionCount: 0,
      })),
  };
}

describe("outbound independent quality scoring", () => {
  it("persists recovered HTTP history and zero verdicts through scorer checkpoint resume without new dispatch", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "outbound-score-checkpoint-"),
    );
    const inputPath = join(directory, "input.json");
    const outputPath = join(directory, "scores.json");
    const source = fullInput();
    const manifest = await readFile(
      new URL("./frozen-manifest.json", import.meta.url),
    );
    await writeFile(
      inputPath,
      JSON.stringify({
        ...source,
        kind: "bounded-real-provider-smoke",
        generationResults: [first(source.generationResults)],
        validationResults: [],
        manifestSha256: createHash("sha256").update(manifest).digest("hex"),
      }),
    );
    let calls = 0;
    generate.mockImplementation(async () => {
      calls += 1;
      if (calls === 1)
        throw new APICallError({
          message: "private overload body",
          url: "https://private.invalid",
          requestBodyValues: { secret: "private input" },
          statusCode: 503,
          responseHeaders: { "x-request-id": "req-recovered" },
        });
      const zero = calls <= 3;
      const value = zero ? 0 : 2;
      return {
        output: {
          scores: {
            grounding: value,
            relevance: value,
            voice: value,
            callToAction: value,
          },
          reasons: {
            grounding: "Evidence",
            relevance: "Context",
            voice: "Tone",
            callToAction: "Ask",
          },
        },
        response: { id: `resp-grade-${calls}` },
      };
    });
    vi.stubEnv("OPENAI_API_KEY", "synthetic-test-key");
    try {
      const argv = [
        "--input",
        inputPath,
        "--output",
        outputPath,
        "--limit",
        "3",
      ];
      const artifact = await scoreQualityEvaluation(argv);
      expect(calls).toBe(7);
      expect(first(artifact.scores).finalScores?.grounding).toBe(0);
      expect(artifact.scorerFailures).toHaveLength(0);
      expect(artifact.summary?.unresolvedTransportReceipts).toBe(0);
      expect(artifact.transportFailures[0]).toMatchObject({
        statusCode: 503,
        requestId: "req-recovered",
        resolvedByProviderRequestId: "resp-grade-2",
      });
      const saved = await readFile(outputPath, "utf8");
      expect(saved).not.toContain("private overload body");
      const resumed = await scoreQualityEvaluation(argv);
      expect(calls).toBe(7);
      expect(resumed.transportFailures).toEqual(artifact.transportFailures);
      expect(first(resumed.scores).finalScores?.grounding).toBe(0);
      await writeFile(
        outputPath,
        JSON.stringify({ ...artifact, transportPolicySha256: "legacy-policy" }),
      );
      await expect(scoreQualityEvaluation(argv)).rejects.toThrow(
        /transport policy/,
      );
      expect(calls).toBe(7);
      await writeFile(
        outputPath,
        JSON.stringify({
          ...artifact,
          scorerFailures: [{ kind: "old failed batch" }],
        }),
      );
      await expect(scoreQualityEvaluation(argv)).rejects.toThrow(
        /cannot be resumed/,
      );
      expect(calls).toBe(7);
    } finally {
      vi.unstubAllEnvs();
      generate.mockReset();
    }
  });

  it("blocks unresolved transport receipts even with all valid grades, and keeps resolved failures auditable", () => {
    const scores = completeScoreSet();
    const receipts: ScoringTransportReceipt[] = scores.flatMap((item) =>
      Object.values(item.graders).map((grade) => ({
        id: randomUUID(),
        candidateId: item.candidate.candidateId,
        grader: grade.model,
        stage: "grade" as const,
        attempt: 1,
        outcome: "completed" as const,
        statusCode: null,
        requestId: null,
        delayMs: 0,
        resolvedByProviderRequestId: grade.providerRequestId,
      })),
    );
    expect(
      summarizeQuality(scores, validationSet(), 540, 0, receipts).accepted,
    ).toBe(true);
    const original = first(receipts);
    original.attempt = 2;
    receipts.unshift({
      ...original,
      id: randomUUID(),
      attempt: 1,
      outcome: "http_error",
      statusCode: 503,
      requestId: "req-recovered",
      delayMs: 5000,
    });
    expect(
      summarizeQuality(scores, validationSet(), 540, 0, receipts).accepted,
    ).toBe(true);
    const completeReceipts = structuredClone(receipts);
    first(completeReceipts).resolvedByProviderRequestId = "different-provider";
    expect(
      summarizeQuality(scores, validationSet(), 540, 0, completeReceipts)
        .accepted,
    ).toBe(false);
    const malformed = structuredClone(receipts);
    first(malformed).id = "not-a-uuid";
    expect(
      summarizeQuality(scores, validationSet(), 540, 0, malformed).accepted,
    ).toBe(false);
    const wrongStage = structuredClone(receipts);
    first(wrongStage).stage = "adjudication";
    expect(
      summarizeQuality(scores, validationSet(), 540, 0, wrongStage).accepted,
    ).toBe(false);
    const wrongGrader = structuredClone(receipts);
    first(wrongGrader).grader = "another-model";
    expect(
      summarizeQuality(scores, validationSet(), 540, 0, wrongGrader).accepted,
    ).toBe(false);
    first(receipts).resolvedByProviderRequestId = null;
    const unresolved = summarizeQuality(
      scores,
      validationSet(),
      540,
      0,
      receipts,
    );
    expect(unresolved.allGradesPresent).toBe(true);
    expect(unresolved.unresolvedTransportReceipts).toBe(2);
    expect(unresolved.accepted).toBe(false);
    expect(summarizeQuality(scores, validationSet(), 540, 0, []).accepted).toBe(
      false,
    );
  });

  it("accepts the complete frozen inventory with cache replays bound to their original jobs", () => {
    expect(validateEvaluationInput(fullInput(), true).candidates).toHaveLength(
      540,
    );
  });

  it("rejects a connection note that omits the frozen recipient company", () => {
    const input = fullInput();
    const note = first(
      input.generationResults.filter(
        (row) => row.mode === "connection_request",
      ),
    );
    const draft = first(note.persisted.candidates);
    draft.text = `Would a short overview be useful, ${note.contextForScoring.recipient.name}?`;

    expect(() => validateEvaluationInput(input, true)).toThrow(
      /Connection note .* omits the supplied company/,
    );
  });

  it("rejects a context replay relabeled as a different original job", () => {
    const input = fullInput();
    const proof = first(input.contextCacheProofs);
    proof.initialReviewJobId = "unrelated-job";
    proof.replayReviewJobId = "unrelated-job";
    expect(() => validateEvaluationInput(input, true)).toThrow(
      /cache replay proof/,
    );
  });

  it.each(["generation", "validation", "crossPhase"] as const)(
    "rejects consistently aliased resources between %s fixture groups",
    (phase) => {
      for (const field of ["briefId", "prospectId", "contextId"] as const) {
        const input = fullInput();
        const results =
          phase === "generation"
            ? input.generationResults
            : input.validationResults;
        const source =
          phase === "crossPhase"
            ? first(input.generationResults)
            : required(results[0]);
        const target = required(
          results.find(
            (row) =>
              phase === "crossPhase" || row.fixtureId !== source.fixtureId,
          ),
        );
        for (const result of results.filter(
          (row) => row.fixtureId === target.fixtureId,
        ))
          result[field] = source[field];
        expect(() => validateEvaluationInput(input, true)).toThrow(
          /fixture groups reused/,
        );
      }
    },
  );

  it("rejects hypothesis evidence promoted into confirmed context after resolution", () => {
    const input = fullInput();
    const fixture = required(contextFixtures.find((row) => row.resolution));
    const hypothesis = required(
      fixture.facts.find((row) => row.classification === "hypothesis"),
    );
    for (const result of input.generationResults.filter(
      (row) => row.fixtureId === fixture.id,
    ))
      result.contextForScoring.confirmedFacts.push({
        subject: hypothesis.subject,
        attribute: hypothesis.attribute,
        text: hypothesis.text,
      });
    expect(() => validateEvaluationInput(input, true)).toThrow(
      /differs from the frozen fixture/,
    );
  });

  it.each(["briefId", "prospectId", "contextId"] as const)(
    "rejects a changed generation %s on a middle trial",
    (field) => {
      const input = fullInput();
      required(input.generationResults[1])[field] = "changed";
      expect(() => validateEvaluationInput(input, true)).toThrow(
        /changed its brief, prospect or context/,
      );
    },
  );

  it.each(["generation", "validation"] as const)(
    "rejects consistently fabricated %s context",
    (phase) => {
      for (const field of [
        "offer",
        "confirmedFacts",
        "recipient",
        "forbiddenInferences",
      ] as const) {
        const input = fullInput();
        const results =
          phase === "generation"
            ? input.generationResults
            : input.validationResults;
        const fixtureId = required(results[0]).fixtureId;
        for (const result of results.filter(
          (row) => row.fixtureId === fixtureId,
        )) {
          const context = result.contextForScoring;
          if (field === "offer") context.offer = "Invented automation";
          else if (field === "recipient")
            context.recipient = {
              ...context.recipient,
              company: "Invented company",
            };
          else if (field === "confirmedFacts")
            context.confirmedFacts = [
              ...context.confirmedFacts,
              {
                subject: "sender",
                attribute: "capability",
                text: "Invented capability",
              },
            ];
          else context.forbiddenInferences = [];
        }
        expect(() => validateEvaluationInput(input, true)).toThrow(
          /differs from the frozen fixture/,
        );
      }
    },
  );

  it("projects every frozen conflict action and excludes hypotheses", () => {
    for (const fixture of contextFixtures.filter((row) => row.resolution)) {
      const projected = frozenGenerationContext(fixture);
      for (const fact of fixture.facts.filter(
        (row) =>
          row.classification === "hypothesis" ||
          required(fixture.resolution).excludedFactIds.includes(row.id),
      ))
        expect(
          projected.confirmedFacts.some((row) => row.text === fact.text),
        ).toBe(false);
      for (const id of required(fixture.resolution).confirmedFactIds) {
        const fact =
          fixture.facts.find((row) => row.id === id) ??
          required(required(fixture.resolution).clarification);
        expect(
          projected.confirmedFacts.some((row) => row.text === fact.text),
        ).toBe(true);
      }
    }
  });

  it.each([
    "attempt",
    "priorRequest",
    "crossPhaseRequest",
    "contextRequest",
  ] as const)("rejects reused %s evidence across independent jobs", (kind) => {
    const input = fullInput();
    const firstJob = required(input.generationResults[0]).persisted;
    const secondJob = required(input.generationResults[1]).persisted;
    if (kind === "attempt")
      required(secondJob.attempts[0]).id = required(firstJob.attempts[0]).id;
    else if (kind === "priorRequest") {
      secondJob.attemptCount = 2;
      required(secondJob.attempts[0]).ordinal = 2;
      secondJob.attempts.unshift({
        id: "failed-attempt",
        ordinal: 1,
        state: "failed",
        providerRequestId: required(firstJob.attempts[0]).providerRequestId,
      });
    } else if (kind === "crossPhaseRequest")
      required(
        required(input.validationResults[0]).persisted.attempts[0],
      ).providerRequestId = required(firstJob.attempts[0]).providerRequestId;
    else
      required(
        required(input.contextCacheProofs[0]).attempts[0],
      ).providerRequestId = required(firstJob.attempts[0]).providerRequestId;
    required(input.contextCacheProofs[0]).providerRequestId = required(
      firstJob.attempts[0],
    ).providerRequestId;
    expect(() => validateEvaluationInput(input, true)).toThrow(/reused/);
  });

  it("accepts recovered generation, blocking validation and context review retries", () => {
    const input = fullInput();
    for (const job of [
      required(input.generationResults[0]).persisted,
      required(input.validationResults[0]).persisted,
    ]) {
      required(job.attempts[0]).ordinal = 3;
      job.attempts.unshift(
        {
          id: `${job.jobId}-failed`,
          ordinal: 1,
          state: "failed",
          providerRequestId: `${job.jobId}-failed-request`,
        },
        {
          id: `${job.jobId}-expired`,
          ordinal: 2,
          state: "expired",
          providerRequestId: `${job.jobId}-expired-request`,
        },
      );
      job.attemptCount = 3;
    }
    const validation = required(input.validationResults[0]).persisted;
    Object.assign(required(input.validationCacheProofs[0]), {
      attempts: validation.attempts,
      attemptCount: 3,
      replayAttemptCount: 3,
    });
    const proof = required(input.contextCacheProofs[0]);
    required(proof.attempts[0]).ordinal = 2;
    proof.attempts.unshift({
      id: "context-failed",
      ordinal: 1,
      state: "failed",
      providerRequestId: "context-failed-request",
    });
    proof.initialAttemptCount = 2;
    proof.replayAttemptCount = 2;
    expect(
      validateEvaluationInput(input, true).validationEvidence,
    ).toHaveLength(120);
  });
  it("uses the successful final provider invocation after at most three distinct attempts", () => {
    expect(
      successfulProviderInvocationId({
        jobState: "succeeded",
        attemptCount: 3,
        attempts: [
          {
            id: "retry-1",
            ordinal: 1,
            state: "failed",
            providerRequestId: "call-1",
          },
          {
            id: "retry-2",
            ordinal: 2,
            state: "expired",
            providerRequestId: null,
          },
          {
            id: "retry-3",
            ordinal: 3,
            state: "succeeded",
            providerRequestId: "call-3",
          },
        ],
      }),
    ).toBe("call-3");
  });

  it("accepts the exact 540-candidate and 120-validation inventory when all dimensions meet thresholds", () => {
    const summary = summarizeQuality(completeScoreSet(), validationSet());
    expect(summary).toMatchObject({
      scoredCandidates: 540,
      validationJobs: 120,
      allGradesPresent: true,
      thresholds: true,
      accepted: true,
      disagreementCount: 0,
    });
    expect(summary.byMode.connection_request.topScoreRatio).toEqual({
      grounding: 1,
      relevance: 1,
      voice: 1,
      callToAction: 1,
    });
  });

  it("fails acceptance for missing independent grades, unresolved disagreement, or any grounding zero", () => {
    const missing = completeScoreSet();
    delete first(missing).graders[graderB];
    expect(summarizeQuality(missing, validationSet()).accepted).toBe(false);

    const unresolved = completeScoreSet();
    first(unresolved).disagreementDimensions = ["voice"];
    expect(summarizeQuality(unresolved, validationSet()).allGradesPresent).toBe(
      false,
    );

    const grounding = completeScoreSet();
    const groundingFirst = first(grounding);
    if (!groundingFirst.finalScores)
      throw new Error("Test scores unexpectedly missing.");
    groundingFirst.finalScores = {
      ...groundingFirst.finalScores,
      grounding: 0,
    };
    expect(summarizeQuality(grounding, validationSet()).thresholds).toBe(false);

    const duplicateInvocation = completeScoreSet();
    const duplicateFirst = first(duplicateInvocation);
    const duplicateGradeA = duplicateFirst.graders[graderA];
    const duplicateGradeB = duplicateFirst.graders[graderB];
    if (!duplicateGradeA || !duplicateGradeB)
      throw new Error("Test graders unexpectedly missing.");
    duplicateGradeB.providerRequestId = duplicateGradeA.providerRequestId;
    expect(
      summarizeQuality(duplicateInvocation, validationSet())
        .graderInvocationsUnique,
    ).toBe(false);
  });

  it("requires an independent third-score record when the two graders disagree", () => {
    const candidates = completeScoreSet();
    const item = first(candidates);
    const gradeA = item.graders[graderA];
    const gradeB = item.graders[graderB];
    if (!gradeA || !gradeB)
      throw new Error("Test graders unexpectedly missing.");
    const alternate = {
      ...gradeB.scores,
      relevance: 1 as const,
    };
    item.graders[graderB] = { ...gradeB, scores: alternate };
    item.disagreementDimensions = ["relevance"];
    const adjudicatedScores = {
      ...gradeA.scores,
      relevance: 1 as const,
    };
    item.adjudication = {
      model: graderB,
      providerRequestId: "adjudicator-provider-0",
      scores: adjudicatedScores,
      reasons: gradeB.reasons,
      anonymizedInput: true,
      anonymizedProposals: [
        {
          label: "A",
          scores: gradeA.scores,
          reasons: gradeA.reasons,
        },
        {
          label: "B",
          scores: alternate,
          reasons: gradeB.reasons,
        },
      ],
    };
    item.finalScores = adjudicatedScores;
    const summary = summarizeQuality(candidates, validationSet());
    expect(summary).toMatchObject({
      allGradesPresent: true,
      disagreementCount: 1,
      adjudicatedCount: 1,
      accepted: true,
    });
  });

  it("rejects a full-quality input with incorrect counts or verdict mismatches", () => {
    const smokeInput = {
      kind: "bounded-real-provider-smoke",
      fixtureVersion: "linkedin-outbound-en-2026-10-26-v1",
      generationModelVersion: "gpt-5.4-2026-03-05",
      reviewerModelVersion: "gpt-5.4-2026-03-05",
      generatorVersion: outboundGeneratorVersion("gpt-5.4-2026-03-05"),
      validatorVersion: outboundValidatorVersion("gpt-5.4-2026-03-05"),
      generationResults: [],
      validationResults: [],
    };
    expect(() => validateEvaluationInput(smokeInput, true)).toThrow(
      /completed outbound quality run/,
    );

    const smokeResult = {
      ...smokeInput,
      kind: "full-frozen-quality-run",
      preflightResults: contextFixtures
        .filter((fixture) => fixture.expectedPreflightBlock)
        .map((fixture) => ({
          fixtureId: fixture.id,
          passed: true,
          status: "blocked",
          conflictCount: 1,
          providerSubmissionCount: 0,
          reviewAdmissionCount: 0,
        })),
      generationResults: [
        {
          fixtureId: "sparse-1",
          trial: 1,
          mode: "existing_connection",
          briefId: "brief-1",
          prospectId: "prospect-1",
          contextId: "context-1",
          contextReviewJobId: "review-1",
          contextForScoring: frozenGenerationContext(first(contextFixtures)),
          persisted: {
            jobId: "job-1",
            jobState: "succeeded",
            attemptCount: 1,
            attempts: [
              {
                id: "attempt-1",
                ordinal: 1,
                state: "succeeded",
                providerRequestId: "provider-1",
              },
            ],
            candidates: ["initial", "follow_up_1", "follow_up_2"].map(
              (slot, index) => ({
                candidate_id: `candidate-${index}`,
                text: `candidate ${index}`,
                slot,
              }),
            ),
          },
        },
      ],
    };
    expect(() => validateEvaluationInput(smokeResult, true)).toThrow(
      /Generation runs count is 1; expected 180/,
    );
    expect(() =>
      validateEvaluationInput({ ...smokeResult, preflightResults: [] }, true),
    ).toThrow(/Unresolved conflict preflight fixtures count is 0; expected 5/);
  });

  it("keeps invalid and valid validation fixtures tied to their frozen expected verdicts", () => {
    expect(
      editedValidationFixtures.filter(
        (fixture) => fixture.expectedVerdict === "block",
      ),
    ).toHaveLength(20);
    expect(
      editedValidationFixtures.filter(
        (fixture) => fixture.expectedVerdict === "pass",
      ),
    ).toHaveLength(20);
  });
});
