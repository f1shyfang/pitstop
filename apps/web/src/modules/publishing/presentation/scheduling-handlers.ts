import { duplicateRiskAcknowledgementSchema } from "../application/pilot-publication-risk-contract";
import { tiktokDirectConsentSchema } from "../application/tiktok-publication-contract";
import "server-only";
import { z } from "zod";
import { readJson } from "@/lib/api/validation";
import { publishingModes } from "../contracts";
import { PublishingError } from "../domain/errors";
import {
  cancelPlacement,
  confirmPlacement,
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
    duplicateRiskAcknowledgement: duplicateRiskAcknowledgementSchema.optional(),
    tiktokDirectConsent: tiktokDirectConsentSchema.optional(),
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
  return reviewPlacement(workspaceId(request), await readJson(request, review));
}
export async function placementConfirmHandler(request: Request) {
  return confirmPlacement(
    workspaceId(request),
    await readJson(
      request,
      z
        .object({
          requestKey: z.string().uuid(),
          placementId: z.string().uuid(),
          expectedRevision: z.number().int().positive(),
          reviewDigest: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict(),
    ),
  );
}
export async function placementRescheduleReviewHandler(request: Request) {
  return reviewPlacementReschedule(
    workspaceId(request),
    await readJson(
      request,
      z
        .object({
          requestKey: z.string().uuid(),
          placementId: z.string().uuid(),
          expectedRevision: z.number().int().positive(),
          tiktokDirectConsent: tiktokDirectConsentSchema.optional(),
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
    ),
  );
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
        })
        .strict(),
    ),
  );
}
