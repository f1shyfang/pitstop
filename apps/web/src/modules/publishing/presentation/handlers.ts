import "server-only";
import { z } from "zod";
import { notFound } from "@/lib/api/errors";
import { readJson } from "@/lib/api/validation";
import {
  createDraft,
  createPlatformRequest,
  listAccounts,
  listPublishingFeed,
  listPlacements,
  listPolicies,
  savePolicy,
} from "../composition";
import { publishingModes } from "../contracts";
import { PublishingError } from "../domain/errors";
import { makeFeedCursor, parseFeedCursor } from "../domain/time";

const workspaceFrom = (request: Request): string => {
  const match = new URL(request.url).pathname.match(/\/workspaces\/([^/]+)/);
  if (!match?.[1]) throw notFound();
  return decodeURIComponent(match[1]);
};

export async function accountsHandler(request: Request) {
  return listAccounts(workspaceFrom(request));
}

export async function feedHandler(request: Request) {
  const workspaceId = workspaceFrom(request);
  const url = new URL(request.url);
  const cursor = url.searchParams.get("cursor") ?? makeFeedCursor(workspaceId, BigInt(0));
  const limitText = url.searchParams.get("limit") ?? "50";
  if (cursor.length > 128)
    throw new PublishingError("VALIDATION_ERROR", "Feed cursor is invalid.");
  if (!/^(?:[1-9]|[1-9][0-9]|100)$/.test(limitText))
    throw new PublishingError("VALIDATION_ERROR", "Feed page size is invalid.");
  return listPublishingFeed(
    workspaceId,
    parseFeedCursor(cursor, workspaceId),
    Number(limitText),
  );
}

export async function draftsHandler(request: Request) {
  const workspaceId = workspaceFrom(request);
  if (request.method === "GET") return listPlacements(workspaceId);
  const input = await readJson(
    request,
    z
      .object({
        requestKey: z.string().uuid(),
        caption: z.string().max(5000).default(""),
        creativeVersionId: z.string().uuid().nullable().default(null),
        mediaId: z.string().uuid().nullable().default(null),
      })
      .strict(),
  );
  return createDraft(workspaceId, input);
}

export async function platformRequestHandler(request: Request) {
  const workspaceId = workspaceFrom(request);
  const input = await readJson(
    request,
    z
      .object({
        platform: z.enum([
          "tiktok",
          "instagram",
          "youtube",
          "linkedin",
          "other",
        ]),
        details: z.string().trim().min(1).max(1000),
      })
      .strict(),
  );
  return createPlatformRequest(workspaceId, input);
}

export async function policiesHandler(request: Request) {
  const workspaceId = workspaceFrom(request);
  if (request.method === "GET") return listPolicies(workspaceId);
  const input = await readJson(
    request,
    z
      .object({
        accountId: z.string().uuid(),
        mode: z.enum(publishingModes),
        automationEnabled: z.boolean(),
        dailyLimit: z.number().int().min(1).max(10),
        timeZone: z.string().min(1).max(64),
      })
      .strict(),
  );
  return savePolicy(workspaceId, input);
}
