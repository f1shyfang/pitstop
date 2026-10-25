import "server-only";
import { z } from "zod";
import { readJson } from "@/lib/api/validation";
import { notFound } from "@/lib/api/errors";
import { createDraft, createPlatformRequest, listAccounts, listPlacements } from "../composition";

const workspaceFrom = (request: Request): string => {
  const match = new URL(request.url).pathname.match(/\/workspaces\/([^/]+)/);
  if (!match?.[1]) throw notFound();
  return decodeURIComponent(match[1]);
};

export async function accountsHandler(request: Request) {
  return listAccounts(workspaceFrom(request));
}

export async function draftsHandler(request: Request) {
  const workspaceId = workspaceFrom(request);
  if (request.method === "GET") return listPlacements(workspaceId);
  const input = await readJson(request, z.object({
    requestKey: z.string().uuid(),
    caption: z.string().max(5000).default(""),
    creativeVersionId: z.string().uuid().nullable().default(null),
    mediaId: z.string().uuid().nullable().default(null),
  }).strict());
  return createDraft(workspaceId, input);
}

export async function platformRequestHandler(request: Request) {
  const workspaceId = workspaceFrom(request);
  const input = await readJson(request, z.object({
    platform: z.enum(["tiktok", "instagram", "youtube", "linkedin", "other"]),
    details: z.string().trim().min(1).max(1000),
  }).strict());
  return createPlatformRequest(workspaceId, input);
}
