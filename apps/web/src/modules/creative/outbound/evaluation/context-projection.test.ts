import { describe, expect, it } from "vitest";
import type { Context } from "../domain/model";
import { detectStructuredConflicts, resolveContext } from "../domain/policies";
import { contextForScoringFromSnapshot } from "./context-projection";
import { contextFixtures, editedValidationFixtures } from "./fixtures";
import {
  frozenGenerationContext,
  frozenValidationContext,
} from "./score-quality";

describe("actual harness context projection", () => {
  it.each(
    editedValidationFixtures.map((fixture) => [fixture.id, fixture] as const),
  )(
    "matches the validation wrapper projection for %s without derived snapshot facts",
    (_, fixture) => {
      const actual = contextForScoringFromSnapshot(
        {
          briefSnapshot: {
            sender: "Alex, founder",
            offer: "a release checklist editor",
            audience: "Engineering leads",
            cta: "Would a short example be useful?",
            tone: "Concise, professional and conversational",
            language: "en",
            facts: fixture.confirmedFacts,
          },
          prospectSnapshot: {
            name: "Jamie",
            role: "Engineering manager",
            company: "Cedar Apps",
            facts: [],
          },
          facts: fixture.confirmedFacts,
        },
        [
          "No prior messages, meetings, connection acceptance, reads, replies or relationship are established.",
          "Do not infer the prospect has a problem, budget or buying intent merely from their role.",
          "Do not invent customers, metrics, guarantees, integrations or capabilities beyond the supplied offer.",
        ],
      );
      const normalized = {
        ...actual,
        recipient: {
          name: actual.recipient.name,
          role: actual.recipient.role,
          company: actual.recipient.company,
        },
      };
      expect(JSON.stringify(normalized)).toBe(
        JSON.stringify(frozenValidationContext(fixture)),
      );
    },
  );
  it.each(contextFixtures.map((fixture) => [fixture.id, fixture] as const))(
    "matches frozen context for %s including domain conflict resolution",
    (_, fixture) => {
      const brief = {
        sender: `${fixture.sender.name}, ${fixture.sender.role}`,
        offer: fixture.offer,
        audience: fixture.recipient.role,
        cta: fixture.outcome,
        tone: fixture.tone,
        language: "en" as const,
        facts: fixture.facts,
      };
      const prospect = { ...fixture.recipient, facts: [] };
      const fieldFacts = [
        ["sender", brief.sender],
        ["offer", brief.offer],
        ["audience", brief.audience],
        ["cta", brief.cta],
        ["tone", brief.tone],
        ["recipient_name", prospect.name],
        ["recipient_role", prospect.role],
        ["recipient_company", prospect.company],
      ]
        .filter(([, text]) => Boolean(text))
        .map(([subject, text], index) => ({
          id: `field-${index}`,
          subject: subject ?? "",
          text: text ?? "",
          classification: "confirmed" as const,
        }));
      const facts = [...brief.facts, ...fieldFacts];
      let snapshot: Context = {
        id: "original",
        workspaceId: "workspace",
        prospectId: "prospect",
        briefRevisionId: "brief-revision",
        prospectRevisionId: "prospect-revision",
        briefSnapshot: brief,
        prospectSnapshot: prospect,
        facts,
        fieldBindings: Object.fromEntries(
          fieldFacts.map((fact) => [fact.subject, fact.id]),
        ),
        requiredFactIds: fieldFacts.map((fact) => fact.id),
        reviewVersion: 1,
        reviewerVersion: "test",
        status: "pending",
        confirmedReviewVersion: null,
        conflicts: detectStructuredConflicts(facts),
      };
      const resolution = fixture.resolution;
      if (resolution) {
        const conflict = snapshot.conflicts[0];
        if (!conflict) throw new Error("Expected frozen conflict missing.");
        snapshot = resolveContext(
          snapshot,
          [
            resolution.action === "choose"
              ? {
                  conflictId: conflict.id,
                  choice: "select",
                  selectedFactId: resolution.confirmedFactIds[0] ?? "",
                }
              : resolution.action === "replace" && resolution.clarification
                ? {
                    conflictId: conflict.id,
                    choice: "replace",
                    replacement: resolution.clarification,
                  }
                : { conflictId: conflict.id, choice: "exclude_all" },
          ],
          "resolved",
        );
      }
      const actual = contextForScoringFromSnapshot(
        snapshot,
        fixture.forbiddenInferences,
      );
      const normalized = {
        ...actual,
        recipient: {
          name: actual.recipient.name,
          role: actual.recipient.role,
          company: actual.recipient.company,
        },
      };
      expect(JSON.stringify(normalized)).toBe(
        JSON.stringify(frozenGenerationContext(fixture)),
      );
    },
  );
});
