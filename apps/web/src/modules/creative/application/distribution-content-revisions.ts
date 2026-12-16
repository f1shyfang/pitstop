import { createHash } from "node:crypto";
import { z } from "zod";

export const GENERATED_CONTENT_PROTOCOL =
  "creative_generated_content_v1" as const;
export const distributionRevisionInputSchema = z.strictObject({
  requestKey: z.uuid().transform((value) => value.toLowerCase()),
  creativeVersionId: z.uuid().transform((value) => value.toLowerCase()),
  mediaId: z.uuid().transform((value) => value.toLowerCase()),
  assetVersion: z.string().regex(/^[1-9][0-9]{0,9}$/),
  annotationRevisionId: z.uuid().transform((value) => value.toLowerCase()),
});
export type DistributionRevisionInput = z.infer<
  typeof distributionRevisionInputSchema
>;
export type GeneratedDistributionRevision = Readonly<{
  id: string;
  contentDigest: string;
  creativeVersionId: string;
  mediaId: string;
  assetVersion: string;
  annotationRevisionId: string;
  caption: string;
  mandatoryDisclosures: readonly string[];
  mandatoryFacts: Readonly<{ generated: true; syntheticMedia: true }>;
  policyRevision: 1;
}>;
export function distributionRevisionRequestDigest(
  workspaceId: string,
  actorId: string,
  input: DistributionRevisionInput,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        GENERATED_CONTENT_PROTOCOL,
        workspaceId,
        actorId,
        input.creativeVersionId,
        input.mediaId,
        input.assetVersion,
        input.annotationRevisionId,
      ]),
    )
    .digest("hex");
}
