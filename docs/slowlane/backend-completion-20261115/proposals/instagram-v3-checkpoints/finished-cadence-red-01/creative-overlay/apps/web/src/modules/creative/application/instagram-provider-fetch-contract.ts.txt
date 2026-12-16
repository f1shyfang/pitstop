import { z } from "zod";

const sha = z.string().regex(/^[a-f0-9]{64}$/u);
export const instagramProviderFetchClaimsSchema = z
  .strictObject({
    protocol: z.literal("creative_instagram_fetch_v1"),
    provider: z.literal("instagram_reel"),
    workspaceId: z.uuid(),
    operationId: z.uuid(),
    phaseId: z.uuid(),
    jobId: z.uuid(),
    jobFence: z.string().regex(/^[1-9][0-9]{0,15}$/),
    placementId: z.uuid(),
    placementRevision: z.number().int().positive(),
    snapshotDigest: sha,
    accountId: z.uuid(),
    accountRevision: z.string().regex(/^[1-9][0-9]{0,15}$/),
    professionalSubject: z.string().regex(/^[0-9]{1,30}$/),
    credentialId: z.uuid(),
    creativeVersionId: z.uuid(),
    mediaId: z.uuid(),
    assetVersion: z.string().regex(/^[1-9][0-9]{0,9}$/),
    objectVersionDigest: sha,
    checksumSha256: sha,
    byteSize: z.number().int().positive().max(52_428_800),
    executionApprovalId: z.uuid(),
    provenanceDigest: sha,
    policyHash: sha,
    technicalReceiptId: z.uuid(),
    technicalDigest: sha,
    issuedAtMs: z.number().int().safe().nonnegative(),
    expiresAtMs: z.number().int().safe(),
    origin: z.url(),
    fetchPolicyRevision: sha,
  })
  .superRefine((v, ctx) => {
    const u = new URL(v.origin);
    if (
      u.protocol !== "https:" ||
      u.origin !== v.origin ||
      u.username ||
      u.password ||
      v.expiresAtMs <= v.issuedAtMs ||
      v.expiresAtMs - v.issuedAtMs > 86_400_000
    )
      ctx.addIssue({
        code: "custom",
        message: "Instagram original fetch lifetime is invalid.",
      });
  });
export type InstagramProviderFetchClaims = z.infer<
  typeof instagramProviderFetchClaimsSchema
>;
