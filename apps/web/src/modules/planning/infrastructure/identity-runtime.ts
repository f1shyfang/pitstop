import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { guardMutation } from "@/lib/api/route";
import { appendAudit } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import {
  requireWorkspace,
  requireWorkspaceInTransaction,
  withWorkspaceMutation,
} from "@/lib/auth/workspace";
import { type AppTx, getDb } from "@/lib/db";
import { readActorTimeZonePreference } from "@/modules/identity/application/actor-timezone";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";
import { IntelligenceError } from "@/modules/intelligence/domain/errors";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "@/modules/intelligence/infrastructure/drizzle-repository";
import {
  normalizePublishingCalendarTimeZone,
  type PublishingCalendarQuery,
  parsePublishingCalendarCursor,
  parsePublishingCalendarQuery,
} from "@/modules/publishing/application/calendar";
import { calendarRange } from "@/modules/publishing/domain/time";
import { readPlanningCalendarProjection } from "@/modules/publishing/infrastructure/planning-calendar-projection";
import { parseCurrentBrandKitReference } from "../application/brand-snapshot";
import { createCampaignReviewService } from "../application/campaign-review";
import type { PlanningCapability } from "../domain/contracts";
import { policyCompatibilityRefusal } from "../domain/relay-policy";
import { angleSuggestions, parseSuggestionIndices } from "./angle-suggestions";
import {
  createPlanningCampaignAuditRecorder,
  ensurePlanningAuditActionsRegistered,
} from "./audit-actions";
import { capturePlanningCampaignBrandSnapshot } from "./brand-snapshot-runtime";
import {
  createCampaignResearchService,
  lockPlanningResearchPrefix,
  type PlanningResearchResolver,
} from "./campaign-research";
import { createPlanningReviewReferences } from "./campaign-review-references";
import {
  proposalSelection,
  readRelayProposal,
  resolveProposalDraft,
} from "./relay-proposals";

ensurePlanningAuditActionsRegistered();

import {
  canonicalJson,
  PlanningError,
  requireUuid,
  validateAngleDescription,
  validateAngleName,
  validateObjective,
} from "../domain/contracts";
import { parseMessageMedia } from "../domain/message-media";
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
import { attachMessagePreviews } from "./message-media";
import { preparePilotRelayAdmission } from "./pilot-relay-admission";
import { createPilotRelayBudget } from "./pilot-relay-budget";
import { pilotRelayAdmissionEnabled } from "./pilot-relay-configuration";
import {
  assertPilotRelayRequestVisibleInTransaction,
  filterPilotRelayMessagesForViewerInTransaction,
} from "./pilot-relay-lineage";
import { withPilotRelayTransaction } from "./pilot-relay-transaction";
import { createPlanningSqlConnection } from "./planning-sql-connection";
import {
  PlanningPostgresRepository,
  type PlanningSqlConnection,
  type ReviewQueueKey,
  type ReviewQueueView,
} from "./postgres-repository";
import {
  PlanningSettingsRepository,
  type RelayPolicyRow,
} from "./settings-repository";

export function toSqlConnection(tx: AppTx): PlanningSqlConnection {
  const connection = createPlanningSqlConnection((statement) =>
    tx.execute(statement),
  );
  connection.appTx = tx;
  return connection;
}

export function createPlanningIdentityPorts(
  researchResolver?: PlanningResearchResolver,
): PlanningHttpPorts {
  return {
    guardMutation,
    async resolveScope(request, capability: PlanningCapability) {
      const actor = await requireActor();
      const workspaceId = requireUuid(
        new URL(request.url).searchParams.get("workspaceId"),
        "workspaceId",
      ).toLowerCase();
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
      const campaignReviewService = createCampaignReviewService(
        createPlanningReviewReferences(actor, "review", researchResolver),
      );
      const path = command.segments.join("/");
      const body = command.body ?? {};
      const pilotSend =
        command.method === "POST" &&
        path.startsWith("threads/") &&
        path.endsWith("/messages") &&
        body.intent === "general" &&
        (body.datasetQuery !== undefined || pilotRelayAdmissionEnabled());
      const mutationRole =
        path.endsWith("/approve") ||
        (path.endsWith("/research") && command.method !== "GET") ||
        (path === "audiences" && command.method !== "GET") ||
        path === "relay-policy-accounts" ||
        path.startsWith("audiences/") ||
        (path.startsWith("relay-policies/") && command.method === "PATCH")
          ? "owner"
          : "member";
      const runMutation = async (
        tx: AppTx,
        context: Awaited<ReturnType<typeof requireWorkspaceInTransaction>>,
      ) => {
        if (
          (path.startsWith("proposals/") && path.endsWith("/accept")) ||
          path === "campaigns" ||
          path.startsWith("campaigns/") ||
          (command.method !== "GET" &&
            (path === "audiences" || path.startsWith("audiences/")))
        )
          await lockPlanningResearchPrefix(tx, workspaceId);
        const research = createCampaignResearchService(researchResolver);
        if (
          command.segments.length === 3 &&
          command.segments[0] === "campaigns" &&
          command.segments[2] === "research"
        ) {
          const campaignId = requireUuid(command.segments[1], "campaignId");
          if (command.method === "GET")
            return { data: await research.read(tx, context, campaignId) };
          if (command.method !== "POST")
            throw new PlanningError(
              "NOT_FOUND",
              "Planning route not found.",
              404,
            );
          const detach = body.action === "detach";
          if (!detach && body.action !== "link")
            throw new PlanningError(
              "INVALID_INPUT",
              "Research action must be link or detach.",
              422,
            );
          assertFields(
            body,
            detach
              ? ["action", "expectedCampaignVersion"]
              : [
                  "action",
                  "expectedCampaignVersion",
                  "opportunityId",
                  "expectedOpportunityVersion",
                ],
          );
          return {
            data: await research.change(tx, context, {
              campaignId,
              expectedCampaignVersion: positiveInteger(
                body.expectedCampaignVersion,
                "expectedCampaignVersion",
              ),
              idempotencyKey: requireKey(command.idempotencyKey),
              ...(!detach
                ? {
                    opportunityId: requireUuid(
                      body.opportunityId,
                      "opportunityId",
                    ),
                    expectedOpportunityVersion: positiveInteger(
                      body.expectedOpportunityVersion,
                      "expectedOpportunityVersion",
                    ),
                  }
                : {}),
            }),
          };
        }
        const connection = toSqlConnection(tx);
        const repo = new PlanningPostgresRepository(
          connection,
          createPlanningCampaignAuditRecorder(tx, context),
        );
        const settings = new PlanningSettingsRepository(connection);
        const intelligence = new IntelligenceRepository(async () => {
          throw new Error("The caller owns the shared transaction.");
        });
        const txExecutor = tx as unknown as AppTxExecutor;
        const resolveActiveAudience = async (audienceId: string) => {
          try {
            await intelligence.lockWorkspace(workspaceId, txExecutor);
            return (
              await intelligence.getAudience(
                txExecutor,
                workspaceId,
                audienceId,
              )
            ).item;
          } catch (error) {
            throw mapIntelligenceError(error);
          }
        };
        const suggestions = angleSuggestions(connection, {
          workspaceId,
          actorId: actor.userId,
          resolveAudience: resolveActiveAudience,
        });
        if (path === "angle-suggestions" && command.method === "GET") {
          if (command.query.getAll("audienceId").length !== 1)
            throw new PlanningError(
              "INVALID_INPUT",
              "Choose one audience.",
              422,
            );
          const audienceId = requireUuid(
            command.query.get("audienceId"),
            "audienceId",
          ).toLowerCase();
          return { data: await suggestions.history(audienceId) };
        }
        if (path === "angle-suggestions" && command.method === "POST") {
          assertFields(body, ["audienceId"]);
          const audienceId = requireUuid(
            body.audienceId,
            "audienceId",
          ).toLowerCase();
          const key = requireKey(command.idempotencyKey);
          const operation = "angle_suggestion.request";
          const inputHash = planningCanonicalInputHash({ audienceId });
          const claimed = await claimPlanningMutation(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
          );
          const audience = await resolveActiveAudience(audienceId);
          if (!claimed)
            return {
              status: 202,
              data: await replayPlanningMutation(
                connection,
                workspaceId,
                actor.userId,
                operation,
                key,
                inputHash,
              ),
            };
          const objective = await repo.getObjective(workspaceId);
          const data = await suggestions.request(
            audienceId,
            audience.version,
            objective?.version ?? null,
          );
          await recordAudit(
            tx,
            context.workspaceId,
            actor.userId,
            "angle_suggestion.requested",
            "request",
            data.id,
            {},
          );
          await storePlanningMutationResult(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
            data,
          );
          return { status: 202, data };
        }
        if (path.startsWith("suggestion-results/")) {
          const resultId = requireUuid(
            command.segments[1],
            "resultId",
          ).toLowerCase();
          if (command.method === "GET" && command.segments.length === 2)
            return { data: await suggestions.detail(resultId) };
          if (
            command.method !== "POST" ||
            command.segments.length !== 3 ||
            command.segments[2] !== "accept"
          )
            throw new PlanningError(
              "NOT_FOUND",
              "Planning route not found.",
              404,
            );
          assertFields(body, ["indices"]);
          const indices = parseSuggestionIndices(body.indices);
          const key = requireKey(command.idempotencyKey);
          const operation = "angle_suggestion.accept";
          const inputHash = planningCanonicalInputHash({ resultId, indices });
          if (
            !(await claimPlanningMutation(
              connection,
              workspaceId,
              actor.userId,
              operation,
              key,
              inputHash,
            ))
          ) {
            const receipt = await replayPlanningMutation(
              connection,
              workspaceId,
              actor.userId,
              operation,
              key,
              inputHash,
            );
            await suggestions.detail(resultId);
            return { data: receipt };
          }
          const { result, created, changed } = await suggestions.accept(
            resultId,
            indices,
          );
          for (const angleId of created)
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "angle.created",
              "angle",
              angleId,
              {},
            );
          if (changed)
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "angle_suggestion.accepted",
              "suggestion_result",
              resultId,
              {},
            );
          await storePlanningMutationResult(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
            result,
          );
          return { data: result };
        }
        if (path === "accounts" && command.method === "GET") {
          const kind = command.query.get("kind");
          if (kind !== "organic" && kind !== "paid")
            throw new PlanningError(
              "INVALID_INPUT",
              "kind must be organic or paid.",
              422,
              { kind: ["Choose organic or paid."] },
            );
          if (kind === "paid")
            throw new PlanningError(
              "DEPENDENCY_UNAVAILABLE",
              "Paid account bindings are not available through Planning.",
              503,
            );
          const { listPlanningOrganicAccountsInTransaction } = await import(
            "@/modules/publishing/composition"
          );
          return {
            data: await listPlanningOrganicAccountsInTransaction(
              tx,
              actor,
              workspaceId,
            ),
          };
        }
        if (path === "audiences" && command.method === "GET") {
          const page = await intelligence.listAudiences(
            tx as unknown as AppTxExecutor,
            workspaceId,
          );
          return {
            data: {
              setVersion: page.setVersion,
              items: page.items.map((item) => ({
                id: item.id,
                label: item.name,
                description: item.description,
                version: item.version,
                active: true,
              })),
            },
          };
        }
        if (path === "audiences" && command.method === "POST") {
          assertFields(body, ["label"]);
          const label = optionalText(body.label, 160);
          if (!label)
            throw new PlanningError(
              "INVALID_INPUT",
              "Audience label is required.",
              422,
            );
          const key = requireKey(command.idempotencyKey);
          const operation = "audience.create";
          const inputHash = planningInputHash({
            label: label.normalize("NFKC").trim(),
          });
          const claimed = await claimPlanningMutation(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
          );
          if (!claimed) {
            const replay = await replayPlanningMutation(
              connection,
              workspaceId,
              actor.userId,
              operation,
              key,
              inputHash,
            );
            return { data: replay };
          }
          const page = await intelligence.listAudiences(
            tx as unknown as AppTxExecutor,
            workspaceId,
          );
          try {
            const result = await intelligence.replaceAudiences(
              tx as unknown as AppTxExecutor,
              workspaceId,
              page.setVersion,
              [
                ...page.items.map((item) => ({
                  id: item.id,
                  name: item.name,
                  description: item.description,
                })),
                { name: label },
              ],
            );
            const savedRow = result.items.at(-1);
            if (!savedRow)
              throw new Error("INTELLIGENCE_AUDIENCE_CREATE_FAILED");
            const saved = {
              id: savedRow.id,
              label: savedRow.name,
              description: savedRow.description,
              version: savedRow.version,
              active: true,
            };
            await storePlanningMutationResult(
              connection,
              workspaceId,
              actor.userId,
              operation,
              key,
              inputHash,
              saved,
            );
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "audience.created",
              "audience",
              saved.id,
              {},
            );
            return { data: saved };
          } catch (error) {
            throw mapIntelligenceError(error);
          }
        }
        if (path.startsWith("audiences/") && command.method === "POST") {
          const audienceId = requireUuid(command.segments[1], "audienceId");
          if (command.segments[2] !== "archive")
            throw new PlanningError(
              "NOT_FOUND",
              "Audience route not found.",
              404,
            );
          assertFields(body, ["expectedVersion"]);
          const expectedVersion = positiveInteger(
            body.expectedVersion,
            "expectedVersion",
          );
          const key = requireKey(command.idempotencyKey);
          const operation = `audience.${audienceId}.archive`;
          const inputHash = planningInputHash({
            audienceId,
            expectedVersion,
          });
          const claimed = await claimPlanningMutation(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
          );
          if (!claimed) {
            const replay = await replayPlanningMutation(
              connection,
              workspaceId,
              actor.userId,
              operation,
              key,
              inputHash,
            );
            return { data: replay };
          }
          const page = await intelligence.listAudiences(
            tx as unknown as AppTxExecutor,
            workspaceId,
          );
          const selected = page.items.find((item) => item.id === audienceId);
          if (!selected || selected.version !== expectedVersion)
            throw new PlanningError(
              selected ? "VERSION_CONFLICT" : "NOT_FOUND",
              selected
                ? "Audience changed. Reload before continuing."
                : "Audience not found.",
              selected ? 409 : 404,
            );
          try {
            await intelligence.replaceAudiences(
              tx as unknown as AppTxExecutor,
              workspaceId,
              page.setVersion,
              page.items
                .filter((item) => item.id !== audienceId)
                .map((item) => ({
                  id: item.id,
                  name: item.name,
                  description: item.description,
                })),
            );
            const archived = { id: audienceId, archived: true };
            await storePlanningMutationResult(
              connection,
              workspaceId,
              actor.userId,
              operation,
              key,
              inputHash,
              archived,
            );
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "audience.archived",
              "audience",
              audienceId,
              {},
            );
            return { data: archived };
          } catch (error) {
            throw mapIntelligenceError(error);
          }
        }
        if (path === "objective" && command.method === "GET")
          return { data: await repo.getObjective(workspaceId) };
        if (path === "objective" && command.method === "PATCH") {
          assertFields(body, ["text", "expectedVersion"]);
          const expectedVersion = body.expectedVersion;
          if (
            expectedVersion !== null &&
            (!Number.isInteger(expectedVersion) || Number(expectedVersion) < 1)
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
        if (path === "angles" && command.method === "GET") {
          const audienceId = requireUuid(
            command.query.get("audienceId"),
            "audienceId",
          ).toLowerCase();
          const pageSize = boundedPageSize(command.query.get("pageSize"));
          const kind = `angles:${audienceId}` as const;
          const cursor = decodeCursor(
            command.query.get("cursor"),
            workspaceId,
            kind,
          );
          await resolveActiveAudience(audienceId);
          const rows = await repo.listAngles(
            workspaceId,
            audienceId,
            cursor
              ? { createdAt: String(cursor.createdAt), id: cursor.id }
              : null,
            pageSize,
          );
          const page = rows.slice(0, pageSize);
          const last = page.at(-1);
          const nextCursor =
            rows.length > pageSize && last
              ? encodeCursor(
                  workspaceId,
                  last.created_at,
                  last.id,
                  kind,
                  60 * 60 * 1000,
                )
              : null;
          return { data: { items: page.map(angleDto), nextCursor } };
        }
        if (path === "angles" && command.method === "POST") {
          assertFields(body, ["audienceId", "name", "description"]);
          const audienceId = requireUuid(
            body.audienceId,
            "audienceId",
          ).toLowerCase();
          const { name, normalizedName } = validateAngleName(body.name);
          const description = validateAngleDescription(body.description);
          const key = requireKey(command.idempotencyKey);
          const operation = "angle.create";
          const inputHash = planningCanonicalInputHash({
            audienceId,
            name,
            description,
          });
          const claimed = await claimPlanningMutation(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
          );
          if (!claimed) {
            const replay = await replayPlanningMutation(
              connection,
              workspaceId,
              actor.userId,
              operation,
              key,
              inputHash,
            );
            return { data: replay };
          }
          await resolveActiveAudience(audienceId);
          const inserted = await repo.insertManualAngle({
            workspaceId,
            actorId: actor.userId,
            audienceId,
            name,
            normalizedName,
            description,
          });
          if (!inserted.angle) {
            if (!inserted.existingAngleId)
              throw new Error("PLANNING_ANGLE_CONFLICT_LOOKUP_FAILED");
            throw new PlanningError(
              "VERSION_CONFLICT",
              "An angle with this name already exists for the audience.",
              409,
              {
                name: ["Choose a different angle name."],
                existingAngleId: [inserted.existingAngleId],
              },
            );
          }
          const result = angleDto(inserted.angle);
          await recordAudit(
            tx,
            context.workspaceId,
            actor.userId,
            "angle.created",
            "angle",
            inserted.angle.id,
            {},
          );
          await storePlanningMutationResult(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
            result,
          );
          return { data: result };
        }
        if (path === "campaigns" && command.method === "GET") {
          const pageSize = boundedPageSize(command.query.get("pageSize"));
          const cursor = decodeCursor(
            command.query.get("cursor"),
            workspaceId,
            "campaigns",
          );
          const rows = await repo.listCampaigns(workspaceId, cursor, pageSize);
          const page = rows.slice(0, pageSize);
          const last = page.at(-1);
          const nextCursor =
            rows.length > pageSize && last?.created_at
              ? encodeCursor(workspaceId, last.created_at, last.id, "campaigns")
              : null;
          return { data: { items: page.map(campaignDto), nextCursor } };
        }
        if (path === "calendar" && command.method === "GET") {
          const parameters = command.query;
          const allowed = new Set([
            "workspaceId",
            "month",
            "pageSize",
            "cursor",
          ]);
          const seen = new Set<string>();
          for (const [name] of parameters) {
            if (!allowed.has(name) || seen.has(name))
              throw new PlanningError(
                "INVALID_INPUT",
                "Calendar query is invalid.",
                422,
              );
            seen.add(name);
          }
          const month = parameters.get("month");
          if (!month || !/^(?:20[0-9]{2}|2100)-(?:0[1-9]|1[0-2])$/u.test(month))
            throw new PlanningError(
              "INVALID_INPUT",
              "Calendar month must be between 2000-01 and 2100-12.",
              422,
            );
          const limit = boundedPageSize(parameters.get("pageSize"));
          const preference = await readActorTimeZonePreference(
            tx,
            actor.userId,
          );
          let timeZone: string;
          try {
            timeZone = normalizePublishingCalendarTimeZone(preference.timezone);
            if (
              !Number.isSafeInteger(preference.preferenceVersion) ||
              preference.preferenceVersion < 1
            )
              throw new Error("PREFERENCE");
          } catch {
            throw new PlanningError(
              "DEPENDENCY_UNAVAILABLE",
              "Calendar timezone is unavailable.",
              503,
            );
          }
          const [year, monthNumber] = month.split("-").map(Number);
          const bounds = calendarRange(year, monthNumber, timeZone);
          const owner = parsePublishingCalendarQuery(
            new URLSearchParams({
              from: bounds.start,
              to: bounds.end,
              timezone: timeZone,
              preferenceVersion: String(preference.preferenceVersion),
              limit: String(limit),
            }),
            workspaceId,
          );
          const scope: PlanningCalendarCursorScope = {
            actorId: actor.userId,
            workspaceId,
            month,
            timeZone,
            preferenceVersion: preference.preferenceVersion,
            from: owner.from,
            to: owner.to,
          };
          const innerCursor = decodePlanningCalendarCursor(
            parameters.get("cursor"),
            scope,
          );
          const page = await readPlanningCalendarProjection(tx, {
            ...owner,
            month,
            cursor:
              innerCursor === null
                ? null
                : parsePlanningOwnerCursor(innerCursor, owner),
          });
          return {
            data: {
              items: page.items,
              nextCursor:
                page.nextCursor === null
                  ? null
                  : encodePlanningCalendarCursor(scope, page.nextCursor),
              timezone: timeZone,
              preferenceVersion: preference.preferenceVersion,
              month,
              coverage: { publishing: "available" },
            },
          };
        }
        if (path === "review-queue" && command.method === "GET") {
          const requestedView = command.query.get("view");
          if (requestedView !== null && requestedView !== "calendar")
            throw new PlanningError(
              "INVALID_INPUT",
              "Review queue view is invalid.",
              422,
            );
          const view: ReviewQueueView = requestedView ?? "default";
          const pageSize = boundedPageSize(command.query.get("pageSize"));
          const cursor = decodeReviewQueueCursor(
            command.query.get("cursor"),
            workspaceId,
            actor.userId,
            view,
          );
          const page = await repo.listReviewQueuePage(
            workspaceId,
            view,
            pageSize,
            cursor,
          );
          return {
            data: {
              items: page.items,
              nextCursor: page.nextKey
                ? encodeReviewQueueCursor(
                    workspaceId,
                    actor.userId,
                    view,
                    page.nextKey,
                  )
                : null,
            },
          };
        }
        if (path.startsWith("briefs/") && command.method === "GET") {
          const briefId = requireUuid(command.segments[1], "briefId");
          const brief = await repo.getBrief(workspaceId, briefId);
          if (!brief)
            throw new PlanningError("NOT_FOUND", "Brief not found.", 404);
          return { data: brief };
        }
        if (path.startsWith("angles/") && command.method === "PATCH") {
          assertFields(body, ["expectedVersion", "name", "description"]);
          const angleId = requireUuid(
            command.segments[1],
            "angleId",
          ).toLowerCase();
          const expectedVersion = positiveInteger(
            body.expectedVersion,
            "expectedVersion",
          );
          const hasName = Object.hasOwn(body, "name");
          const hasDescription = Object.hasOwn(body, "description");
          if (!hasName && !hasDescription)
            throw new PlanningError(
              "INVALID_INPUT",
              "At least one angle field must be supplied.",
              422,
              { name: ["Supply a name or description."] },
            );
          const validatedName = hasName
            ? validateAngleName(body.name)
            : undefined;
          const description = hasDescription
            ? validateAngleDescription(body.description)
            : undefined;
          const key = requireKey(command.idempotencyKey);
          const operation = `angle.${angleId}.update`;
          const inputHash = planningCanonicalInputHash({
            workspaceId,
            angleId,
            expectedVersion,
            ...(validatedName ? { name: validatedName.name } : {}),
            ...(hasDescription ? { description } : {}),
          });
          const claimed = await claimPlanningMutation(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
          );
          if (!claimed)
            return {
              data: await replayPlanningMutation(
                connection,
                workspaceId,
                actor.userId,
                operation,
                key,
                inputHash,
              ),
            };

          const target = await repo.getAngleLifecycleTarget(
            workspaceId,
            angleId,
          );
          if (!target)
            throw new PlanningError("NOT_FOUND", "Angle not found.", 404);
          await resolveActiveAudience(target.audience_id);
          const changed = await repo.updateAngleLifecycle({
            workspaceId,
            angleId,
            audienceId: target.audience_id,
            expectedVersion,
            ...(validatedName ? { name: validatedName.name } : {}),
            ...(hasDescription ? { description } : {}),
          });
          if (changed.kind === "missing" || changed.kind === "audience_changed")
            throw new PlanningError("NOT_FOUND", "Angle not found.", 404);
          if (changed.kind === "version_conflict")
            throw new PlanningError(
              "VERSION_CONFLICT",
              "The angle changed. Reload and try again.",
              409,
            );
          if (changed.kind === "archived")
            throw new PlanningError(
              "INVALID_TRANSITION",
              "Archived angles cannot be edited.",
              409,
            );
          if (changed.kind === "duplicate_name")
            throw new PlanningError(
              "VERSION_CONFLICT",
              "An angle with this name already exists for the audience.",
              409,
              {
                name: ["Choose a different angle name."],
                ...(changed.existingAngleId
                  ? { existingAngleId: [changed.existingAngleId] }
                  : {}),
              },
            );
          if (changed.kind !== "updated")
            throw new PlanningError(
              "VERSION_CONFLICT",
              "The angle changed. Reload and try again.",
              409,
            );
          const result = angleDto(changed.angle);
          await recordAudit(
            tx,
            context.workspaceId,
            actor.userId,
            "angle.updated",
            "angle",
            changed.angle.id,
            {
              fields: [
                ...(hasName ? ["name"] : []),
                ...(hasDescription ? ["description"] : []),
              ],
            },
          );
          await storePlanningMutationResult(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
            result,
          );
          return { data: result };
        }
        if (
          path.startsWith("angles/") &&
          path.endsWith("/archive") &&
          command.method === "POST"
        ) {
          assertFields(body, ["expectedVersion"]);
          const angleId = requireUuid(
            command.segments[1],
            "angleId",
          ).toLowerCase();
          const expectedVersion = positiveInteger(
            body.expectedVersion,
            "expectedVersion",
          );
          const key = requireKey(command.idempotencyKey);
          const operation = `angle.${angleId}.archive`;
          const inputHash = planningCanonicalInputHash({
            workspaceId,
            angleId,
            expectedVersion,
          });
          const claimed = await claimPlanningMutation(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
          );
          if (!claimed)
            return {
              data: await replayPlanningMutation(
                connection,
                workspaceId,
                actor.userId,
                operation,
                key,
                inputHash,
              ),
            };

          const target = await repo.getAngleLifecycleTarget(
            workspaceId,
            angleId,
          );
          if (!target)
            throw new PlanningError("NOT_FOUND", "Angle not found.", 404);
          await resolveActiveAudience(target.audience_id);
          const archived = await repo.archiveAngleLifecycle({
            workspaceId,
            angleId,
            audienceId: target.audience_id,
            expectedVersion,
          });
          if (
            archived.kind === "missing" ||
            archived.kind === "audience_changed"
          )
            throw new PlanningError("NOT_FOUND", "Angle not found.", 404);
          if (archived.kind === "version_conflict")
            throw new PlanningError(
              "VERSION_CONFLICT",
              "The angle changed. Reload and try again.",
              409,
            );
          if (archived.kind === "already_archived")
            throw new PlanningError(
              "INVALID_TRANSITION",
              "This angle is already archived.",
              409,
            );
          if (archived.kind !== "archived")
            throw new PlanningError(
              "VERSION_CONFLICT",
              "The angle changed. Reload and try again.",
              409,
            );
          const result = angleDto(archived.angle);
          await recordAudit(
            tx,
            context.workspaceId,
            actor.userId,
            "angle.archived",
            "angle",
            archived.angle.id,
            {},
          );
          await storePlanningMutationResult(
            connection,
            workspaceId,
            actor.userId,
            operation,
            key,
            inputHash,
            result,
          );
          return { data: result };
        }
        if (path === "campaigns" && command.method === "POST") {
          assertFields(body, ["audienceId"]);
          if (body.audienceId !== undefined && body.audienceId !== null) {
            const audienceId = requireUuid(
              body.audienceId,
              "audienceId",
            ).toLowerCase();
            const key = requireKey(command.idempotencyKey);
            const operation = "campaign.create";
            const inputHash = planningInputHash({ audienceId });
            const claimed = await claimPlanningMutation(
              connection,
              workspaceId,
              actor.userId,
              operation,
              key,
              inputHash,
            );
            if (!claimed) {
              const replay = await replayPlanningMutation(
                connection,
                workspaceId,
                actor.userId,
                operation,
                key,
                inputHash,
              );
              return { data: replay };
            }

            const txExecutor = tx as unknown as AppTxExecutor;
            let selectedAudience: Awaited<
              ReturnType<typeof intelligence.getAudience>
            >["item"];
            try {
              await intelligence.lockWorkspace(workspaceId, txExecutor);
              selectedAudience = (
                await intelligence.getAudience(
                  txExecutor,
                  workspaceId,
                  audienceId,
                )
              ).item;
            } catch (error) {
              if (
                error instanceof IntelligenceError &&
                error.code === "not_found"
              )
                throw mapIntelligenceError(error);
              throw error;
            }

            const started = await repo.createRecommendationDraft({
              workspaceId,
              actorId: actor.userId,
              objectiveText: null,
              objectiveVersion: null,
              audienceId: selectedAudience.id,
              audienceSnapshot: {
                label: selectedAudience.name,
                version: selectedAudience.version,
              },
              angleIds: [],
              capacityCommand: { source: "http", key, digest: inputHash },
            });
            const result = await repo.getCampaign(workspaceId, started.id);
            if (!result)
              throw new Error("RECOMMENDATION_CAMPAIGN_READBACK_FAILED");
            const dto = campaignDto(result);
            await storePlanningMutationResult(
              connection,
              workspaceId,
              actor.userId,
              operation,
              key,
              inputHash,
              dto,
            );
            return { data: dto };
          }
          const result = await repo.createCampaign({
            workspaceId,
            actorId: actor.userId,
            idempotencyKey: requireKey(command.idempotencyKey),
          });
          return { data: campaignDto(result) };
        }
        if (
          path.startsWith("campaigns/") &&
          path.endsWith("/briefs") &&
          command.method === "GET"
        ) {
          const campaignId = requireUuid(command.segments[1], "campaignId");
          const brief = await repo.getCampaignBrief(workspaceId, campaignId);
          if (!brief)
            throw new PlanningError(
              "NOT_FOUND",
              "Campaign brief not found.",
              404,
            );
          return { data: brief };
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
          if (accountRefs?.some((reference) => reference.kind === "paid"))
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
          const legacyAudiencePatch =
            audienceId === undefined || audienceId === null;
          const requestPatch = Object.fromEntries(
            Object.entries({
              audienceId:
                audienceId === undefined
                  ? undefined
                  : audienceId?.toLowerCase(),
              objectiveText,
              angleIds: angleIds?.map((id) => id.toLowerCase()),
              accountRefs,
              channel,
              format,
              pace,
              spokenCaptions: body.spokenCaptions as boolean | null | undefined,
              currentStep,
            }).filter(([, value]) => value !== undefined),
          );
          const organicAccountsChanged = Boolean(
            accountRefs?.some((reference) => reference.kind === "organic"),
          );
          const objective =
            objectiveText === undefined ||
            !legacyAudiencePatch ||
            organicAccountsChanged
              ? null
              : await repo.getObjective(workspaceId);
          const result = await repo.patchCampaign({
            workspaceId,
            campaignId,
            actorId: actor.userId,
            idempotencyKey: requireKey(command.idempotencyKey),
            expectedVersion,
            requestDigest:
              legacyAudiencePatch && !organicAccountsChanged
                ? undefined
                : { expectedVersion, patch: requestPatch },
            resolveOrganicAccounts: async (references) => {
              const { listPlanningOrganicAccountsInTransaction } = await import(
                "@/modules/publishing/composition"
              );
              const ownerState = await listPlanningOrganicAccountsInTransaction(
                tx,
                actor,
                workspaceId,
              );
              const options = new Map(
                ownerState.items.map((item) => [item.id.toLowerCase(), item]),
              );
              for (const reference of references) {
                const current = options.get(reference.id);
                if (!current)
                  throw new PlanningError(
                    "INVALID_INPUT",
                    "An account is no longer available in this workspace.",
                    422,
                    {
                      accountRefs: ["Choose an available connected account."],
                    },
                  );
                if (current.version !== reference.sourceVersion)
                  throw new PlanningError(
                    "VERSION_CONFLICT",
                    "An account changed. Refresh account choices and try again.",
                    409,
                  );
                if (!current.connected || !current.usable)
                  throw new PlanningError(
                    "INVALID_INPUT",
                    "An account is not ready for campaign planning.",
                    422,
                    {
                      accountRefs: [
                        "Choose a connected account that is ready.",
                      ],
                    },
                  );
              }
            },
            resolveAudience: async (id) => {
              const item = await resolveActiveAudience(id);
              return {
                id: item.id.toLowerCase(),
                name: item.name,
                version: item.version,
              };
            },
            resolveObjectiveVersion:
              legacyAudiencePatch && !organicAccountsChanged
                ? undefined
                : organicAccountsChanged && objectiveText === null
                  ? undefined
                  : async () =>
                      (await repo.getObjective(workspaceId))?.version ?? null,
            onApplied: async (applied) => {
              await recordAudit(
                tx,
                context.workspaceId,
                actor.userId,
                "campaign.updated",
                "campaign",
                applied.id,
                { fields: campaignAuditFields(body) },
              );
            },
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
              spokenCaptions: body.spokenCaptions as boolean | null | undefined,
              currentStep,
            },
          });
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
              : action === "review"
                ? ["expectedVersion", "brandRef"]
                : ["expectedVersion"],
          );
          const expectedVersion = positiveInteger(
            body.expectedVersion,
            "expectedVersion",
          );
          if (action === "review") {
            const result = await campaignReviewService.submitReview({
              tx,
              repository: repo,
              scope: { workspaceId, actorId: actor.userId },
              campaignId,
              expectedVersion,
              idempotencyKey: requireKey(command.idempotencyKey),
              brandRef: parseCurrentBrandKitReference(body.brandRef),
              authorizedWorkspace: context,
            });
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "campaign.review_submitted",
              "campaign",
              campaignId,
              {},
            );
            return {
              data: {
                campaign: campaignDto(result.campaign),
                briefId: result.briefId,
              },
            };
          }
          if (action === "approve") {
            const briefId = requireUuid(body.briefId, "briefId");
            const result = await campaignReviewService.approve({
              tx,
              repository: repo,
              scope: { workspaceId, actorId: actor.userId },
              campaignId,
              expectedVersion,
              briefId,
              idempotencyKey: requireKey(command.idempotencyKey),
            });
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "campaign.approved",
              "campaign",
              campaignId,
              {},
            );
            return { data: { campaign: campaignDto(result) } };
          }
          const result = await repo.transitionCampaign({
            workspaceId,
            campaignId,
            actorId: actor.userId,
            expectedVersion,
            idempotencyKey: requireKey(command.idempotencyKey),
            action,
          });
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
            cursor ? { createdAt: cursor.createdAt, id: cursor.id } : null,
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
                      last.createdAt,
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
            campaignId:
              body.campaignId === undefined || body.campaignId === null
                ? null
                : requireUuid(body.campaignId, "campaignId"),
            idempotencyKey: requireKey(command.idempotencyKey),
          });
          if (result.changed)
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
          const before = optionalSequence(command.query, "beforeSequence");
          const after = optionalSequence(command.query, "afterSequence");
          if (
            (before !== undefined && after !== undefined) ||
            command.query.getAll("pageSize").length > 1
          )
            throw new PlanningError(
              "INVALID_INPUT",
              "Use one direction and one page size for chat history.",
              422,
            );
          const page = await repo.listMessages({
            workspaceId,
            threadId,
            beforeSequence: before,
            afterSequence: after,
            limit: command.query.has("pageSize")
              ? boundedPageSize(command.query.get("pageSize"))
              : 50,
          });
          const items = await filterPilotRelayMessagesForViewerInTransaction(
            tx,
            actor,
            workspaceId,
            page.items,
          );
          return {
            data: {
              ...page,
              items: await attachMessagePreviews(
                toSqlConnection(tx),
                workspaceId,
                items,
              ),
            },
          };
        }
        if (
          path.startsWith("threads/") &&
          path.endsWith("/messages") &&
          command.method === "POST"
        ) {
          assertFields(body, [
            "text",
            "intent",
            "mediaIds",
            "brandRef",
            "datasetQuery",
          ]);
          const rawThreadId = requireUuid(command.segments[1], "threadId");
          const text = optionalText(body.text, 16000);
          if (!text)
            throw new PlanningError(
              "INVALID_INPUT",
              "Message must contain text.",
              422,
            );
          const media = parseMessageMedia(body.mediaIds);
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
          let datasetQuery: string | null = null;
          if (body.datasetQuery !== undefined) {
            if (!pilotSend)
              throw new PlanningError(
                "INVALID_INPUT",
                "Dataset selection requires Guido Pilot general chat.",
                422,
              );
            datasetQuery = requiredText(
              body.datasetQuery,
              2000,
              "datasetQuery",
            );
            if (
              datasetQuery.length > 2000 ||
              datasetQuery.includes("\0") ||
              !datasetQuery.isWellFormed()
            )
              throw new PlanningError(
                "INVALID_INPUT",
                "Dataset query is invalid.",
                422,
              );
          }
          const brandReference =
            body.brandRef === undefined
              ? undefined
              : parseCurrentBrandKitReference(body.brandRef);
          const threadId = pilotSend ? rawThreadId.toLowerCase() : rawThreadId;
          const key = requireKey(command.idempotencyKey);
          const result = await repo.appendMessage({
            media,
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
            idempotencyKey: key,
            executionAvailable: false,
            pilot: pilotSend
              ? {
                  datasetQuery,
                  prepare: (source) =>
                    preparePilotRelayAdmission(tx, context, {
                      kind: "send",
                      key,
                      threadId,
                      text,
                      ...source,
                    }),
                }
              : undefined,
            brandReference,
            captureBrandSnapshot:
              !pilotSend && brandReference
                ? () =>
                    capturePlanningCampaignBrandSnapshot(
                      tx,
                      { workspaceId, actorId: actor.userId },
                      brandReference,
                      context,
                    )
                : undefined,
          });
          const messageId = String(result.message.id);
          if (result.changed)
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
          if (!(await repo.getThread(workspaceId, threadId)))
            throw new PlanningError("NOT_FOUND", "Chat not found.", 404);
          const updated = await repo.renameThread({
            workspaceId,
            actorId: actor.userId,
            threadId,
            expectedVersion,
            title: requiredText(body.title, 120, "title"),
            idempotencyKey: requireKey(command.idempotencyKey),
          });
          if (updated.changed)
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "thread.renamed",
              "thread",
              updated.thread.id,
              { fields: ["title"] },
            );
          return { data: updated.thread };
        }
        if (path.startsWith("requests/") && command.method === "GET") {
          const requestId = requireUuid(command.segments[1], "requestId");
          const request = await repo.getRequestStatus(workspaceId, requestId);
          if (!request)
            throw new PlanningError("NOT_FOUND", "Request not found.", 404);
          if (request.kind === "angle_suggestion") {
            const data = await suggestions.requestStatus(requestId);
            if (!data)
              throw new PlanningError("NOT_FOUND", "Request not found.", 404);
            return { data };
          }
          await assertPilotRelayRequestVisibleInTransaction(
            tx,
            actor,
            workspaceId,
            requestId,
          );
          const source =
            request.kind === "chat" && request.state === "succeeded"
              ? await readRelayProposal(connection, workspaceId, actor.userId, {
                  requestId,
                })
              : null;
          return {
            data: source
              ? {
                  ...request,
                  version: source.requestVersion,
                  proposal: source.proposal,
                  ...(source.proposal.state === "proposed" &&
                  source.proposal.draft.audienceId
                    ? {
                        proposalSelection: await proposalSelection(
                          connection,
                          workspaceId,
                          source.proposal.draft,
                          resolveActiveAudience,
                        ),
                      }
                    : {}),
                }
              : request,
          };
        }
        if (path.startsWith("proposals/") && command.method === "POST") {
          assertFields(body, ["expectedVersion"]);
          const decisionId = requireUuid(
            command.segments[1],
            "proposalId",
          ).toLowerCase();
          const key = requireKey(command.idempotencyKey);
          const expectedVersion = positiveInteger(
            body.expectedVersion,
            "expectedVersion",
          );
          const state =
            command.segments[2] === "accept" ? "accepted" : "rejected";
          const source = await readRelayProposal(
            connection,
            workspaceId,
            actor.userId,
            { decisionId },
          );
          if (!source)
            throw new PlanningError(
              "NOT_FOUND",
              "Campaign proposal not found.",
              404,
            );
          const { requestId, proposal } = source;
          await assertPilotRelayRequestVisibleInTransaction(
            tx,
            actor,
            workspaceId,
            requestId,
          );
          const digest = planningCanonicalInputHash({
            decisionId,
            state,
            expectedVersion,
          });
          const commandArgs = [
            connection,
            workspaceId,
            actor.userId,
            "proposal.decide",
            key,
            digest,
          ] as const;
          if (!(await claimPlanningMutation(...commandArgs))) {
            return { data: await replayPlanningMutation(...commandArgs) };
          }
          if (proposal.state === state) {
            await storePlanningMutationResult(...commandArgs, proposal);
            return { data: proposal };
          }
          if (
            proposal.state !== "proposed" ||
            proposal.version !== expectedVersion
          )
            throw new PlanningError(
              "VERSION_CONFLICT",
              "This proposal changed. Refresh its current status.",
              409,
            );
          let acceptedCampaignId: string | null = null;
          if (state === "accepted") {
            const fields = await resolveProposalDraft(
              connection,
              workspaceId,
              proposal.draft,
              resolveActiveAudience,
            );
            // Campaign capacity settlement verifies its own permanent creation
            // receipt. A decision receipt alone cannot authorize a new draft.
            const creationArgs = [
              connection,
              workspaceId,
              actor.userId,
              "campaign.create",
              key,
              digest,
            ] as const;
            if (!(await claimPlanningMutation(...creationArgs)))
              throw new PlanningError(
                "IDEMPOTENCY_CONFLICT",
                "This campaign key was already used.",
                409,
              );
            const campaign = await repo.createRecommendationDraft({
              workspaceId,
              actorId: actor.userId,
              ...fields,
              capacityCommand: { source: "http", key, digest },
            });
            acceptedCampaignId = campaign.id;
            await storePlanningMutationResult(...creationArgs, {
              id: campaign.id,
              version: 1,
            });
          }
          const updated = await connection.query<{ version: number }>(
            `UPDATE planning_proposals SET state=$3,accepted_campaign_id=$4,version=version+1,updated_at=now()
              WHERE workspace_id=$1 AND id=$2 AND state='proposed' AND version=$5 RETURNING version`,
            [
              workspaceId,
              decisionId,
              state,
              acceptedCampaignId,
              expectedVersion,
            ],
          );
          if (!updated.rows[0])
            throw new PlanningError(
              "VERSION_CONFLICT",
              "This proposal changed. Refresh its current status.",
              409,
            );
          // The request status includes the proposal, so advance its revision too.
          await connection.query(
            "UPDATE planning_requests SET version=version+1,updated_at=now() WHERE workspace_id=$1 AND id=$2",
            [workspaceId, requestId],
          );
          const result = {
            ...proposal,
            state,
            version: updated.rows[0].version,
            acceptedCampaignId,
          };
          await recordAudit(
            tx,
            context.workspaceId,
            actor.userId,
            `proposal.${state}`,
            "proposal",
            decisionId,
            {},
          );
          await storePlanningMutationResult(...commandArgs, result);
          return { data: result };
        }
        if (path.startsWith("requests/") && command.method === "POST") {
          const requestId = requireUuid(command.segments[1], "requestId");
          const action = command.segments[2];
          assertFields(body, []);
          const angleRequest = await suggestions.requestStatus(requestId);
          if (angleRequest) {
            if (action === "retry")
              throw new PlanningError(
                "DEPENDENCY_UNAVAILABLE",
                "Angle suggestions cannot be retried until generation is available.",
                503,
              );
            if (action !== "cancel")
              throw new PlanningError(
                "NOT_FOUND",
                "Planning route not found.",
                404,
              );
            const id = angleRequest.id;
            const key = requireKey(command.idempotencyKey);
            const operation = `angle_suggestion.${id}.cancel`;
            const digest = planningCanonicalInputHash({ requestId: id });
            if (
              !(await claimPlanningMutation(
                connection,
                workspaceId,
                actor.userId,
                operation,
                key,
                digest,
              ))
            ) {
              return {
                data: await replayPlanningMutation(
                  connection,
                  workspaceId,
                  actor.userId,
                  operation,
                  key,
                  digest,
                ),
              };
            }
            const data = await suggestions.cancelPending(id);
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "request.cancelled",
              "request",
              id,
              { state: "cancelled" },
            );
            await storePlanningMutationResult(
              connection,
              workspaceId,
              actor.userId,
              operation,
              key,
              digest,
              data,
            );
            return { data };
          }
          if (action === "cancel") {
            const result = await repo.cancelRequest({
              workspaceId,
              requestId,
              actorId: actor.userId,
              idempotencyKey: requireKey(command.idempotencyKey),
              recordPilotCancellation: (operationId) =>
                recordAudit(
                  tx,
                  context.workspaceId,
                  actor.userId,
                  "request.cancellation_requested",
                  "request",
                  requestId,
                  { operation_id: operationId },
                ),
            });
            if (result.changed && result.request.state === "cancelled")
              await recordAudit(
                tx,
                context.workspaceId,
                actor.userId,
                "request.cancelled",
                "request",
                requestId,
                { state: "cancelled" },
              );
            return {
              data: result.request,
              status: result.request.cancellationPending === true ? 202 : 200,
            };
          }
          if (action === "retry") {
            const key = requireKey(command.idempotencyKey);
            const result = await repo.retryRequest({
              workspaceId,
              requestId: requestId.toLowerCase(),
              actorId: actor.userId,
              idempotencyKey: key,
              preparePilotExecution: (original) =>
                preparePilotRelayAdmission(tx, context, {
                  ...original,
                  kind: "retry",
                  key,
                }),
              authorization: "unavailable",
              executionAvailable: false,
            });
            if (result.changed)
              await recordAudit(
                tx,
                context.workspaceId,
                actor.userId,
                "request.retry_queued",
                "request",
                requestId,
                { state: "pending" },
              );
            return { data: result.request, status: 202 };
          }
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
              Object.entries(body).filter(([key]) => key !== "expectedVersion"),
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
        if (path === "relay-policy-accounts" && command.method === "GET") {
          const { listPlanningRelayAccountsInTransaction } = await import(
            "@/modules/publishing/composition"
          );
          return {
            data: await listPlanningRelayAccountsInTransaction(
              tx,
              actor,
              workspaceId,
            ),
          };
        }
        if (path === "relay-policies" && command.method === "GET") {
          const saved = await settings.listRelayPolicies(workspaceId);
          const items = preferenceChoices.places.map((place) =>
            policyDto(
              saved.find((row) => row.place === place) ?? {
                workspace_id: workspaceId,
                place,
                enabled: false,
                daily_limit: 1,
                version: 0,
                updated_at: null,
              },
            ),
          );
          return { data: { items } };
        }
        if (path.startsWith("relay-policies/") && command.method === "PATCH") {
          const place = command.segments[1];
          if (
            !(preferenceChoices.places as readonly string[]).includes(
              place ?? "",
            )
          )
            throw new PlanningError(
              "INVALID_INPUT",
              "Guido policy place is invalid.",
              422,
            );
          assertFields(body, [
            "expectedVersion",
            "enabled",
            "dailyLimit",
            "account",
          ]);
          const expectedVersion = positiveInteger(
            body.expectedVersion,
            "expectedVersion",
            true,
          );
          const { account: selection, ...values } = body;
          const policy = validateRelayPolicy(values);
          const account = parsePolicyAccount(selection, policy.enabled);
          const updated = await settings.patchRelayPolicy({
            workspaceId,
            actorId: actor.userId,
            place: place as (typeof preferenceChoices.places)[number],
            expectedVersion,
            idempotencyKey: requireKey(command.idempotencyKey),
            ...policy,
            account: account
              ? {
                  ...account,
                  verify: async () => {
                    const { listPlanningRelayAccountsInTransaction } =
                      await import("@/modules/publishing/composition");
                    const choices =
                      await listPlanningRelayAccountsInTransaction(
                        tx,
                        actor,
                        workspaceId,
                        account.id,
                      );
                    if (choices.unavailablePlaces.includes(place))
                      throw new PlanningError(
                        "DEPENDENCY_UNAVAILABLE",
                        policyCompatibilityRefusal,
                        503,
                      );
                    const current = choices.items.find(
                      (choice) =>
                        choice.id === account.id && choice.place === place,
                    );
                    if (!current)
                      throw new PlanningError(
                        "INVALID_INPUT",
                        "Choose a compatible connected account for this place.",
                        422,
                      );
                    if (current.version !== account.version)
                      throw new PlanningError(
                        "VERSION_CONFLICT",
                        "This account changed. Refresh the choices and review it again.",
                        409,
                      );
                  },
                }
              : undefined,
          });
          if (!updated.replayed)
            await recordAudit(
              tx,
              context.workspaceId,
              actor.userId,
              "relay_policy.updated",
              "relay_policy",
              `${workspaceId}:${place}`,
              { fields: ["enabled", "daily_limit"] },
            );
          return { data: policyDto(updated.policy) };
        }
        if (
          ["angles", "calendar", "requests"].some(
            (part) => path === part || path.startsWith(`${part}/`),
          )
        ) {
          throw new PlanningError(
            "DEPENDENCY_UNAVAILABLE",
            "The required domain service is not bound. Existing Planning data is unchanged.",
            503,
          );
        }
        throw new PlanningError("NOT_FOUND", "Planning route not found.", 404);
      };
      if (
        !pilotSend &&
        command.method === "POST" &&
        ((path.startsWith("threads/") && path.endsWith("/messages")) ||
          (path.startsWith("campaigns/") && path.endsWith("/review"))) &&
        body.brandRef !== undefined
      ) {
        return getDb().transaction(async (tx) => {
          await tx.execute(
            sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`,
          );
          const context = await requireWorkspaceInTransaction(
            tx,
            actor,
            workspaceId,
            mutationRole,
          );
          return runMutation(tx, context);
        });
      }
      const pilotCommand =
        pilotSend ||
        (command.method === "POST" &&
          path.startsWith("requests/") &&
          path.endsWith("/retry"));
      if (pilotCommand) {
        const budget = createPilotRelayBudget(Date.now() + 10_000);
        try {
          return await withPilotRelayTransaction(getDb(), budget, async (tx) =>
            runMutation(
              tx,
              await requireWorkspaceInTransaction(
                tx,
                actor,
                workspaceId,
                mutationRole,
              ),
            ),
          );
        } finally {
          budget.dispose();
        }
      }
      return withWorkspaceMutation(
        actor,
        workspaceId,
        mutationRole,
        runMutation,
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

function planningInputHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function planningCanonicalInputHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

async function claimPlanningMutation(
  connection: PlanningSqlConnection,
  workspaceId: string,
  actorId: string,
  operation: string,
  key: string,
  inputHash: string,
): Promise<boolean> {
  const result = await connection.query<{ id: string }>(
    `INSERT INTO planning_idempotency(workspace_id,actor_id,operation,key,input_hash,expires_at)
     VALUES($1,$2,$3,$4,$5,now()+interval '24 hours')
     ON CONFLICT(workspace_id,actor_id,operation,key) DO UPDATE
     SET input_hash=EXCLUDED.input_hash,result=NULL,created_at=now(),expires_at=EXCLUDED.expires_at
     WHERE planning_idempotency.expires_at<=now() RETURNING id`,
    [workspaceId, actorId, operation, key, inputHash],
  );
  return Boolean(result.rows[0]);
}

async function replayPlanningMutation(
  connection: PlanningSqlConnection,
  workspaceId: string,
  actorId: string,
  operation: string,
  key: string,
  inputHash: string,
): Promise<unknown> {
  const result = await connection.query<{
    input_hash: string;
    result: unknown;
  }>(
    `SELECT input_hash,result FROM planning_idempotency
      WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4 AND expires_at>now()`,
    [workspaceId, actorId, operation, key],
  );
  const prior = result.rows[0];
  if (prior?.input_hash !== inputHash)
    throw new PlanningError(
      "IDEMPOTENCY_CONFLICT",
      "This key was already used for a different Planning change.",
      409,
    );
  if (prior.result !== null) return prior.result;
  throw new PlanningError(
    "VERSION_CONFLICT",
    "The earlier Planning change is still being reconciled.",
    409,
  );
}

async function storePlanningMutationResult(
  connection: PlanningSqlConnection,
  workspaceId: string,
  actorId: string,
  operation: string,
  key: string,
  inputHash: string,
  result: unknown,
): Promise<void> {
  await connection.query(
    `UPDATE planning_idempotency SET result=$6::text::jsonb
      WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4 AND input_hash=$5`,
    [workspaceId, actorId, operation, key, inputHash, JSON.stringify(result)],
  );
}

function mapIntelligenceError(error: unknown): PlanningError {
  if (!(error instanceof IntelligenceError))
    return new PlanningError(
      "DEPENDENCY_UNAVAILABLE",
      "Audience service is unavailable. No Planning change was committed.",
      503,
    );
  if (error.code === "conflict")
    return new PlanningError(
      "VERSION_CONFLICT",
      "Audiences changed. Reload before continuing.",
      409,
    );
  if (error.code === "not_found")
    return new PlanningError("NOT_FOUND", "Audience not found.", 404);
  if (error.code === "validation")
    return new PlanningError(
      "INVALID_INPUT",
      "Audience changes are invalid.",
      422,
    );
  return new PlanningError(
    "DEPENDENCY_UNAVAILABLE",
    "Audience service is unavailable. No Planning change was committed.",
    503,
  );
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
function parsePolicyAccount(value: unknown, enabled: boolean) {
  if (value === undefined) return undefined;
  if (!enabled || !value || typeof value !== "object" || Array.isArray(value))
    throw new PlanningError(
      "INVALID_INPUT",
      "A current account is only used when enabling an approval preference.",
      422,
    );
  const account = value as Record<string, unknown>;
  assertFields(account, ["id", "version"]);
  if (
    typeof account.version !== "string" ||
    !/^[0-9a-f]{64}$/.test(account.version)
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "Choose a current account version.",
      422,
    );
  return {
    id: requireUuid(account.id, "accountId").toLowerCase(),
    version: account.version,
  };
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
function optionalSequence(
  query: URLSearchParams,
  field: "beforeSequence" | "afterSequence",
): number | undefined {
  const values = query.getAll(field);
  if (values.length === 0) return undefined;
  const sequence = Number(values[0]);
  if (
    values.length !== 1 ||
    !/^\d+$/u.test(values[0]) ||
    !Number.isSafeInteger(sequence) ||
    (field === "beforeSequence" && sequence === 0)
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "Invalid chat history position.",
      422,
    );
  return sequence;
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
  const references: Array<{
    kind: "organic" | "paid";
    id: string;
    sourceVersion: string;
  }> = value.map((entry) => {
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
      id: requireUuid(item.id, "accountId").toLowerCase(),
      sourceVersion: requiredText(item.sourceVersion, 120, "sourceVersion"),
    };
  });
  const keys = references
    .filter((item) => item.kind === "organic")
    .map((item) => `${item.kind}:${item.id}`);
  if (
    !references.some((item) => item.kind === "paid") &&
    new Set(keys).size !== keys.length
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "accountRefs must not contain duplicate accounts.",
      422,
      { accountRefs: ["Remove duplicate account references."] },
    );
  return references;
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
type PlanningCalendarCursorScope = Readonly<{
  actorId: string;
  workspaceId: string;
  month: string;
  timeZone: string;
  preferenceVersion: number;
  from: string;
  to: string;
}>;
function encodePlanningCalendarCursor(
  scope: PlanningCalendarCursorScope,
  ownerCursor: string,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      ...scope,
      kind: "planning-calendar-v1",
      ownerCursor,
      expiresAt: Date.now() + 3_600_000,
    }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${signCursor(payload)}`;
}
function decodePlanningCalendarCursor(
  value: string | null,
  scope: PlanningCalendarCursorScope,
): string | null {
  if (value === null) return null;
  try {
    if (value.length > 8192) throw new Error("CURSOR");
    const [payload, signature, extra] = value.split(".");
    if (!payload || !signature || extra !== undefined)
      throw new Error("CURSOR");
    const expected = Buffer.from(signCursor(payload), "base64url");
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new Error("CURSOR");
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (
      !parsed ||
      Object.keys(parsed).sort().join(",") !==
        "actorId,expiresAt,from,kind,month,ownerCursor,preferenceVersion,timeZone,to,workspaceId" ||
      parsed.kind !== "planning-calendar-v1" ||
      typeof parsed.ownerCursor !== "string" ||
      parsed.ownerCursor.length < 1 ||
      parsed.ownerCursor.length > 2048 ||
      typeof parsed.expiresAt !== "number" ||
      !Number.isFinite(parsed.expiresAt) ||
      parsed.expiresAt <= Date.now() ||
      Object.entries(scope).some(([key, value]) => parsed[key] !== value)
    )
      throw new Error("CURSOR");
    return parsed.ownerCursor;
  } catch (error) {
    if (
      error instanceof PlanningError &&
      error.code === "FOUNDATION_UNAVAILABLE"
    )
      throw error;
    throw new PlanningError(
      "INVALID_INPUT",
      "Cursor is invalid for this calendar month.",
      422,
    );
  }
}
function parsePlanningOwnerCursor(
  value: string,
  query: PublishingCalendarQuery,
) {
  try {
    return parsePublishingCalendarCursor(value, query);
  } catch {
    throw new PlanningError(
      "INVALID_INPUT",
      "Calendar source cursor is invalid.",
      422,
    );
  }
}
// Undated queue scope deliberately has no month or timezone dependency.
// Preserve both PostgreSQL timestamp strings; JS Date would erase microseconds.
function encodeReviewQueueCursor(
  workspaceId: string,
  actorId: string,
  view: ReviewQueueView,
  key: ReviewQueueKey,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      workspaceId,
      actorId,
      kind: "review-queue",
      view,
      ...key,
      expiresAt: Date.now() + 3_600_000,
    }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${signCursor(payload)}`;
}
function decodeReviewQueueCursor(
  value: string | null,
  workspaceId: string,
  actorId: string,
  view: ReviewQueueView,
): ReviewQueueKey | null {
  if (value === null) return null;
  try {
    if (value.length > 2048) throw new Error("CURSOR");
    const [payload, signature, extra] = value.split(".");
    if (!payload || !signature || extra !== undefined)
      throw new Error("CURSOR");
    const expected = Buffer.from(signCursor(payload), "base64url");
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new Error("CURSOR");
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (
      !parsed ||
      Object.keys(parsed).sort().join(",") !==
        "actorId,createdAt,expiresAt,id,kind,updatedAt,view,workspaceId" ||
      parsed.workspaceId !== workspaceId ||
      parsed.actorId !== actorId ||
      parsed.kind !== "review-queue" ||
      parsed.view !== view ||
      typeof parsed.expiresAt !== "number" ||
      !Number.isFinite(parsed.expiresAt) ||
      parsed.expiresAt <= Date.now()
    )
      throw new Error("CURSOR");
    for (const timestamp of [parsed.createdAt, parsed.updatedAt]) {
      if (
        typeof timestamp !== "string" ||
        !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/u.test(
          timestamp,
        ) ||
        !Number.isFinite(Date.parse(timestamp))
      )
        throw new Error("CURSOR");
    }
    return {
      id: requireUuid(parsed.id, "cursor"),
      createdAt: parsed.createdAt,
      updatedAt: parsed.updatedAt,
    };
  } catch {
    throw new PlanningError(
      "INVALID_INPUT",
      "Cursor is invalid for this review queue.",
      422,
    );
  }
}
function decodeCursor(
  value: string | null,
  workspaceId: string,
  kind: "campaigns" | "threads",
): { createdAt: Date; id: string } | null;
function decodeCursor(
  value: string | null,
  workspaceId: string,
  kind: `angles:${string}`,
): { createdAt: string; id: string } | null;
function decodeCursor(
  value: string | null,
  workspaceId: string,
  kind: CursorKind,
): { createdAt: Date | string; id: string } | null {
  if (value === null) return null;
  if (value.length > 1024)
    throw new PlanningError("INVALID_INPUT", "Cursor is invalid.", 422);
  try {
    const [payload, signature, extra] = value.split(".");
    if (!payload || !signature || extra !== undefined)
      throw new Error("CURSOR");
    const expected = signCursor(payload);
    const actualBytes = Buffer.from(signature, "base64url");
    const expectedBytes = Buffer.from(expected, "base64url");
    if (
      actualBytes.length !== expectedBytes.length ||
      !timingSafeEqual(actualBytes, expectedBytes)
    )
      throw new Error("CURSOR");
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    if (
      Object.keys(parsed).sort().join(",") !==
        "createdAt,expiresAt,id,kind,workspaceId" ||
      parsed.workspaceId !== workspaceId ||
      parsed.kind !== kind ||
      typeof parsed.createdAt !== "string" ||
      typeof parsed.expiresAt !== "number" ||
      parsed.expiresAt <= Date.now()
    )
      throw new Error("CURSOR");
    const id = requireUuid(parsed.id, "cursor");
    let createdAt: Date | string;
    if (kind.startsWith("angles:")) {
      // Keep PostgreSQL's exact microseconds. Date.toISOString() truncates to
      // milliseconds and can skip rows sharing a timestamp millisecond.
      if (
        !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/u.test(
          parsed.createdAt,
        ) ||
        !Number.isFinite(Date.parse(parsed.createdAt))
      )
        throw new Error("CURSOR");
      createdAt = parsed.createdAt;
    } else {
      const date = new Date(parsed.createdAt);
      if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString() !== parsed.createdAt
      )
        throw new Error("CURSOR");
      createdAt = date;
    }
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
  kind: CursorKind,
  ttlMs = 24 * 60 * 60 * 1000,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      workspaceId,
      kind,
      createdAt: kind.startsWith("angles:")
        ? createdAt instanceof Date
          ? createdAt.toISOString()
          : createdAt
        : new Date(createdAt).toISOString(),
      id,
      expiresAt: Date.now() + ttlMs,
    }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${signCursor(payload)}`;
}
type CursorKind = "campaigns" | "threads" | `angles:${string}`;
function signCursor(payload: string): string {
  const secret =
    process.env.PLANNING_CURSOR_SECRET ?? process.env.CLERK_SECRET_KEY;
  if (!secret || secret.length < 32)
    throw new PlanningError(
      "FOUNDATION_UNAVAILABLE",
      "Planning cursors are unavailable.",
      503,
    );
  return createHmac("sha256", secret)
    .update(`planning-cursor:v1:${payload}`)
    .digest("base64url");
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
function angleDto(row: Record<string, unknown>) {
  return {
    id: row.id,
    audienceId: row.audience_id,
    version: row.version,
    name: row.name,
    description: row.description,
    provenance: row.provenance,
    active: row.archived_at === null,
  };
}
function policyDto(
  row:
    | RelayPolicyRow
    | (Omit<RelayPolicyRow, "updated_at"> & { updated_at: null }),
) {
  return {
    workspaceId: row.workspace_id,
    place: row.place,
    enabled: row.enabled,
    dailyLimit: row.daily_limit,
    version: row.version,
    updatedAt: row.updated_at,
  };
}
