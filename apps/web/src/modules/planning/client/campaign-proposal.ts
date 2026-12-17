import { z } from "zod";

export const proposalUuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
export const proposalDraftSchema = z
  .strictObject({
    objectiveText: z
      .string()
      .refine(
        (value) =>
          value.isWellFormed() &&
          [...value].length <= 2000 &&
          [...value].every((c) => {
            const n = c.codePointAt(0) ?? 0;
            return (
              n === 9 ||
              n === 10 ||
              n === 13 ||
              (n >= 32 && (n < 127 || n > 159))
            );
          }),
      )
      .optional(),
    audienceId: proposalUuid.optional(),
    angleIds: z
      .array(proposalUuid)
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
  })
  .refine((draft) => !draft.angleIds?.length || Boolean(draft.audienceId));
export type ProposalDraft = z.infer<typeof proposalDraftSchema>;
export const proposalDetailSchema = z
  .strictObject({
    id: proposalUuid,
    threadId: proposalUuid,
    requestId: proposalUuid,
    messageId: proposalUuid,
    version: z.number().int().positive().max(2147483647),
    state: z.enum(["proposed", "accepted", "rejected", "superseded"]),
    draft: proposalDraftSchema,
    acceptedCampaignId: proposalUuid.nullable(),
  })
  .refine(
    (value) =>
      (value.state === "accepted") === (value.acceptedCampaignId !== null),
  );
export type ProposalDetail = z.infer<typeof proposalDetailSchema>;
export const proposalDecisionSchema = z
  .strictObject({
    proposalId: proposalUuid,
    state: z.enum(["accepted", "rejected"]),
    version: z.number().int().positive().max(2147483647),
    campaignId: proposalUuid.nullable(),
  })
  .refine(
    (value) => (value.state === "accepted") === (value.campaignId !== null),
  );
export type ProposalDecision = z.infer<typeof proposalDecisionSchema>;
export type ProposalCommand = {
  action: "accept" | "reject";
  key: string;
  body: string;
  version: number;
};
export type ProposalReviewState = {
  open: boolean;
  detail: ProposalDetail | null;
  draft: ProposalDraft | null;
  baseVersion: number;
  needsReview: boolean;
  pending: ProposalCommand | null;
  result: ProposalDecision | null;
  uncertain: boolean;
  resultFromRead: boolean;
  error: string;
};
export const emptyProposalReview = (): ProposalReviewState => ({
  open: false,
  detail: null,
  draft: null,
  baseVersion: 0,
  needsReview: false,
  pending: null,
  result: null,
  uncertain: false,
  resultFromRead: false,
  error: "",
});

const currentChoiceSchema = z.object({
  id: proposalUuid,
  version: z.number().int().positive(),
  active: z.boolean(),
});
export const proposalAudiencePageSchema = z.object({
  items: z.array(currentChoiceSchema.extend({ label: z.string().min(1) })),
});
export const proposalAnglePageSchema = z.object({
  items: z.array(
    currentChoiceSchema.extend({
      audienceId: proposalUuid,
      name: z.string().min(1),
    }),
  ),
  nextCursor: z.string().min(1).max(8192).nullable().optional(),
});
