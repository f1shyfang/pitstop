import { z } from "zod";
import { publishingModes } from "../contracts";
export const placementEditorContextSchema = z.strictObject({
  workspaceId: z.uuid(),
  placementId: z.uuid(),
  revision: z.number().int().positive(),
  state: z.string(),
  caption: z.string(),
  mode: z.enum(publishingModes),
  audience: z.string(),
  disclosures: z.array(z.string()),
  scheduledAt: z.iso.datetime({ offset: true }),
  timeZone: z.string(),
  chosenOffset: z.string(),
  account: z.strictObject({
    id: z.uuid(),
    label: z.string(),
    revision: z.string().nullable(),
  }),
  media: z.strictObject({
    id: z.uuid(),
    assetVersion: z.string().nullable(),
    durationMs: z.number().int().positive().nullable(),
    previewPath: z.string().nullable(),
  }),
  canCancel: z.boolean(),
  canReschedule: z.boolean(),
  initialApproval: z
    .strictObject({
      digest: z.string().regex(/^[a-f0-9]{64}$/u),
      expiresAt: z.iso.datetime({ offset: true }),
      creativeVersionId: z.uuid(),
      mediaBytes: z.number().int().positive().safe(),
      mediaContentType: z.string().min(1),
      madeForKids: z.boolean(),
      notifySubscribers: z.boolean(),
      duplicateRiskCount: z.number().int().nonnegative().max(50),
      campaignId: z.uuid().nullable(),
      campaignVersion: z.number().int().positive().safe().nullable(),
    })
    .optional(),
  reason: z.string().nullable(),
  instagramReview: z
    .strictObject({
      derivedApprovalId: z.uuid(),
      selectedHashtag: z.string().regex(/^#[A-Za-z0-9_]{1,100}$/u),
    })
    .optional(),
  tiktokChoices: z
    .strictObject({
      allowComment: z.boolean(),
      allowDuet: z.boolean(),
      allowStitch: z.boolean(),
      commercialContent: z.boolean(),
      brandOrganic: z.boolean(),
      brandContent: z.boolean(),
    })
    .nullable(),
});
export type PlacementEditorContext = z.infer<
  typeof placementEditorContextSchema
>;
