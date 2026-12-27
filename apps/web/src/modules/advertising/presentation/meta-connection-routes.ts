import "server-only";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import {
  createMetaConnectionRuntime,
  findMetaCallbackWorkspace,
} from "../infrastructure/meta-connection-runtime";

const UUID = z.string().uuid();
const startBody = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("connect") }).strict(),
  z
    .object({
      mode: z.literal("reconnect"),
      connectionId: UUID,
      expectedRevision: z.number().int().positive().safe(),
    })
    .strict(),
]);
const selectBody = z
  .object({ selectionId: z.string().regex(/^[A-Za-z0-9_-]{40,64}$/) })
  .strict();
const disconnectBody = z
  .object({ expectedRevision: z.number().int().positive().safe() })
  .strict();

function workspaceId(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const at = parts.indexOf("advertising");
  const id = parts[at + 1];
  if (at < 0 || !id || !UUID.safeParse(id).success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "A valid workspace ID is required.",
    );
  return id;
}
function connectionId(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const id = parts.at(-1);
  if (!id || !UUID.safeParse(id).success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "A valid connection ID is required.",
    );
  return id;
}
function query(request: Request, allowed: string[]): URLSearchParams {
  const params = new URL(request.url).searchParams;
  assertUniqueQuery(params, allowed);
  return params;
}
function assertUniqueQuery(params: URLSearchParams, allowed: string[]) {
  for (const key of params.keys())
    if (!allowed.includes(key))
      throw new IdentityError(
        "VALIDATION_ERROR",
        "Unsupported query parameter.",
      );
  for (const key of allowed)
    if (params.getAll(key).length > 1)
      throw new IdentityError("VALIDATION_ERROR", "Duplicate query parameter.");
}
export function parseConnectionQuery(params: URLSearchParams) {
  assertUniqueQuery(params, ["kind", "connectionId", "limit", "cursor"]);
  const kind = params.get("kind") ?? "connections";
  if (kind !== "connections" && kind !== "accounts")
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Kind must be connections or accounts.",
    );
  const connectionId = params.get("connectionId");
  if (connectionId && kind !== "accounts")
    throw new IdentityError(
      "VALIDATION_ERROR",
      "A connection filter is supported only for account pages.",
    );
  if (connectionId && !UUID.safeParse(connectionId).success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "A valid connection ID is required.",
    );
  return { kind, connectionId, ...pageOptions(params) } as const;
}
export function parsePendingQuery(params: URLSearchParams) {
  assertUniqueQuery(params, ["limit", "cursor"]);
  return pageOptions(params, true);
}
export function parseStartMode(value: unknown) {
  return startBody.parse(value);
}
function pageOptions(params: URLSearchParams, pending = false) {
  const limitText = params.get("limit");
  const limit = limitText === null ? (pending ? 25 : 25) : Number(limitText);
  if (!Number.isInteger(limit) || limit < 1 || limit > (pending ? 100 : 100))
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Page limit must be between 1 and 100.",
    );
  const cursor = params.get("cursor");
  if (cursor && cursor.length > 512)
    throw new IdentityError("VALIDATION_ERROR", "Cursor is invalid.");
  return { limit, cursor };
}

export const getMetaConnections = identityRoute(async (request) => {
  const params = query(request, ["kind", "connectionId", "limit", "cursor"]);
  const options = parseConnectionQuery(params);
  const actor = await requireActor();
  const wid = workspaceId(request);
  return createMetaConnectionRuntime(actor, wid).list({
    actor,
    workspaceId: wid,
    ...options,
  });
});

export const getMetaPending = identityRoute(async (request) => {
  const params = query(request, ["limit", "cursor"]);
  const actor = await requireActor();
  const wid = workspaceId(request);
  return createMetaConnectionRuntime(actor, wid).pending({
    actor,
    workspaceId: wid,
    ...parsePendingQuery(params),
  });
});

export const postMetaConnectionStart = identityRoute(async (request) => {
  guardMutation(request);
  const body = await readJson(request, startBody);
  const actor = await requireActor();
  const wid = workspaceId(request);
  const result = await createMetaConnectionRuntime(actor, wid).start({
    actor,
    workspaceId: wid,
    mode: body,
  });
  return {
    redirectUrl: result.redirectUrl,
    expiresAt: result.expiresAt.toISOString(),
  };
});

export const postMetaAccountSelect = identityRoute(async (request) => {
  guardMutation(request);
  const body = await readJson(request, selectBody);
  const actor = await requireActor();
  const wid = workspaceId(request);
  return createMetaConnectionRuntime(actor, wid).select({
    actor,
    workspaceId: wid,
    selectionId: body.selectionId,
  });
});

export const deleteMetaConnection = identityRoute(async (request) => {
  guardMutation(request);
  const body = await readJson(request, disconnectBody);
  const actor = await requireActor();
  const wid = workspaceId(request);
  return createMetaConnectionRuntime(actor, wid).disconnect({
    actor,
    workspaceId: wid,
    connectionId: connectionId(request),
    expectedRevision: body.expectedRevision,
  });
});

const callbackOutcome = identityRoute(async (request) => {
  const url = new URL(request.url);
  if (url.href.length > 4096)
    return { status: "restart_required" as const, workspaceId: null };
  const params = url.searchParams;
  const allowed = [
    "state",
    "code",
    "error",
    "error_description",
    "error_reason",
  ];
  if (
    [...params.keys()].some((key) => !allowed.includes(key)) ||
    allowed.some((key) => params.getAll(key).length > 1)
  )
    return { status: "restart_required" as const, workspaceId: null };
  const state = params.get("state");
  if (!state || state.length > 512)
    return { status: "restart_required" as const, workspaceId: null };
  const wid = await findMetaCallbackWorkspace(state);
  if (!wid) return { status: "restart_required" as const, workspaceId: null };
  const actor = await requireActor();
  const code = params.get("code") ?? undefined;
  const providerError = ["error", "error_description", "error_reason"].some(
    (key) => params.has(key),
  )
    ? "provider_denied"
    : undefined;
  try {
    const result = await createMetaConnectionRuntime(actor, wid).callback({
      actor,
      workspaceId: wid,
      requestUrl: request.url,
      state,
      code,
      providerError,
    });
    return { status: result.status, workspaceId: wid };
  } catch (error) {
    if (
      error instanceof IdentityError &&
      error.code === "INTERNAL_ERROR" &&
      error.fields?.outcome === "unknown"
    )
      return { status: "unknown" as const, workspaceId: wid };
    throw error;
  }
});

export async function getMetaOAuthCallback(
  request: Request,
): Promise<Response> {
  const result = await callbackOutcome(request);
  let status = "restart_required";
  let workspaceId: string | null = null;
  try {
    const payload = await result.json();
    const data = payload?.data;
    if (
      result.ok &&
      data &&
      ["connected", "denied", "restart_required", "unknown"].includes(
        data.status,
      )
    ) {
      status = data.status;
      workspaceId =
        typeof data.workspaceId === "string" &&
        UUID.safeParse(data.workspaceId).success
          ? data.workspaceId
          : null;
    }
  } catch {}
  const appOrigin = process.env.APP_ORIGIN;
  if (!appOrigin || !/^https:\/\//.test(appOrigin))
    return new Response(null, {
      status: 503,
      headers: {
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  const destination = new URL("/settings/integrations/ad-account", appOrigin);
  destination.searchParams.set("meta_status", status);
  if (workspaceId) destination.searchParams.set("workspaceId", workspaceId);
  return new Response(null, {
    status: 303,
    headers: {
      Location: destination.toString(),
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
