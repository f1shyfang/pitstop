import { z } from "zod";

export const structureRole = z.enum([
  "hook",
  "setup",
  "problem",
  "insight",
  "evidence",
  "takeaway",
  "cta",
]);
export const slotNumber = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export const createDraftRequest = z.strictObject({
  workspaceId: z.uuid(),
  sourcePostId: z.uuid(),
  expectedSourceRevision: z.uuid(),
  expectedAnalysisId: z.uuid().nullable(),
  expectedBrandVersion: z.number().int().nonnegative(),
  confirmedAssertions: z.array(z.string().min(1).max(120)).max(30),
  additionalAssertions: z.array(z.string().min(1).max(1000)).max(20),
  brief: z.strictObject({
    audience: z.string().trim().min(1).max(500),
    topic: z.string().trim().min(1).max(500),
    objective: z.string().trim().min(1).max(500),
    takeaway: z.string().trim().min(1).max(1000),
  }),
  voice: z.string().max(1000),
  structureConfirmed: z.boolean(),
  condensedRoles: z.array(structureRole).max(7).optional(),
  supportingContext: z
    .strictObject({
      companyName: z.string().max(500).optional(),
      businessSummary: z.string().max(2000).optional(),
      personalExperience: z.string().max(3000).optional(),
      customerResult: z.string().max(3000).optional(),
      metric: z.string().max(1000).optional(),
    })
    .default({}),
});
export const validateDraftRequest = z.strictObject({
  workspaceId: z.uuid(),
  slot: slotNumber.optional(),
});
export const exportDraftRequest = z.strictObject({
  workspaceId: z.uuid(),
  slot: slotNumber,
});
export const acceptDraftRequest = z.strictObject({
  workspaceId: z.uuid(),
  slot: slotNumber,
  expectedRevision: z.number().int().positive(),
});
export const editSlotRequest = z.strictObject({
  workspaceId: z.uuid(),
  text: z.string().min(1).max(12000),
  expectedRevision: z.number().int().positive(),
});
export const refineDraftRequest = z.strictObject({
  workspaceId: z.uuid(),
  slot: slotNumber,
  instructions: z.string().min(1).max(1500),
});
export const generateDraftRequest = z.strictObject({ workspaceId: z.uuid() });

export type SocialPostBrief = z.infer<typeof createDraftRequest>["brief"];
export type SupportingContext = z.infer<
  typeof createDraftRequest
>["supportingContext"];
export type SocialPostStructureSection = {
  id: string;
  role: z.infer<typeof structureRole>;
  format: "paragraph" | "list" | "line";
  purpose: string;
  quote: string;
};
export type SocialPostRoleMapping = {
  role: z.infer<typeof structureRole>;
  format: "paragraph" | "list" | "line";
  purpose: string;
  start: number;
  end: number;
  quote: string;
};
export type SocialPostValidation = {
  passed: boolean;
  checkedAt: string;
  receipt?: string;
  factualSupport: { passed: boolean; unsupported: unknown[] };
  rules: { passed: boolean; violations: unknown[] };
  copyFidelity: { passed: boolean; score: number; notes: unknown[] };
  structureFidelity: {
    passed: boolean;
    score: number;
    notes: string[];
    sections: SocialPostRoleMapping[];
  };
};
export type SocialPostDraftSlot = {
  slot: 1 | 2 | 3;
  text: string;
  revision: number;
  validation: SocialPostValidation | null;
  acceptedAt: string | null;
};
export type SocialPostPrefill = {
  brandKit: {
    version: number;
    assertions: Array<{ id: string; text: string; source: string }>;
    voice: string;
    audience: string;
    rules: string[];
  };
  confirmationRequired: true;
  bindingVersion: number;
  allowance: { used: number; limit: number };
  reference: null | {
    postId: string;
    revisionId: string;
    analysisId: string;
    analysisVersion: number;
    body: string;
    proposedStructure: SocialPostStructureSection[];
    needsCondensation: boolean;
  };
};
export type SocialPostCapabilities = {
  available: boolean;
  missing: string[];
  allowance: { used: number; limit: number };
};
export type SocialPostDraft = {
  id: string;
  workspaceId: string;
  sourcePostId: string;
  sourceRevisionId: string;
  sourceAnalysisId: string | null;
  sourceAnalysisVersion: number | null;
  bindingVersion: number;
  brandVersion: number;
  mode: "reference_adaptation";
  state: "draft" | "accepted";
  sourceStatus: "available" | "revoked";
  reference: {
    body: string;
    createdAt: string;
    sections: SocialPostStructureSection[];
    permissionVersion?: string;
    permissionSnapshot?: Array<{
      recordingId: string;
      permissionVersion: number;
    }>;
  };
  context: {
    assertions: Array<{
      id: string;
      text: string;
      origin: "brand_kit" | "user";
      confirmed: true;
    }>;
  };
  brief: SocialPostBrief;
  voice: string;
  structure: unknown;
  slots: SocialPostDraftSlot[];
  createdAt: string;
  updatedAt: string;
};
export type SocialPostJob = {
  id: string;
  draftId: string;
  state: "pending" | "running" | "succeeded" | "failed" | "unknown";
  operation: "generate" | "refine";
  error: string | null;
  createdAt: string;
  updatedAt: string;
};
export type SocialPostDraftDetails = {
  draft: SocialPostDraft;
  latestJob?: SocialPostJob | null;
  allowance?: { used: number; limit: number };
};
