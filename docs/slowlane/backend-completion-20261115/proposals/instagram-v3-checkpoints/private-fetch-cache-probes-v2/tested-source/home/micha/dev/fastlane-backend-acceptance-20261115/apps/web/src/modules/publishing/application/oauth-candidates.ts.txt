import { z } from "zod";

export type CandidateMetadata = Readonly<{
  providerSubject: string;
  displayName: string;
  handle: string | null;
  capabilities: Readonly<Record<string, boolean>>;
  credentialRef: string;
  credentialSubjectRef: string;
}>;

export const oauthCandidateMetadataSchema = z
  .array(
    z
      .object({
        providerSubject: z.string().min(1).max(256),
        displayName: z.string().min(1).max(200),
        handle: z.string().max(200).nullable(),
        capabilities: z
          .record(z.string(), z.boolean())
          .refine((value) => Object.keys(value).length <= 8),
        credentialRef: z.string().uuid(),
        credentialSubjectRef: z
          .string()
          .min(1)
          .max(256)
          .regex(/^[A-Za-z0-9._:-]+$/),
      })
      .strict(),
  )
  .max(100);
