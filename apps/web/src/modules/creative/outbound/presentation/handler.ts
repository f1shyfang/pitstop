import "server-only";
import { z } from "zod";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  BoundedBodyError,
  readBoundedJson,
} from "@/modules/creative/presentation/http-utils";
import type { Slot, ValidationResult } from "../domain/model";
import {
  acceptanceEligibility,
  exportText,
  slotsForMode,
  validationIdentity,
} from "../domain/policies";
import { slotSchema } from "../domain/schemas";
import { outboundContentRepository } from "../infrastructure/content-repository";
import { withOutboundWorkspace } from "../infrastructure/identity";
import { outboundPersistence } from "../infrastructure/persistence";
import { outboundPage, outboundRequests as requestSchemas } from "./contracts";

registerAuditActions("creative", {
  outbound_changed: {
    targetType: "outbound",
    metadata: {
      operation: {
        kind: "enum",
        values: [
          "create",
          "revise",
          "confirm",
          "resolve",
          "adopt",
          "edit",
          "select",
          "accept",
          "delete",
          "export",
          "review",
          "generate",
        ],
      },
    },
  },
});
export type OutboundWorkflow = {
  validatorVersion: string;
  capabilities(tx: AppTx, context: WorkspaceContext): Promise<unknown>;
  contextReview(
    tx: AppTx,
    context: WorkspaceContext,
    id: string,
    expectedVersion: number,
  ): Promise<unknown>;
  validation(
    tx: AppTx,
    context: WorkspaceContext,
    draftId: string,
    slot: Slot,
    identity: unknown,
  ): Promise<unknown>;
  retry(
    tx: AppTx,
    context: WorkspaceContext,
    id: string,
    expectedCycle: number,
  ): Promise<unknown>;
  quote(
    tx: AppTx,
    context: WorkspaceContext,
    input: z.infer<typeof requestSchemas.quote>,
  ): Promise<unknown>;
  generation(
    tx: AppTx,
    context: WorkspaceContext,
    draftId: string,
    input: z.infer<typeof requestSchemas.generate>,
  ): Promise<unknown>;
  job(tx: AppTx, context: WorkspaceContext, id: string): Promise<unknown>;
  validationStatus(
    tx: AppTx,
    context: WorkspaceContext,
    id: string,
  ): Promise<unknown>;
};
function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Check the supplied fields.",
      400,
      Object.fromEntries(
        result.error.issues
          .slice(0, 10)
          .map((issue) => [issue.path.join(".") || "input", issue.message]),
      ),
    );
  return result.data;
}
function terminalReviewResult(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  return (
    ("status" in value && ["pass", "block"].includes(String(value.status))) ||
    ("state" in value && ["pass", "block"].includes(String(value.state)))
  );
}
export function createOutboundHandler(
  workflow: OutboundWorkflow,
  workspace = withOutboundWorkspace,
) {
  return async (
    request: Request,
    workspaceId: string,
    path: string[],
  ): Promise<Response> => {
    let terminalReview = false;
    const response = await identityRoute(async () => {
      parsed(z.uuid(), workspaceId);
      if (
        !path.length ||
        path.length > 5 ||
        (path.length > 3 &&
          !(path[0] === "drafts" && path[2] === "slots" && path.length === 5))
      )
        throw notFound();
      const [collection, id, action, rawSlot, slotAction] = path;
      const method = request.method;
      const changing = method !== "GET";
      let body: unknown;
      if (changing) {
        guardMutation(request, { maxBytes: 64_000 });
        try {
          body = await readBoundedJson(request, 64_000);
        } catch (error) {
          throw new IdentityError(
            "VALIDATION_ERROR",
            error instanceof BoundedBodyError
              ? "Request is too large."
              : "Use a valid JSON body.",
            error instanceof BoundedBodyError ? 413 : 400,
          );
        }
      }
      const input = <T>(schema: z.ZodType<T>) => parsed(schema, body);
      const page = () =>
        parsed(
          outboundPage,
          Object.fromEntries(new URL(request.url).searchParams),
        );
      return workspace(workspaceId, async (tx, context) => {
        const basic = outboundPersistence(tx, context);
        const content = outboundContentRepository(tx, context);
        const audit = async (
          operation:
            | "create"
            | "revise"
            | "confirm"
            | "resolve"
            | "adopt"
            | "edit"
            | "select"
            | "accept"
            | "delete"
            | "export"
            | "review"
            | "generate",
          targetId: string,
        ) =>
          appendAudit(tx, {
            workspaceId: context.workspaceId,
            actorUserId: context.actor.userId,
            actorKind: "user",
            action: "creative.outbound_changed",
            targetType: "outbound",
            targetId,
            metadata: { operation },
          });
        if (id) parsed(z.uuid(), id);
        if (
          collection === "capabilities" &&
          path.length === 1 &&
          method === "GET"
        )
          return workflow.capabilities(tx, context);
        if (collection === "briefs" && path.length <= 2) {
          if (method === "POST" && !id) {
            const value = input(requestSchemas.createBrief);
            const result = await basic.createBrief(
              value.requestKey,
              value.snapshot,
            );
            await audit("create", result.id);
            return result;
          }
          if (method === "GET" && id) return basic.readBrief(id);
          if (method === "GET" && !id) return basic.listBriefs(page());
          if (method === "PATCH" && id) {
            const value = input(requestSchemas.reviseBrief);
            const result = await basic.reviseBrief(
              id,
              value.expectedVersion,
              value.snapshot,
            );
            await audit("revise", id);
            return result;
          }
        }
        if (collection === "prospects" && path.length <= 2) {
          if (method === "POST" && !id) {
            const value = input(requestSchemas.createProspect);
            const result = await basic.createProspect(
              value.requestKey,
              value.snapshot,
            );
            await audit("create", result.id);
            return result;
          }
          if (method === "GET" && id) return basic.readProspect(id);
          if (method === "GET" && !id) return basic.listProspects(page());
          if (method === "PATCH" && id) {
            const value = input(requestSchemas.reviseProspect);
            const result = await basic.reviseProspect(
              id,
              value.expectedVersion,
              value.snapshot,
            );
            await audit("revise", id);
            return result;
          }
          if (method === "DELETE" && id) {
            const value = input(requestSchemas.delete);
            const result = await basic.purgeProspect(id, value.expectedVersion);
            await audit("delete", id);
            return result;
          }
        }
        if (collection === "contexts") {
          if (method === "POST" && !id) {
            const value = input(requestSchemas.context);
            const result = await content.createContext({
              ...value,
              reviewerVersion: workflow.validatorVersion,
            });
            await audit("create", result.id);
            return result;
          }
          if (method === "GET" && id && !action) return content.readContext(id);
          if (method === "POST" && id && action === "confirmations") {
            const value = input(requestSchemas.confirm);
            const current = await content.readContext(id);
            if (current.reviewerVersion !== workflow.validatorVersion)
              throw conflict(
                "Review this context with the current reviewer before confirming.",
              );
            const result = await content.confirmContext(
              id,
              value.expectedReviewVersion,
            );
            await audit("confirm", id);
            return result;
          }
          if (method === "POST" && id && action === "resolutions") {
            const value = input(requestSchemas.resolve);
            const result = await content.resolveContext(
              id,
              value.expectedReviewVersion,
              value.resolutions,
              value.requestKey,
            );
            await audit("resolve", id);
            return result;
          }
          if (method === "POST" && id && action === "reviews") {
            const value = input(requestSchemas.contextReview);
            const result = await workflow.contextReview(
              tx,
              context,
              id,
              value.expectedReviewVersion,
            );
            terminalReview = terminalReviewResult(result);
            await audit("review", id);
            return result;
          }
        }
        if (collection === "drafts") {
          if (method === "GET" && !id) {
            const value = page();
            return content.listDrafts(value);
          }
          if (method === "POST" && !id) {
            const value = input(requestSchemas.draft);
            const captured = await content.readContext(value.contextId);
            if (captured.prospectId !== value.prospectId)
              throw new IdentityError(
                "VALIDATION_ERROR",
                "Context belongs to another prospect.",
                400,
                { contextId: "Choose a context for this prospect." },
              );
            if (
              captured.confirmedReviewVersion !== value.confirmedReviewVersion
            )
              throw conflict("Confirm the current context first.");
            const result = await content.createDraft(
              value.requestKey,
              value.contextId,
              value.mode,
            );
            await audit("create", result.id);
            return result;
          }
          if (id && method === "GET" && !action) {
            const draft = await content.readDraft(id);
            const captured = await content.readContext(draft.contextId);
            const eligibility: Partial<Record<Slot, unknown>> = {};
            for (const slot of slotsForMode(draft.mode)) {
              try {
                const identity = validationIdentity(
                  draft,
                  captured,
                  slot,
                  workflow.validatorVersion,
                );
                const validation =
                  (await content.readValidation(identity)) ?? undefined;
                const warningIds =
                  validation?.findings
                    .filter((finding) => finding.severity === "advisory")
                    .map((finding) => finding.id) ?? [];
                eligibility[slot] = {
                  ...acceptanceEligibility(
                    draft,
                    captured,
                    slot,
                    workflow.validatorVersion,
                    validation,
                    draft.acceptances[slot]?.acknowledgedWarningIds ?? [],
                  ),
                  canAcceptWithAcknowledgements: acceptanceEligibility(
                    draft,
                    captured,
                    slot,
                    workflow.validatorVersion,
                    validation,
                    warningIds,
                  ).eligible,
                  warningIds,
                };
              } catch {
                eligibility[slot] = {
                  eligible: false,
                  reasons: ["Select a message and confirm context."],
                };
              }
            }
            return { draft, context: captured, eligibility };
          }
          if (id && method === "DELETE" && !action) {
            const value = input(requestSchemas.delete);
            const result = await content.purgeDraft(id, value.expectedVersion);
            await audit("delete", id);
            return result;
          }
          if (id && method === "PATCH" && action === "context") {
            const value = input(requestSchemas.adopt);
            const captured = await content.readContext(value.contextId);
            if (
              captured.confirmedReviewVersion !== value.confirmedReviewVersion
            )
              throw conflict("Confirm the current context first.");
            const result = await content.adoptContext(
              id,
              value.contextId,
              value.expectedVersion,
            );
            await audit("adopt", id);
            return result;
          }
          if (id && method === "GET" && action === "history") {
            const value = page();
            return content.listHistory(id, value);
          }
          if (id && method === "POST" && action === "generations") {
            const value = input(requestSchemas.generate);
            const result = await workflow.generation(tx, context, id, value);
            await audit("generate", id);
            return result;
          }
          if (id && method === "POST" && action === "exports") {
            const value = input(requestSchemas.export);
            const draft = await content.readDraft(id);
            if (draft.version !== value.expectedVersion) throw conflict();
            const captured = await content.readContext(draft.contextId);
            const validations: Partial<Record<Slot, ValidationResult>> = {};
            const requestedSlots =
              value.scope === "step" && value.step
                ? [value.step]
                : value.scope === "selected_note"
                  ? ["note" as const]
                  : slotsForMode(draft.mode);
            for (const slot of requestedSlots) {
              try {
                const identity = validationIdentity(
                  draft,
                  captured,
                  slot,
                  workflow.validatorVersion,
                );
                const result = await content.readValidation(identity);
                if (result) validations[slot] = result;
              } catch {
                throw conflict(
                  "Select and validate the current revisions before exporting.",
                );
              }
            }
            try {
              const text = exportText(
                draft,
                captured,
                workflow.validatorVersion,
                validations,
                value.scope,
                value.step,
              );
              await audit("export", id);
              return { text };
            } catch {
              throw conflict(
                "Review and accept the current revisions before exporting.",
              );
            }
          }
          if (
            id &&
            action === "slots" &&
            rawSlot &&
            slotAction &&
            method === "POST"
          ) {
            const slot = parsed(slotSchema, rawSlot);
            if (slotAction === "revisions") {
              const value = input(requestSchemas.edit);
              const result = await content.saveTextRevision(
                id,
                slot,
                value.text,
                value.expectedVersion,
                value.candidateId,
              );
              await audit("edit", id);
              return result;
            }
            if (slotAction === "selection") {
              const value = input(requestSchemas.select);
              const result = await content.selectTextRevision(
                id,
                value.revisionId,
                value.expectedVersion,
                slot,
              );
              await audit("select", id);
              return result;
            }
            if (slotAction === "validations") {
              const value = input(requestSchemas.review);
              const result = await workflow.validation(
                tx,
                context,
                id,
                slot,
                value.identity,
              );
              terminalReview = terminalReviewResult(result);
              await audit("review", id);
              return result;
            }
            if (slotAction === "acceptances") {
              const value = input(requestSchemas.accept);
              const validation = await content.readValidation(value.identity);
              if (
                !validation ||
                validation.id !== value.validationId ||
                value.identity.draftId !== id ||
                value.identity.slot !== slot
              )
                throw conflict("Validation is unavailable or stale.");
              const result = await content.acceptTextRevision({
                draftId: id,
                slot,
                validation,
                acknowledgedWarningIds: value.acknowledgedWarningIds,
                activeValidatorVersion: workflow.validatorVersion,
                expectedVersion: value.expectedVersion,
              });
              await audit("accept", id);
              return result;
            }
          }
        }
        if (collection === "generation-quotes" && method === "POST" && !id)
          return workflow.quote(tx, context, input(requestSchemas.quote));
        if (collection === "jobs" && id && method === "GET" && !action)
          return workflow.job(tx, context, id);
        if (collection === "validations" && id) {
          if (method === "GET" && !action)
            return workflow.validationStatus(tx, context, id);
          if (method === "POST" && action === "retries") {
            const value = input(requestSchemas.retry);
            return workflow.retry(tx, context, id, value.expectedCycle);
          }
        }
        throw notFound();
      });
    })(request);
    if (!response.ok) return response;
    const last = path.at(-1);
    const status = terminalReview
      ? 200
      : request.method === "POST" &&
          ["generations", "reviews", "validations", "retries"].includes(
            last ?? "",
          )
        ? 202
        : request.method === "POST" &&
            (["briefs", "prospects", "contexts", "drafts"].includes(
              last ?? "",
            ) ||
              last === "resolutions" ||
              last === "revisions")
          ? 201
          : 200;
    return new Response(response.body, { status, headers: response.headers });
  };
}
