import "server-only";
import { type SQL, sql } from "drizzle-orm";
import { guardMutation } from "@/lib/api/route";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspace, withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";
import type { PlanningCapability } from "../domain/contracts";

registerAuditActions("planning", {
  "objective.updated": {
    targetType: "objective",
    metadata: { fields: { kind: "fields", values: ["text"] } },
  },
  "campaign.created": { targetType: "campaign", metadata: {} },
  "campaign.updated": {
    targetType: "campaign",
    metadata: {
      fields: {
        kind: "fields",
        values: [
          "audience",
          "objective",
          "angles",
          "accounts",
          "channel",
          "format",
          "pace",
          "spoken_captions",
          "step",
        ],
      },
    },
  },
  "campaign.revised": { targetType: "campaign", metadata: {} },
  "campaign.archived": { targetType: "campaign", metadata: {} },
  "thread.created": { targetType: "thread", metadata: {} },
  "thread.renamed": {
    targetType: "thread",
    metadata: { fields: { kind: "fields", values: ["title"] } },
  },
  "message.created": {
    targetType: "message",
    metadata: {
      intent: {
        kind: "enum",
        values: ["general", "campaign", "image", "video", "script"],
      },
    },
  },
  "preferences.updated": {
    targetType: "preferences",
    metadata: {
      fields: {
        kind: "fields",
        values: [
          "people",
          "business_name",
          "influencers",
          "caption_style",
          "text_styles",
          "tiktok_ai_label",
          "warmed_ad_label",
        ],
      },
    },
  },
  "relay_policy.updated": {
    targetType: "relay_policy",
    metadata: {
      fields: { kind: "fields", values: ["enabled", "daily_limit"] },
    },
  },
});

import {
  PlanningError,
  requireUuid,
  validateObjective,
} from "../domain/contracts";
import {
  preferenceChoices,
  validatePreferences,
  validateRelayPolicy,
} from "../domain/preferences";
import {
  createPlanningHttpHandler,
  type PlanningHttpCommand,
  type PlanningHttpPorts,
} from "../presentation/http";
import {
  PlanningPostgresRepository,
  type PlanningSqlConnection,
} from "./postgres-repository";
import { PlanningSettingsRepository } from "./settings-repository";

function toSqlConnection(tx: AppTx): PlanningSqlConnection {
  return {
    async query<T>(statement: string, parameters: readonly unknown[] = []) {
      const fragments: SQL[] = [];
      const placeholder = /\$(\d+)/gu;
      let offset = 0;
      for (const match of statement.matchAll(placeholder)) {
        const index = match.index ?? 0;
        fragments.push(sql.raw(statement.slice(offset, index)));
        const parameter = parameters[Number(match[1]) - 1];
        fragments.push(sql`${parameter}`);
        offset = index + match[0].length;
      }
      fragments.push(sql.raw(statement.slice(offset)));
      const result = await tx.execute(sql.join(fragments, sql.empty()));
      return { rows: Array.from(result as unknown as T[]) };
    },
  };
}

export function createPlanningIdentityPorts(): PlanningHttpPorts {
  return {
    guardMutation,
    async resolveScope(request, capability: PlanningCapability) {
      const actor = await requireActor();
      const workspaceId = requireUuid(
        new URL(request.url).searchParams.get("workspaceId"),
        "workspaceId",
      );
      const required = capability === "planning.approve" ? "owner" : "member";
      const workspace = await requireWorkspace(actor, workspaceId, required);
      const capabilities = new Set<PlanningCapability>([
        "planning.read",
        "planning.edit",
        "planning.chat",
      ]);
      if (workspace.role === "owner") capabilities.add("planning.approve");
      return {
        actorId: actor.userId,
        workspaceId: workspace.workspaceId,
        role: workspace.role,
        timezone: "UTC",
        capabilities,
      };
    },
    async dispatch(command: PlanningHttpCommand) {
      const actor = await requireActor();
      const workspaceId = command.scope.workspaceId;
      const path = command.segments.join("/");
      const body = command.body ?? {};
      const mutationRole =
        path.endsWith("/approve") ||
        (path.startsWith("relay-policies/") && body.enabled === true)
          ? "owner"
          : "member";
      return withWorkspaceMutation(
        actor,
        workspaceId,
        mutationRole,
        async (tx, context) => {
          const connection = toSqlConnection(tx);
          const repo = new PlanningPostgresRepository(connection);
          const settings = new PlanningSettingsRepository(connection);
          if (path === "objective" && command.method === "GET")
            return { data: await repo.getObjective(workspaceId) };
          if (path === "objective" && command.method === "PATCH") {
            assertFields(body, ["text", "expectedVersion"]);
            const expectedVersion = body.expectedVersion;
            if (
              expectedVersion !== null &&
              (!Number.isInteger(expectedVersion) ||
                Number(expectedVersion) < 1)
            )
              throw new PlanningError(
                "INVALID_INPUT",
                "expectedVersion must be a positive integer or null.",
                422,
              );
            const saved = await repo.saveObjective({
              workspaceId,
              actorId: actor.userId,
              text: validateObjective(body.text),
              expectedVersion: expectedVersion as number | null,
              idempotencyKey: requireKey(command.idempotencyKey),
            });
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "objective.updated",
              "objective",
              saved.id,
              { fields: ["text"] },
            );
            return { data: saved };
          }
          if (path === "campaigns" && command.method === "GET") {
            const pageSize = boundedPageSize(command.query.get("pageSize"));
            const cursor = decodeCursor(
              command.query.get("cursor"),
              workspaceId,
              "campaigns",
            );
            const rows = await repo.listCampaigns(
              workspaceId,
              cursor,
              pageSize,
            );
            const page = rows.slice(0, pageSize);
            const last = page.at(-1);
            const nextCursor =
              rows.length > pageSize && last?.created_at
                ? encodeCursor(
                    workspaceId,
                    last.created_at,
                    last.id,
                    "campaigns",
                  )
                : null;
            return { data: { items: page.map(campaignDto), nextCursor } };
          }
          if (path === "campaigns" && command.method === "POST") {
            assertFields(body, ["audienceId"]);
            if (body.audienceId)
              throw new PlanningError(
                "DEPENDENCY_UNAVAILABLE",
                "Intelligence audience validation is not bound yet.",
                503,
              );
            const result = await repo.createCampaign({
              workspaceId,
              actorId: actor.userId,
              idempotencyKey: requireKey(command.idempotencyKey),
            });
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "campaign.created",
              "campaign",
              result.id,
              {},
            );
            return { data: campaignDto(result) };
          }
          if (
            path.startsWith("campaigns/") &&
            command.method === "GET" &&
            !path.endsWith("/briefs")
          ) {
            const id = requireUuid(command.segments[1], "campaignId");
            const result = await repo.getCampaignDetails(workspaceId, id);
            if (!result)
              throw new PlanningError("NOT_FOUND", "Campaign not found.", 404);
            return { data: result };
          }
          if (path.startsWith("campaigns/") && command.method === "PATCH") {
            const campaignId = requireUuid(command.segments[1], "campaignId");
            assertFields(body, [
              "expectedVersion",
              "audienceId",
              "objectiveText",
              "angleIds",
              "accountRefs",
              "channel",
              "format",
              "pace",
              "spokenCaptions",
              "currentStep",
            ]);
            const expectedVersion = positiveInteger(
              body.expectedVersion,
              "expectedVersion",
            );
            const audienceId =
              body.audienceId === null
                ? null
                : body.audienceId === undefined
                  ? undefined
                  : requireUuid(body.audienceId, "audienceId");
            if (audienceId)
              throw new PlanningError(
                "DEPENDENCY_UNAVAILABLE",
                "Intelligence audience references are not bound yet. The draft was not changed.",
                503,
              );
            const objectiveText =
              body.objectiveText === null
                ? null
                : body.objectiveText === undefined
                  ? undefined
                  : validateObjective(body.objectiveText);
            const angleIds =
              body.angleIds === undefined
                ? undefined
                : parseUuidArray(body.angleIds, "angleIds", 50);
            const accountRefs =
              body.accountRefs === undefined
                ? undefined
                : parseAccountRefs(body.accountRefs);
            if (accountRefs?.length)
              throw new PlanningError(
                "DEPENDENCY_UNAVAILABLE",
                "Publishing account verification is not bound yet. The draft was not changed.",
                503,
              );
            const channel =
              body.channel === null || body.channel === undefined
                ? (body.channel as null | undefined)
                : enumValue(
                    body.channel,
                    ["organic", "paid", "both"] as const,
                    "channel",
                  );
            const format =
              body.format === null || body.format === undefined
                ? (body.format as null | undefined)
                : enumValue(
                    body.format,
                    ["mix", "video", "slideshow"] as const,
                    "format",
                  );
            const pace =
              body.pace === null || body.pace === undefined
                ? (body.pace as null | undefined)
                : enumValue(
                    body.pace,
                    ["daily", "twice_daily", "three_weekly"] as const,
                    "pace",
                  );
            if (
              body.spokenCaptions !== undefined &&
              body.spokenCaptions !== null &&
              typeof body.spokenCaptions !== "boolean"
            )
              throw new PlanningError(
                "INVALID_INPUT",
                "spokenCaptions must be true, false, or null.",
                422,
              );
            const currentStep =
              body.currentStep === undefined
                ? undefined
                : positiveInteger(body.currentStep, "currentStep");
            if (currentStep !== undefined && currentStep > 5)
              throw new PlanningError(
                "INVALID_INPUT",
                "currentStep must be between 1 and 5.",
                422,
              );
            const objective =
              objectiveText === undefined
                ? null
                : await repo.getObjective(workspaceId);
            const result = await repo.patchCampaign({
              workspaceId,
              campaignId,
              actorId: actor.userId,
              idempotencyKey: requireKey(command.idempotencyKey),
              expectedVersion,
              patch: {
                audienceId,
                objectiveText,
                objectiveVersion:
                  objectiveText === undefined
                    ? undefined
                    : (objective?.version ?? null),
                angleIds,
                accountRefs,
                channel,
                format,
                pace,
                spokenCaptions: body.spokenCaptions as
                  | boolean
                  | null
                  | undefined,
                currentStep,
              },
            });
            const fields = campaignAuditFields(body);
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "campaign.updated",
              "campaign",
              result.id,
              { fields },
            );
            return { data: campaignDto(result) };
          }
          if (path.startsWith("campaigns/") && command.method === "POST") {
            const campaignId = requireUuid(command.segments[1], "campaignId");
            const action = command.segments[2];
            if (
              action !== "archive" &&
              action !== "revise" &&
              action !== "review" &&
              action !== "approve"
            )
              throw new PlanningError(
                "NOT_FOUND",
                "Campaign route not found.",
                404,
              );
            assertFields(
              body,
              action === "approve"
                ? ["expectedVersion", "briefId"]
                : ["expectedVersion"],
            );
            const expectedVersion = positiveInteger(
              body.expectedVersion,
              "expectedVersion",
            );
            if (action === "review" || action === "approve")
              throw new PlanningError(
                "DEPENDENCY_UNAVAILABLE",
                "Current audience, angle, and Publishing account validation is not bound. The campaign state was not changed.",
                503,
              );
            const result = await repo.transitionCampaign({
              workspaceId,
              campaignId,
              actorId: actor.userId,
              expectedVersion,
              idempotencyKey: requireKey(command.idempotencyKey),
              action,
            });
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              action === "archive" ? "campaign.archived" : "campaign.revised",
              "campaign",
              result.id,
              {},
            );
            return { data: { campaign: campaignDto(result) } };
          }
          if (path === "threads" && command.method === "GET") {
            const pageSize = boundedPageSize(command.query.get("pageSize"));
            const cursor = decodeCursor(
              command.query.get("cursor"),
              workspaceId,
              "threads",
            );
            const rows = await repo.listThreads(
              workspaceId,
              pageSize,
              cursor ? { updatedAt: cursor.createdAt, id: cursor.id } : null,
            );
            const page = rows.slice(0, pageSize);
            const last = page.at(-1);
            return {
              data: {
                items: page,
                nextCursor:
                  rows.length > pageSize && last
                    ? encodeCursor(
                        workspaceId,
                        last.updatedAt,
                        last.id,
                        "threads",
                      )
                    : null,
              },
            };
          }
          if (path === "threads" && command.method === "POST") {
            assertFields(body, ["title", "campaignId"]);
            const title = optionalText(body.title, 120) ?? "New chat";
            const result = await repo.createThread({
              workspaceId,
              actorId: actor.userId,
              title,
              campaignId: null,
              idempotencyKey: requireKey(command.idempotencyKey),
            });
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "thread.created",
              "thread",
              result.id,
              {},
            );
            return { data: result };
          }
          if (
            path.startsWith("threads/") &&
            command.method === "GET" &&
            !path.endsWith("/messages")
          ) {
            const threadId = requireUuid(command.segments[1], "threadId");
            const thread = await repo.getThread(workspaceId, threadId);
            if (!thread)
              throw new PlanningError("NOT_FOUND", "Chat not found.", 404);
            return { data: thread };
          }
          if (
            path.startsWith("threads/") &&
            path.endsWith("/messages") &&
            command.method === "GET"
          ) {
            const threadId = requireUuid(command.segments[1], "threadId");
            const thread = await repo.getThread(workspaceId, threadId);
            if (!thread)
              throw new PlanningError("NOT_FOUND", "Chat not found.", 404);
            const before = parseOptionalPositiveInteger(
              command.query.get("beforeSequence"),
            );
            const after = parseOptionalPositiveInteger(
              command.query.get("afterSequence"),
            );
            const page = await repo.listMessages({
              workspaceId,
              threadId,
              beforeSequence: before,
              afterSequence: after,
              limit: 50,
            });
            return { data: page };
          }
          if (
            path.startsWith("threads/") &&
            path.endsWith("/messages") &&
            command.method === "POST"
          ) {
            assertFields(body, ["text", "intent", "mediaIds"]);
            const threadId = requireUuid(command.segments[1], "threadId");
            const text = optionalText(body.text, 16000);
            if (!text)
              throw new PlanningError(
                "INVALID_INPUT",
                "Message must contain text.",
                422,
              );
            if (body.mediaIds !== undefined)
              throw new PlanningError(
                "DEPENDENCY_UNAVAILABLE",
                "Creative media references are not connected yet. A filename cannot be attached as uploaded media.",
                503,
              );
            const intent = body.intent;
            if (
              !(
                ["general", "campaign", "image", "video", "script"] as unknown[]
              ).includes(intent)
            )
              throw new PlanningError(
                "INVALID_INPUT",
                "Message intent is invalid.",
                422,
              );
            const result = await repo.appendMessage({
              workspaceId,
              actorId: actor.userId,
              threadId,
              text,
              intent: intent as
                | "general"
                | "campaign"
                | "image"
                | "video"
                | "script",
              idempotencyKey: requireKey(command.idempotencyKey),
              executionAvailable: false,
            });
            const messageId = String(result.message.id);
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "message.created",
              "message",
              messageId,
              { intent },
            );
            return { data: result, status: 202 };
          }
          if (path.startsWith("threads/") && command.method === "PATCH") {
            assertFields(body, ["title", "expectedVersion"]);
            const threadId = requireUuid(command.segments[1], "threadId");
            const expectedVersion = positiveInteger(
              body.expectedVersion,
              "expectedVersion",
            );
            const updated = await repo.renameThread({
              workspaceId,
              threadId,
              expectedVersion,
              title: requiredText(body.title, 120, "title"),
            });
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "thread.renamed",
              "thread",
              updated.id,
              { fields: ["title"] },
            );
            return { data: updated };
          }
          if (path === "preferences" && command.method === "GET")
            return { data: await settings.getPreferences(workspaceId) };
          if (path === "preferences" && command.method === "PATCH") {
            const expectedVersion = positiveInteger(
              body.expectedVersion,
              "expectedVersion",
              true,
            );
            const patch = validatePreferences(
              Object.fromEntries(
                Object.entries(body).filter(
                  ([key]) => key !== "expectedVersion",
                ),
              ),
            );
            const updated = await settings.patchPreferences({
              workspaceId,
              actorId: actor.userId,
              expectedVersion,
              patch,
              idempotencyKey: requireKey(command.idempotencyKey),
            });
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "preferences.updated",
              "preferences",
              workspaceId,
              { fields: preferenceAuditFields(body) },
            );
            return { data: updated };
          }
          if (path === "relay-policies" && command.method === "GET") {
            const saved = await settings.listRelayPolicies(workspaceId);
            const items = preferenceChoices.places.map(
              (place) =>
                saved.find((row) => row.place === place) ?? {
                  workspace_id: workspaceId,
                  place,
                  enabled: false,
                  daily_limit: 1,
                  version: 0,
                  updated_at: null,
                },
            );
            return { data: { items } };
          }
          if (
            path.startsWith("relay-policies/") &&
            command.method === "PATCH"
          ) {
            const place = command.segments[1];
            if (
              !(preferenceChoices.places as readonly string[]).includes(
                place ?? "",
              )
            )
              throw new PlanningError(
                "INVALID_INPUT",
                "Relay policy place is invalid.",
                422,
              );
            assertFields(body, ["expectedVersion", "enabled", "dailyLimit"]);
            const expectedVersion = positiveInteger(
              body.expectedVersion,
              "expectedVersion",
              true,
            );
            const policy = validateRelayPolicy(body);
            if (policy.enabled)
              throw new PlanningError(
                "DEPENDENCY_UNAVAILABLE",
                "Publishing account compatibility is not bound. The policy remains unchanged.",
                503,
              );
            const updated = await settings.patchRelayPolicy({
              workspaceId,
              actorId: actor.userId,
              place: place as (typeof preferenceChoices.places)[number],
              expectedVersion,
              idempotencyKey: requireKey(command.idempotencyKey),
              ...policy,
            });
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "relay_policy.updated",
              "relay_policy",
              `${workspaceId}:${place}`,
              { fields: ["enabled", "daily_limit"] },
            );
            return { data: updated };
          }
          if (
            [
              "audiences",
              "angles",
              "calendar",
              "review-queue",
              "angle-suggestions",
              "requests",
              "proposals",
              "briefs",
              "suggestion-results",
            ].some((part) => path === part || path.startsWith(`${part}/`))
          ) {
            throw new PlanningError(
              "DEPENDENCY_UNAVAILABLE",
              "The required domain service is not bound. Existing Planning data is unchanged.",
              503,
            );
          }
          throw new PlanningError(
            "NOT_FOUND",
            "Planning route not found.",
            404,
          );
        },
      );
    },
  };
}

export const planningIdentityHandler = createPlanningHttpHandler(
  createPlanningIdentityPorts(),
);

async function recordAudit(
  tx: AppTx,
  workspaceId: WorkspaceId,
  actorUserId: UserId,
  action: string,
  targetType: string,
  targetId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await appendAudit(tx, {
    workspaceId,
    actorUserId,
    actorKind: "user",
    action: `planning.${action}`,
    targetType,
    targetId,
    metadata,
  });
}

function campaignAuditFields(body: Record<string, unknown>): string[] {
  const mapping: Record<string, string> = {
    audienceId: "audience",
    objectiveText: "objective",
    angleIds: "angles",
    accountRefs: "accounts",
    channel: "channel",
    format: "format",
    pace: "pace",
    spokenCaptions: "spoken_captions",
    currentStep: "step",
  };
  return Object.entries(mapping).flatMap(([key, value]) =>
    Object.hasOwn(body, key) ? [value] : [],
  );
}

function preferenceAuditFields(body: Record<string, unknown>): string[] {
  const mapping: Record<string, string> = {
    people: "people",
    businessName: "business_name",
    influencers: "influencers",
    captionStyle: "caption_style",
    textStyles: "text_styles",
    tiktokAiLabel: "tiktok_ai_label",
    warmedAdLabel: "warmed_ad_label",
  };
  return Object.entries(mapping).flatMap(([key, value]) =>
    Object.hasOwn(body, key) ? [value] : [],
  );
}

function assertFields(body: Record<string, unknown>, allowed: string[]): void {
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  if (unknown)
    throw new PlanningError(
      "INVALID_INPUT",
      `Unknown field: ${unknown}.`,
      422,
      { [unknown]: ["This field is not accepted."] },
    );
}
function requireKey(value: string | null): string {
  return requireUuid(value, "Idempotency-Key");
}
function requiredText(value: unknown, max: number, field: string): string {
  const text = optionalText(value, max);
  if (!text)
    throw new PlanningError("INVALID_INPUT", `${field} is required.`, 422, {
      [field]: ["Enter a value."],
    });
  return text;
}
function optionalText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if ([...text].length > max)
    throw new PlanningError(
      "INVALID_INPUT",
      `Text exceeds ${max} characters.`,
      422,
    );
  return text || null;
}
function positiveInteger(
  value: unknown,
  field: string,
  allowZero = false,
): number {
  if (!Number.isInteger(value) || Number(value) < (allowZero ? 0 : 1))
    throw new PlanningError(
      "INVALID_INPUT",
      `${field} must be a whole number.`,
      422,
      { [field]: ["Enter a valid whole number."] },
    );
  return Number(value);
}
function parseOptionalPositiveInteger(
  value: string | null,
): number | undefined {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}
function parseUuidArray(value: unknown, field: string, max: number): string[] {
  if (!Array.isArray(value) || value.length > max)
    throw new PlanningError(
      "INVALID_INPUT",
      `${field} must be an array of at most ${max} UUIDs.`,
      422,
    );
  const result = value.map((item) => requireUuid(item, field));
  if (new Set(result).size !== result.length)
    throw new PlanningError(
      "INVALID_INPUT",
      `${field} must not contain duplicates.`,
      422,
    );
  return result;
}
function parseAccountRefs(
  value: unknown,
): Array<{ kind: "organic" | "paid"; id: string; sourceVersion: string }> {
  if (!Array.isArray(value) || value.length > 20)
    throw new PlanningError(
      "INVALID_INPUT",
      "accountRefs must contain at most 20 references.",
      422,
    );
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new PlanningError(
        "INVALID_INPUT",
        "Account reference is invalid.",
        422,
      );
    const item = entry as Record<string, unknown>;
    assertFields(item, ["kind", "id", "sourceVersion"]);
    if (item.kind !== "organic" && item.kind !== "paid")
      throw new PlanningError("INVALID_INPUT", "Account kind is invalid.", 422);
    return {
      kind: item.kind,
      id: requireUuid(item.id, "accountId"),
      sourceVersion: requiredText(item.sourceVersion, 120, "sourceVersion"),
    };
  });
}
function enumValue<const T extends readonly string[]>(
  value: unknown,
  options: T,
  field: string,
): T[number] {
  if (typeof value !== "string" || !options.includes(value))
    throw new PlanningError("INVALID_INPUT", `${field} is invalid.`, 422);
  return value;
}
function boundedPageSize(value: string | null): number {
  if (value === null) return 25;
  const size = Number(value);
  if (!Number.isInteger(size) || size < 1 || size > 100)
    throw new PlanningError(
      "INVALID_INPUT",
      "pageSize must be between 1 and 100.",
      422,
    );
  return size;
}
function decodeCursor(
  value: string | null,
  workspaceId: string,
  kind: "campaigns" | "threads",
): { createdAt: Date; id: string } | null {
  if (value === null) return null;
  if (value.length > 1024)
    throw new PlanningError("INVALID_INPUT", "Cursor is invalid.", 422);
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    if (
      Object.keys(parsed).sort().join(",") !==
        "createdAt,id,kind,workspaceId" ||
      parsed.workspaceId !== workspaceId ||
      parsed.kind !== kind ||
      typeof parsed.createdAt !== "string"
    )
      throw new Error("CURSOR");
    const id = requireUuid(parsed.id, "cursor");
    const createdAt = new Date(parsed.createdAt);
    if (
      !Number.isFinite(createdAt.getTime()) ||
      createdAt.toISOString() !== parsed.createdAt
    )
      throw new Error("CURSOR");
    return { createdAt, id };
  } catch {
    throw new PlanningError(
      "INVALID_INPUT",
      "Cursor is invalid for this workspace.",
      422,
    );
  }
}
function encodeCursor(
  workspaceId: string,
  createdAt: Date | string,
  id: string,
  kind: "campaigns" | "threads",
): string {
  return Buffer.from(
    JSON.stringify({
      workspaceId,
      kind,
      createdAt: new Date(createdAt).toISOString(),
      id,
    }),
    "utf8",
  ).toString("base64url");
}
function campaignDto(row: Record<string, unknown>) {
  return {
    id: row.id,
    version: row.version,
    state: row.state,
    audienceId: row.audience_id ?? null,
    objectiveText: row.objective_text ?? null,
    objectiveVersion: row.objective_version ?? null,
    audienceSnapshot: row.audience_snapshot ?? null,
    channel: row.channel ?? null,
    format: row.format ?? null,
    pace: row.pace ?? null,
    spokenCaptions: row.spoken_captions ?? null,
    currentStep: row.current_step,
    reviewBriefId: row.review_brief_id ?? null,
  };
}
