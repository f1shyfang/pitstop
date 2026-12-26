import "server-only";
import { z } from "zod";
import { notFound } from "@/lib/api/errors";
import { readJson } from "@/lib/api/validation";
import { parseAccountListQuery } from "../application/account-list";
import { parsePublishingCalendarQuery } from "../application/calendar";
import { parseDraftListQuery } from "../application/draft-list";
import {
  pilotOAuthCancelSchema,
  pilotOAuthDisconnectSchema,
  pilotOAuthSelectSchema,
  pilotOAuthStartSchema,
} from "../application/pilot-oauth-connections";
import { platformRequestInput } from "../application/platform-request";
import {
  cancelOAuthConnection,
  createDraft,
  createPlatformRequest,
  denyOAuthConnection,
  disconnectOAuthConnection,
  editDraft,
  finishOAuthConnection,
  getDraftDetail,
  listAccounts,
  listDrafts,
  listOAuthCandidates,
  listPlatformRequests,
  listPolicies,
  listPublishingCalendar,
  listPublishingFeed,
  readPilotConnectionOpening,
  recoverPilotConnectionOpening,
  savePolicy,
  selectOAuthConnection,
  startOAuthConnection,
} from "../composition";
import { publishingModes } from "../contracts";
import { PublishingError } from "../domain/errors";
import { makeFeedCursor, parseFeedCursor } from "../domain/time";

const workspaceFrom = (request: Request): string => {
  const match = new URL(request.url).pathname.match(/\/workspaces\/([^/]+)/);
  if (!match?.[1]) throw notFound();
  return decodeURIComponent(match[1]);
};

function pathParts(request: Request, suffix: RegExp): string[] {
  const match = new URL(request.url).pathname.match(suffix);
  if (!match) throw notFound();
  return match.slice(1).map(decodeURIComponent);
}

export async function oauthStartHandler(request: Request) {
  const [workspaceId, provider] = pathParts(
    request,
    /\/workspaces\/([^/]+)\/connections\/([^/]+)$/,
  );
  if (!workspaceId || !provider) throw notFound();
  return startOAuthConnection(
    workspaceId,
    provider,
    await readJson(request, pilotOAuthStartSchema),
  );
}

export async function oauthCallbackHandler(request: Request, provider: string) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  const providerError = url.searchParams.get("error");
  if (providerError) return denyOAuthConnection(provider, state);
  return finishOAuthConnection(
    provider,
    {
      state,
      code: url.searchParams.get("code") ?? "",
    },
    request.signal,
  );
}

export async function oauthSelectHandler(request: Request) {
  const [workspaceId, flowId] = pathParts(
    request,
    /\/oauth\/([^/]+)\/([^/]+)\/select$/,
  );
  if (!workspaceId || !flowId) throw notFound();
  const input = await readJson(request, pilotOAuthSelectSchema);
  return selectOAuthConnection(workspaceId, flowId, input);
}

export async function oauthCandidatesHandler(request: Request) {
  const [workspaceId, flowId] = pathParts(
    request,
    /\/oauth\/([^/]+)\/([^/]+)$/,
  );
  if (!workspaceId || !flowId) throw notFound();
  return listOAuthCandidates(workspaceId, flowId);
}
export async function oauthCancelHandler(request: Request) {
  const [workspaceId, flowId] = pathParts(
    request,
    /\/oauth\/([^/]+)\/([^/]+)\/cancel$/,
  );
  if (!workspaceId || !flowId) throw notFound();
  return cancelOAuthConnection(
    workspaceId,
    flowId,
    await readJson(request, pilotOAuthCancelSchema),
  );
}

export async function connectionDisconnectHandler(request: Request) {
  const [workspaceId, accountId] = pathParts(
    request,
    /\/workspaces\/([^/]+)\/accounts\/([^/]+)\/connection$/,
  );
  if (!workspaceId || !accountId) throw notFound();
  return disconnectOAuthConnection(
    workspaceId,
    accountId,
    await readJson(request, pilotOAuthDisconnectSchema),
  );
}

export async function connectionOpeningHandler(request: Request) {
  return readPilotConnectionOpening(workspaceFrom(request));
}
export async function connectionOpeningRecoveryHandler(request: Request) {
  const input = await readJson(
    request,
    z.strictObject({
      operationId: z.uuid(),
      expectedSnapshotSequence: z.string().regex(/^[1-9][0-9]{0,15}$/u),
      disclosureVersion: z.literal("current-publishing-connections-v1"),
    }),
  );
  return recoverPilotConnectionOpening(workspaceFrom(request), input);
}

export async function accountsHandler(request: Request) {
  const workspaceId = workspaceFrom(request);
  return listAccounts(
    workspaceId,
    parseAccountListQuery(new URL(request.url).searchParams, workspaceId),
  );
}

export async function calendarHandler(request: Request) {
  const url = new URL(request.url);
  const workspaceId = workspaceFrom(request);
  return listPublishingCalendar(
    parsePublishingCalendarQuery(url.searchParams, workspaceId),
  );
}

export async function feedHandler(request: Request) {
  const workspaceId = workspaceFrom(request);
  const url = new URL(request.url);
  const cursor =
    url.searchParams.get("cursor") ?? makeFeedCursor(workspaceId, BigInt(0));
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
  if (request.method === "GET") {
    return listDrafts(
      parseDraftListQuery(new URL(request.url).searchParams, workspaceId),
    );
  }
  const input = await readJson(
    request,
    z
      .object({
        requestKey: z.string().uuid(),
        caption: z.string().max(5000).default(""),
        distributionRevisionId: z
          .uuid()
          .transform((value) => value.toLowerCase())
          .optional(),
        creativeVersionId: z.string().uuid().nullable().default(null),
        mediaId: z.string().uuid().nullable().default(null),
        assetVersion: z
          .string()
          .regex(/^[1-9][0-9]{0,9}$/)
          .optional(),
      })
      .strict(),
  );
  return createDraft(workspaceId, input);
}

export async function draftEditHandler(request: Request) {
  const [rawWorkspaceId, rawDraftId] = pathParts(
    request,
    /\/workspaces\/([^/]+)\/drafts\/([^/]+)$/,
  );
  const pathSchema = z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase());
  const workspaceId = pathSchema.safeParse(rawWorkspaceId);
  const draftId = pathSchema.safeParse(rawDraftId);
  if (!workspaceId.success || !draftId.success)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Workspace and draft ids must be UUIDs.",
    );
  const input = await readJson(
    request,
    z
      .object({
        requestKey: z
          .string()
          .uuid()
          .transform((value) => value.toLowerCase()),
        expectedRevision: z.number().int().min(1).max(2_147_483_646),
        caption: z.string().max(5000),
        distributionRevisionId: z
          .uuid()
          .transform((value) => value.toLowerCase())
          .optional(),
        creativeVersionId: z
          .string()
          .uuid()
          .nullable()
          .optional()
          .default(null),
        mediaId: z.string().uuid().nullable().optional().default(null),
        assetVersion: z
          .string()
          .regex(/^[1-9][0-9]{0,9}$/)
          .optional(),
      })
      .strict(),
  );
  return editDraft(workspaceId.data, draftId.data, input);
}

export async function draftDetailHandler(request: Request) {
  const [rawWorkspaceId, rawDraftId] = pathParts(
    request,
    /\/workspaces\/([^/]+)\/drafts\/([^/]+)$/,
  );
  const pathSchema = z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase());
  const workspaceId = pathSchema.safeParse(rawWorkspaceId);
  const draftId = pathSchema.safeParse(rawDraftId);
  if (!workspaceId.success || !draftId.success)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Workspace and draft ids must be UUIDs.",
    );
  return getDraftDetail(workspaceId.data, draftId.data);
}

export async function platformRequestHandler(request: Request) {
  const url = new URL(request.url);
  const workspace = z
    .uuid()
    .safeParse(url.pathname.match(/\/workspaces\/([^/]+)\/requests\/?$/)?.[1]);
  if (!workspace.success || url.search)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Use a valid workspace without query parameters.",
    );
  const workspaceId = workspace.data.toLowerCase();
  if (request.method === "GET") return listPlatformRequests(workspaceId);
  return createPlatformRequest(
    workspaceId,
    await readJson(request, platformRequestInput),
  );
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
        expectedRevision: z.number().int().min(0).max(2_147_483_646).default(0),
        automationEnabled: z.boolean(),
        dailyLimit: z.number().int().min(1).max(10),
        timeZone: z.string().min(1).max(64),
      })
      .strict(),
  );
  return savePolicy(workspaceId, input);
}
