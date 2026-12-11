import { z } from "zod";
import {
  briefSchema,
  modeSchema,
  prospectSchema,
  resolutionSchema,
  savedTextSchema,
  slotSchema,
  validationIdentitySchema,
} from "../domain/schemas";

const version = z.number().int().positive();
const requestKey = z.uuid();
export const outboundRequests = {
  createBrief: z.strictObject({ requestKey, snapshot: briefSchema }),
  createProspect: z.strictObject({ requestKey, snapshot: prospectSchema }),
  reviseBrief: z.strictObject({
    expectedVersion: version,
    snapshot: briefSchema,
  }),
  reviseProspect: z.strictObject({
    expectedVersion: version,
    snapshot: prospectSchema,
  }),
  context: z.strictObject({
    requestKey,
    briefRevisionId: z.uuid(),
    prospectRevisionId: z.uuid(),
  }),
  resolve: z.strictObject({
    requestKey,
    expectedReviewVersion: version,
    resolutions: z.array(resolutionSchema).min(1).max(20),
  }),
  confirm: z.strictObject({ expectedReviewVersion: version }),
  draft: z.strictObject({
    requestKey,
    prospectId: z.uuid(),
    contextId: z.uuid(),
    confirmedReviewVersion: version,
    mode: modeSchema,
  }),
  adopt: z.strictObject({
    expectedVersion: version,
    contextId: z.uuid(),
    confirmedReviewVersion: version,
  }),
  edit: z.strictObject({
    expectedVersion: version,
    candidateId: z.uuid().optional(),
    text: savedTextSchema,
  }),
  select: z.strictObject({ expectedVersion: version, revisionId: z.uuid() }),
  review: z.strictObject({ identity: validationIdentitySchema }),
  contextReview: z.strictObject({ expectedReviewVersion: version }),
  retry: z.strictObject({ expectedCycle: version }),
  accept: z.strictObject({
    expectedVersion: version,
    identity: validationIdentitySchema,
    validationId: z.uuid(),
    acknowledgedWarningIds: z.array(z.string().max(200)).max(50),
  }),
  export: z.strictObject({
    expectedVersion: version,
    scope: z.enum(["selected_note", "step", "sequence"]),
    step: slotSchema.optional(),
  }),
  delete: z.strictObject({ expectedVersion: version }),
  quote: z.strictObject({
    mode: modeSchema,
    operation: z.enum(["whole_set", "slot"]),
  }),
  generate: z.strictObject({
    requestKey,
    expectedVersion: version,
    operation: z.enum(["whole_set", "slot"]),
    slot: slotSchema.optional(),
    contextId: z.uuid(),
    quoteToken: z.string().min(1).max(300),
  }),
};
export const outboundPage = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(500).optional(),
});
