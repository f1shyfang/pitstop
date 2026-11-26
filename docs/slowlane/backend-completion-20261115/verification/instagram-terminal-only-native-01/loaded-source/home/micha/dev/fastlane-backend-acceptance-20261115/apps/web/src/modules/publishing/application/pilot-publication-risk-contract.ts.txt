import { z } from "zod";
export const duplicateRiskAcknowledgementSchema = z.strictObject({
  warningDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  acknowledged: z.literal(true),
});
export type DuplicateRiskAcknowledgement = z.infer<
  typeof duplicateRiskAcknowledgementSchema
>;
export type DuplicateRiskWarning = Readonly<{
  digest: string;
  count: number;
  priorPlacementIds: readonly string[];
}>;
