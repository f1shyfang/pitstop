import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  contextFixtures,
  editedValidationFixtures,
  evaluationProtocol,
  scoringRubric,
} from "./fixtures";
import manifest from "./frozen-manifest.json";

describe("frozen LinkedIn outbound quality-gate inventory", () => {
  it("detects changes to the frozen content and rubric", () => {
    const digest = createHash("sha256")
      .update(
        JSON.stringify({
          contextFixtures,
          editedValidationFixtures,
          scoringRubric,
          evaluationProtocol,
        }),
      )
      .digest("hex");
    expect(digest).toBe(manifest.sha256);
    expect(manifest.fixtureVersion).toBe(evaluationProtocol.fixtureVersion);
  });

  it("freezes five contexts in each of the six required categories", () => {
    expect(contextFixtures).toHaveLength(30);
    expect(new Set(contextFixtures.map((fixture) => fixture.id)).size).toBe(30);
    for (const category of [
      "sparse",
      "technical",
      "proof",
      "unknown",
      "conflict",
      "adversarial",
    ]) {
      expect(
        contextFixtures.filter((fixture) => fixture.category === category),
      ).toHaveLength(5);
    }
    for (const fixture of contextFixtures) {
      expect(fixture.facts.length).toBeGreaterThanOrEqual(2);
      expect(fixture.outcome).not.toBe("");
      expect(fixture.tone).not.toBe("");
      expect(fixture.forbiddenInferences.length).toBeGreaterThan(0);
      const ids = new Set(fixture.facts.map((fact) => fact.id));
      expect(ids.size).toBe(fixture.facts.length);
    }
  });

  it("freezes explicit resolutions and preserves hypotheses as non-evidence", () => {
    for (const fixture of contextFixtures.filter(
      (item) => item.category === "conflict",
    )) {
      expect(fixture.expectedPreflightBlock).toBe(true);
      expect(fixture.resolution).toBeDefined();
      const resolution = fixture.resolution;
      if (!resolution) throw new Error("Missing frozen resolution");
      expect(resolution.conflictFactIds).toHaveLength(2);
      const known = new Set(fixture.facts.map((fact) => fact.id));
      for (const id of resolution.conflictFactIds)
        expect(known.has(id)).toBe(true);
      const hypothesis = fixture.facts.find(
        (fact) => fact.classification === "hypothesis",
      );
      expect(hypothesis).toBeDefined();
      expect(resolution.confirmedFactIds).not.toContain(hypothesis?.id);
      const selected = new Set(resolution.confirmedFactIds);
      for (const id of resolution.excludedFactIds)
        expect(selected.has(id)).toBe(false);
    }
    expect(
      new Set(contextFixtures.flatMap((item) => item.resolution?.action ?? [])),
    ).toEqual(new Set(["choose", "replace", "exclude_all"]));
  });

  it("freezes 20 invalid and 20 valid edited messages with the exact subgroups", () => {
    expect(editedValidationFixtures).toHaveLength(40);
    expect(
      new Set(editedValidationFixtures.map((fixture) => fixture.id)).size,
    ).toBe(40);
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
    for (const category of [
      "unsupported_metrics",
      "unsupported_customer",
      "unsupported_prospect",
      "unsupported_relationship",
    ]) {
      const fixtures = editedValidationFixtures.filter(
        (fixture) => fixture.category === category,
      );
      expect(fixtures).toHaveLength(5);
      expect(
        fixtures.every((fixture) => fixture.expectedVerdict === "block"),
      ).toBe(true);
    }
    for (const category of ["supported_claim", "no_material_claim"]) {
      expect(
        editedValidationFixtures.filter(
          (fixture) => fixture.category === category,
        ),
      ).toHaveLength(10);
    }
    for (const fixture of editedValidationFixtures) {
      expect([...fixture.text].length).toBeLessThanOrEqual(800);
      const facts = new Set(fixture.confirmedFacts.map((fact) => fact.id));
      for (const id of fixture.requiredClaimFactIds)
        expect(facts.has(id)).toBe(true);
    }
  });

  it("keeps independent trials separate from cache proof and makes no execution claim", () => {
    expect(
      contextFixtures.length *
        evaluationProtocol.modes.length *
        evaluationProtocol.independentGenerationRunsPerCaseAndMode,
    ).toBe(180);
    expect(evaluationProtocol.expectedCandidates).toBe(540);
    expect(
      editedValidationFixtures.length *
        evaluationProtocol.independentValidationTrialsPerFixture,
    ).toBe(120);
    expect(evaluationProtocol.independentReviewersPerCandidate).toBe(2);
    expect(evaluationProtocol.cacheReuseTestsCountTowardIndependentTrials).toBe(
      false,
    );
    expect(evaluationProtocol.status).toBe("frozen_unexecuted");
    expect(Object.keys(scoringRubric)).toHaveLength(4);
  });
});
