import { describe, expect, it } from "vitest";
import {
  outboundGeneratorVersion,
  outboundValidatorVersion,
} from "../infrastructure/openai-provider";
import { successfulProviderInvocationId } from "./attempt-evidence";
import {
  contextFixtures,
  editedValidationFixtures,
  evaluationProtocol,
} from "./fixtures";
import {
  type CandidateScore,
  type Scores,
  summarizeQuality,
  validateEvaluationInput,
} from "./score-quality";

const graderA = "gpt-4.1-2025-04-14" as const;
const graderB = "gpt-5.4-2026-03-05" as const;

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

describe("outbound independent quality scoring", () => {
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
          contextForScoring: {
            sender: "Alex Chen, founder",
            offer: "device inventory software",
            recipient: {
              name: "Mina",
              role: "IT manager",
              company: "Cedar Dental",
            },
            tone: "Concise, professional, conversational and respectful; no pressure or invented familiarity.",
            outcome: "ask whether a short overview would be useful",
            confirmedFacts: [],
            forbiddenInferences: ["No unsupported claims."],
          },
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
