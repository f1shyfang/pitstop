import { confirmedContext } from "../domain/context";
import type {
  Context,
  ContextInput,
  LiveContext,
  ModelValidation,
  Ref,
} from "../domain/contracts";
import type { Operation } from "../domain/operations";

export const now = Date.parse("2026-10-29T10:00:00Z");
export const ref = (id: string): Ref => ({
  id,
  revision: "r1",
  contentHash: `${id}-hash`,
  permissionVersion: "p1",
});
export function contextInput(
  overrides: Partial<ContextInput> = {},
): ContextInput {
  const subject = { brandId: "brand-1", productId: null, speakerId: null };
  return {
    id: "context-1",
    use: "generation",
    target: null,
    brief: {
      id: "brief-1",
      revision: "brief-r1",
      headVersion: 1,
      workspaceId: "workspace-1",
      platform: "x",
      subject,
      audience: "Founders",
      topic: "Writing",
      objective: "Teach",
      takeaway: "Be clear",
    },
    briefProcessing: "allowed",
    mode: "rag",
    facts: [
      {
        ref: ref("brand-name"),
        kind: "identity",
        subject,
        statement: "Fastlane",
        qualifiers: [],
        confirmedBy: "owner",
        processing: "allowed",
        publicOutput: "allowed",
        validFrom: null,
        validUntil: null,
      },
      {
        ref: ref("summary"),
        kind: "business_summary",
        subject,
        statement: "Tools for writing.",
        qualifiers: [],
        confirmedBy: "owner",
        processing: "allowed",
        publicOutput: "allowed",
        validFrom: null,
        validUntil: null,
      },
    ],
    examples: [
      {
        ref: ref("post-1"),
        platform: "x",
        body: "One precise idea makes a useful post.",
        authorId: "author-1",
        canonicalId: "canonical-1",
        patternIds: ["hook-1"],
        processing: "allowed",
        publicOutput: "allowed",
        relevant: true,
      },
      {
        ref: ref("post-2"),
        platform: "x",
        body: "Start with a question. Explain the lesson.",
        authorId: null,
        canonicalId: "canonical-2",
        patternIds: [],
        processing: "allowed",
        publicOutput: "allowed",
        relevant: true,
      },
    ],
    rules: [],
    exclusions: [],
    mandatoryRuleFingerprint: "rules-empty",
    bindingVersion: "bridge-1",
    policyVersion: "policy-1",
    modelManifestVersion: "models-1",
    stagePlanVersion: "social-text-v1",
    confirmedAt: new Date(now).toISOString(),
    generationAdmissionUntil: new Date(now + 30 * 60_000).toISOString(),
    ...overrides,
  };
}
export const context = (overrides: Partial<ContextInput> = {}) =>
  confirmedContext(contextInput(overrides));
export function live(c: Context): LiveContext {
  const state = (ref: Ref) => ({
    ref: { ...ref },
    permitted: true,
    eligible: true,
  });
  return {
    workspaceId: c.brief.workspaceId,
    briefRevision: c.brief.revision,
    briefHeadVersion: c.brief.headVersion,
    mandatoryRuleFingerprint: c.mandatoryRuleFingerprint,
    bindingVersion: c.bindingVersion,
    requiredPolicyVersion: c.policyVersion,
    facts: c.facts.map((f) => state(f.ref)),
    examples: c.examples.map((e) => state(e.ref)),
    rules: c.rules.map((r) => state(r.ref)),
    lineageQuarantined: false,
  };
}
export const clean = (c: Context): ModelValidation => ({
  claimsCompleted: true,
  rulesCompleted: true,
  originalityCompleted: true,
  structureCompleted: true,
  structure: { score: 1, notes: [], sections: [] },
  claims: [],
  rules: [],
  originality: c.examples.map((e) => ({
    exampleId: e.ref.id,
    verdict: "distinct",
    reason: "Different wording.",
  })),
});
export const operation = (
  purpose: Operation["purpose"] = "full",
): Operation => ({
  id: "op-1",
  version: 1,
  purpose,
  phase: purpose === "validate" ? "validating" : "generating",
  deadline: now + 480_000,
  lease: "lease-1",
  checks: purpose === "validate" ? { revision1: "pending" } : {},
  admitted: [],
});
