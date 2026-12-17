import { instagramReviewSelectionSchema } from "../application/instagram-review-contract";
import { duplicateRiskAcknowledgementSchema } from "../application/pilot-publication-risk-contract";
import { tiktokDirectConsentSchema } from "../application/tiktok-publication-contract";
import { publicInstagramReviewResponse } from "./instagram-review-response";
import "server-only";
import { z } from "zod";
import { readJson } from "@/lib/api/validation";
import { publishingModes } from "../contracts";
import { PublishingError } from "../domain/errors";
import {
  cancelPlacement,
  confirmPlacement,
  confirmPlacementBatch,
  placementSchedulingOptions,
  reviewPlacement,
  reviewPlacementReschedule,
} from "../scheduling-composition";

function workspaceId(request: Request) {
  const value = new URL(request.url).pathname.match(
    /\/workspaces\/([^/]+)\//,
  )?.[1];
  const parsed = z.string().uuid().safeParse(value);
  if (!parsed.success)
    throw new PublishingError("NOT_FOUND", "Workspace not found.");
  return parsed.data;
}
export async function schedulingOptionsHandler(request: Request) {
  const query = z
    .object({ creativeVersionId: z.string().uuid() })
    .strict()
    .safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Choose a valid creative variant.",
    );
  return placementSchedulingOptions(
    workspaceId(request),
    query.data.creativeVersionId,
  );
}
const review = z
  .object({
    requestKey: z.string().uuid(),
    distributionRevisionId: z
      .uuid()
      .transform((value) => value.toLowerCase())
      .optional(),
    draft: z
      .strictObject({
        id: z
          .string()
          .uuid()
          .transform((value) => value.toLowerCase()),
        expectedRevision: z.number().int().min(1).max(2_147_483_646),
      })
      .optional(),
    duplicateRiskAcknowledgement: duplicateRiskAcknowledgementSchema.optional(),
    tiktokDirectConsent: tiktokDirectConsentSchema.optional(),
    instagramReview: instagramReviewSelectionSchema.optional(),
    creativeVersionId: z.string().uuid(),
    mediaId: z.string().uuid(),
    assetVersion: z.string().regex(/^[1-9][0-9]{0,9}$/),
    campaignId: z.string().uuid().nullable(),
    accountId: z.string().uuid(),
    mode: z.enum(publishingModes),
    caption: z.string().max(5000),
    audience: z.enum(["public", "inbox_user_choice"]),
    disclosures: z.array(z.string().min(1).max(120)).max(64),
    providerOptions: z.record(
      z.string().max(64),
      z.union([
        z.string().max(256),
        z.number().finite(),
        z.boolean(),
        z.null(),
      ]),
    ),
    localDateTime: z.string().min(16).max(40),
    timeZone: z.string().min(1).max(64),
    chosenOffset: z
      .string()
      .regex(/^[+-][0-9]{2}:[0-9]{2}$/)
      .optional(),
  })
  .strict();
export async function placementReviewHandler(request: Request) {
  const input = await readJson(request, review);
  const result = await reviewPlacement(workspaceId(request), input, {
    signal: request.signal,
  });
  return input.mode === "instagram_reels"
    ? publicInstagramReviewResponse(result)
    : result;
}
const destination = z
  .object({
    placementId: z.string().uuid(),
    expectedRevision: z.number().int().positive(),
    reviewDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const confirmation = z.union([
  destination.extend({ requestKey: z.string().uuid() }),
  z
    .object({
      requestKey: z.string().uuid(),
      consent: z.literal(true),
      destinations: z
        .array(destination)
        .min(2)
        .max(20)
        .refine(
          (rows) =>
            new Set(rows.map((row) => row.placementId.toLowerCase())).size ===
            rows.length,
          "Each placement can only be confirmed once.",
        ),
    })
    .strict(),
]);

export async function placementConfirmHandler(request: Request) {
  const workspace = workspaceId(request);
  const input = await readJson(request, confirmation);
  return "destinations" in input
    ? confirmPlacementBatch(workspace, input)
    : confirmPlacement(workspace, input);
}
export async function placementRescheduleReviewHandler(request: Request) {
  const input = await readJson(
    request,
    z
      .object({
        requestKey: z.string().uuid(),
        placementId: z.string().uuid(),
        expectedRevision: z.number().int().positive(),
        tiktokDirectConsent: tiktokDirectConsentSchema.optional(),
        instagramReview: instagramReviewSelectionSchema.optional(),
        duplicateRiskAcknowledgement:
          duplicateRiskAcknowledgementSchema.optional(),
        localDateTime: z.string().min(16).max(40),
        timeZone: z.string().min(1).max(64),
        chosenOffset: z
          .string()
          .regex(/^[+-][0-9]{2}:[0-9]{2}$/)
          .optional(),
      })
      .strict(),
  );
  const result = await reviewPlacementReschedule(workspaceId(request), input, {
    signal: request.signal,
  });
  return input.instagramReview ? publicInstagramReviewResponse(result) : result;
}
export async function placementCancelHandler(request: Request) {
  return cancelPlacement(
    workspaceId(request),
    await readJson(
      request,
      z
        .object({
          requestKey: z.string().uuid(),
          placementId: z.string().uuid(),
          expectedRevision: z.number().int().positive(),
          expectedState: z.enum(["draft", "scheduled"]).optional(),
        })
        .strict(),
    ),
  );
}
