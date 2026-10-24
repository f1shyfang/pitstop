import { z } from "zod";
import { addCompetitor, type CompetitorInput } from "../application/commands";
import { executeIdempotently } from "../application/idempotency";
import type { TrustedWorkspace } from "../application/ports";
import { IntelligenceError } from "../domain/errors";
import type {
  AppTxExecutor,
  IntelligenceRepository,
} from "../infrastructure/drizzle-repository";
import { failure, strictJson, success, toFailure } from "./http";

export type IntelligenceActor = {
  userId: string;
  clerkUserId: string;
  sessionId: string;
};
export interface IntelligenceRuntime {
  requireActor(request: Request): Promise<IntelligenceActor>;
  withWorkspace<T>(
    actor: IntelligenceActor,
    workspaceId: string,
    required: "member" | "owner",
    run: (context: TrustedWorkspace, tx: AppTxExecutor) => Promise<T>,
  ): Promise<T>;
  guardMutation(request: Request): void;
  repository: IntelligenceRepository;
  idempotencySecret?: string;
}

const competitorInput = z
  .object({
    name: z.string().trim().min(1).max(160),
    website: z.string().max(2048).nullable().optional(),
    description: z.string().max(4000).optional(),
  })
  .strict();
const patchInput = competitorInput
  .partial()
  .extend({ expectedVersion: z.number().int().positive() })
  .strict();
const audienceInput = z
  .object({
    expectedSetVersion: z.number().int().positive(),
    items: z
      .array(
        z
          .object({
            id: z.string().uuid().optional(),
            clientRowKey: z.string().min(1).max(128).optional(),
            name: z.string().trim().min(1).max(160),
            description: z.string().max(4000).optional(),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();
const evidenceInput = z
  .object({
    excerpt: z.string().trim().min(1).max(10_000),
    referenceUrl: z.string().max(2048).nullable().optional(),
    observedAt: z.string().datetime().nullable().optional(),
  })
  .strict();
const evidencePatch = evidenceInput
  .extend({ expectedVersion: z.number().int().positive() })
  .strict();
const insightSource = z
  .object({
    evidenceId: z.string().uuid(),
    revision: z.number().int().positive(),
  })
  .strict();
const insightInput = z
  .object({
    kind: z.enum(["customer", "trend"]),
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(10_000),
    sources: z.array(insightSource).min(1).max(100),
  })
  .strict();
const insightPatch = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("accept"),
      expectedVersion: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      action: z.literal("archive"),
      expectedVersion: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      action: z.literal("edit"),
      expectedVersion: z.number().int().positive(),
      title: z.string().trim().min(1).max(200),
      body: z.string().trim().min(1).max(10_000),
      sources: z.array(insightSource).min(1).max(100),
    })
    .strict(),
]);

function requestId(request: Request) {
  return (
    request.headers.get("x-request-id")?.slice(0, 128) || crypto.randomUUID()
  );
}
function idempotencyKey(request: Request) {
  const key = request.headers.get("idempotency-key");
  if (!key)
    throw new IntelligenceError("validation", "idempotency_key_required");
  return key;
}

async function authenticated<T>(
  runtime: IntelligenceRuntime | null,
  request: Request,
  workspaceId: string,
  required: "member" | "owner",
  work: (
    context: TrustedWorkspace,
    tx: AppTxExecutor,
    actor: IntelligenceActor,
  ) => Promise<T>,
  status = 200,
) {
  const rid = requestId(request);
  if (!runtime)
    return failure(
      "PROVIDER_UNAVAILABLE",
      "Intelligence workspace access is not configured.",
      rid,
      503,
    );
  try {
    if (request.method !== "GET") runtime.guardMutation(request);
    const actor = await runtime.requireActor(request);
    const data = await runtime.withWorkspace(
      actor,
      workspaceId,
      required,
      (context, tx) => work(context, tx, actor),
    );
    return success(data, rid, status);
  } catch (error) {
    return toFailure(error, rid);
  }
}

export function createIntelligenceHandlers(
  runtime: IntelligenceRuntime | null,
) {
  const repo = runtime?.repository;
  return {
    async listCompetitors(request: Request, workspaceId: string) {
      return authenticated(
        runtime,
        request,
        workspaceId,
        "member",
        async (ctx, tx) => {
          await repo?.lockWorkspace(ctx.workspaceId, tx);
          return repo ? repo.listCompetitors(ctx.workspaceId, tx) : [];
        },
      );
    },
    async createCompetitor(request: Request, workspaceId: string) {
      let input: CompetitorInput;
      try {
        input = await strictJson(request, competitorInput);
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor) => {
          if (!repo || !runtime?.idempotencySecret)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          const key = idempotencyKey(request);
          const receiptStore = createReceiptStore(repo, tx);
          return executeIdempotently({
            store: receiptStore,
            key: {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: "competitor.create",
              key,
            },
            body: input,
            digestKey: runtime.idempotencySecret,
            execute: async (innerTx) => {
              const row = await addCompetitor(
                repoTransaction(repo, innerTx),
                ctx,
                input,
              );
              return {
                result: row,
                receiptMetadata: {
                  id: row.id,
                  version: row.version,
                  outcome: "created",
                },
              };
            },
            saveSources: async (innerTx, receiptKey, sources) =>
              repo.saveReceiptSources(innerTx, receiptKey, sources),
            replay: async (innerTx, metadata) =>
              repo.getCompetitor(innerTx, ctx.workspaceId, String(metadata.id)),
          });
        },
        201,
      );
    },
    async updateCompetitor(
      request: Request,
      workspaceId: string,
      competitorId: string,
    ) {
      let input: z.infer<typeof patchInput>;
      try {
        input = await strictJson(request, patchInput);
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor) => {
          if (!repo || !runtime?.idempotencySecret)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          const key = idempotencyKey(request);
          const { expectedVersion, ...patch } = input;
          const receiptStore = createReceiptStore(repo, tx);
          return executeIdempotently({
            store: receiptStore,
            key: {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: "competitor.update",
              key,
            },
            body: { competitorId, ...input },
            digestKey: runtime.idempotencySecret,
            execute: async (innerTx) => ({
              result: await repo.patchCompetitor(
                innerTx,
                ctx.workspaceId,
                competitorId,
                expectedVersion,
                patch,
              ),
              receiptMetadata: {
                id: competitorId,
                version: expectedVersion + 1,
                outcome: "updated",
              },
            }),
            saveSources: async (innerTx, receiptKey, sources) =>
              repo.saveReceiptSources(innerTx, receiptKey, sources),
            replay: async (innerTx, metadata) =>
              repo.getCompetitor(innerTx, ctx.workspaceId, String(metadata.id)),
          });
        },
      );
    },
    async archiveCompetitor(
      request: Request,
      workspaceId: string,
      competitorId: string,
    ) {
      let body: { expectedVersion: number };
      try {
        body = await strictJson(
          request,
          z.object({ expectedVersion: z.number().int().positive() }).strict(),
        );
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor) => {
          if (!repo || !runtime?.idempotencySecret)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          const key = idempotencyKey(request);
          const receiptStore = createReceiptStore(repo, tx);
          return executeIdempotently({
            store: receiptStore,
            key: {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: "competitor.archive",
              key,
            },
            body: { competitorId, ...body },
            digestKey: runtime.idempotencySecret,
            execute: async (innerTx) => ({
              result: await repo.archiveCompetitor(
                innerTx,
                ctx.workspaceId,
                competitorId,
                body.expectedVersion,
              ),
              receiptMetadata: {
                id: competitorId,
                version: body.expectedVersion + 1,
                outcome: "archived",
              },
            }),
            saveSources: async (innerTx, receiptKey, sources) =>
              repo.saveReceiptSources(innerTx, receiptKey, sources),
            replay: async (_innerTx, metadata) => metadata,
          });
        },
      );
    },
    async audiences(request: Request, workspaceId: string) {
      if (request.method === "GET")
        return authenticated(
          runtime,
          request,
          workspaceId,
          "member",
          async (ctx, tx) => {
            await repo?.lockWorkspace(ctx.workspaceId, tx);
            return repo
              ? repo.listAudiences(tx, ctx.workspaceId)
              : { setVersion: 1, items: [] };
          },
        );
      let body: z.infer<typeof audienceInput>;
      try {
        body = await strictJson(request, audienceInput);
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor) => {
          if (!repo || !runtime?.idempotencySecret)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          const key = idempotencyKey(request);
          const receiptStore = createReceiptStore(repo, tx);
          return executeIdempotently({
            store: receiptStore,
            key: {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: "audiences.replace",
              key,
            },
            body,
            digestKey: runtime.idempotencySecret,
            execute: async (innerTx) => {
              const saved = await repo.replaceAudiences(
                innerTx,
                ctx.workspaceId,
                body.expectedSetVersion,
                body.items,
              );
              return {
                result: saved,
                receiptMetadata: {
                  setVersion: saved.setVersion,
                  audiences: saved.items.map(({ id, version }) => ({
                    id,
                    version,
                  })),
                },
              };
            },
            saveSources: async (innerTx, receiptKey, sources) =>
              repo.saveReceiptSources(innerTx, receiptKey, sources),
            replay: async (innerTx) =>
              repo.listAudiences(innerTx, ctx.workspaceId),
          });
        },
      );
    },
    async evidence(request: Request, workspaceId: string, evidenceId?: string) {
      if (request.method === "GET")
        return authenticated(
          runtime,
          request,
          workspaceId,
          "member",
          async (ctx, tx) => {
            await repo?.lockWorkspace(ctx.workspaceId, tx);
            return repo
              ? evidenceId
                ? repo.getEvidence(tx, ctx.workspaceId, evidenceId)
                : repo.listEvidence(tx, ctx.workspaceId)
              : [];
          },
        );
      if (request.method === "POST") {
        let input: z.infer<typeof evidenceInput>;
        try {
          input = await strictJson(request, evidenceInput);
        } catch (error) {
          return toFailure(error, requestId(request));
        }
        return authenticated(
          runtime,
          request,
          workspaceId,
          "owner",
          async (ctx, tx, actor) => {
            if (!repo || !runtime?.idempotencySecret)
              throw new IntelligenceError(
                "unavailable",
                "intelligence_composition_incomplete",
              );
            const key = idempotencyKey(request);
            const receiptStore = createReceiptStore(repo, tx);
            return executeIdempotently({
              store: receiptStore,
              key: {
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                operation: "evidence.create",
                key,
              },
              body: input,
              digestKey: runtime.idempotencySecret,
              execute: async (innerTx) => {
                const saved = await repo.createManualEvidence(
                  innerTx,
                  ctx.workspaceId,
                  input,
                );
                return {
                  result: saved,
                  receiptMetadata: {
                    id: saved.id,
                    version: saved.version,
                    outcome: "created",
                  },
                  receiptSources: [saved.id],
                };
              },
              saveSources: async (innerTx, receiptKey, sources) =>
                repo.saveReceiptSources(innerTx, receiptKey, sources),
              replay: async (innerTx, metadata) =>
                repo.getEvidence(innerTx, ctx.workspaceId, String(metadata.id)),
            });
          },
          201,
        );
      }
      if (!evidenceId)
        return failure("NOT_FOUND", "Not found.", requestId(request), 404);
      if (request.method === "PATCH") {
        let input: z.infer<typeof evidencePatch>;
        try {
          input = await strictJson(request, evidencePatch);
        } catch (error) {
          return toFailure(error, requestId(request));
        }
        return authenticated(
          runtime,
          request,
          workspaceId,
          "owner",
          async (ctx, tx, actor) => {
            if (!repo || !runtime?.idempotencySecret)
              throw new IntelligenceError(
                "unavailable",
                "intelligence_composition_incomplete",
              );
            const key = idempotencyKey(request);
            const { expectedVersion, ...content } = input;
            return executeIdempotently({
              store: createReceiptStore(repo, tx),
              key: {
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                operation: "evidence.correct",
                key,
              },
              body: { evidenceId, ...input },
              digestKey: runtime.idempotencySecret,
              execute: async (innerTx) => {
                const saved = await repo.correctManualEvidence(
                  innerTx,
                  ctx.workspaceId,
                  evidenceId,
                  expectedVersion,
                  content,
                );
                return {
                  result: saved,
                  receiptMetadata: {
                    id: evidenceId,
                    version: saved.version,
                    outcome: "updated",
                  },
                  receiptSources: [evidenceId],
                };
              },
              saveSources: async (innerTx, receiptKey, sources) =>
                repo.saveReceiptSources(innerTx, receiptKey, sources),
              replay: async (innerTx) =>
                repo.getEvidence(innerTx, ctx.workspaceId, evidenceId),
            });
          },
        );
      }
      if (request.method === "DELETE") {
        let body: { expectedVersion: number };
        try {
          body = await strictJson(
            request,
            z.object({ expectedVersion: z.number().int().positive() }).strict(),
          );
        } catch (error) {
          return toFailure(error, requestId(request));
        }
        return authenticated(
          runtime,
          request,
          workspaceId,
          "owner",
          async (ctx, tx, actor) => {
            if (!repo || !runtime?.idempotencySecret)
              throw new IntelligenceError(
                "unavailable",
                "intelligence_composition_incomplete",
              );
            const key = idempotencyKey(request);
            return executeIdempotently({
              store: createReceiptStore(repo, tx),
              key: {
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                operation: "evidence.redact",
                key,
              },
              body: { evidenceId, ...body },
              digestKey: runtime.idempotencySecret,
              execute: async (innerTx) => {
                await repo.scrubEvidence(innerTx, ctx.workspaceId, evidenceId);
                return {
                  result: { id: evidenceId, redacted: true },
                  receiptMetadata: {
                    id: evidenceId,
                    version: body.expectedVersion + 1,
                    outcome: "archived",
                  },
                };
              },
              saveSources: async (innerTx, receiptKey, sources) =>
                repo.saveReceiptSources(innerTx, receiptKey, sources),
              replay: async (_innerTx, metadata) => metadata,
            });
          },
        );
      }
      return failure("NOT_FOUND", "Not found.", requestId(request), 404);
    },
    async insights(request: Request, workspaceId: string, insightId?: string) {
      if (request.method === "GET")
        return authenticated(
          runtime,
          request,
          workspaceId,
          "member",
          async (ctx, tx) => {
            await repo?.lockWorkspace(ctx.workspaceId, tx);
            return repo
              ? insightId
                ? repo.getInsight(tx, ctx.workspaceId, insightId)
                : repo.listInsights(tx, ctx.workspaceId)
              : [];
          },
        );
      if (request.method === "POST") {
        let input: z.infer<typeof insightInput>;
        try {
          input = await strictJson(request, insightInput);
        } catch (error) {
          return toFailure(error, requestId(request));
        }
        return authenticated(
          runtime,
          request,
          workspaceId,
          "owner",
          async (ctx, tx, actor) => {
            if (!repo || !runtime?.idempotencySecret)
              throw new IntelligenceError(
                "unavailable",
                "intelligence_composition_incomplete",
              );
            const key = idempotencyKey(request);
            return executeIdempotently({
              store: createReceiptStore(repo, tx),
              key: {
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                operation: "insight.create",
                key,
              },
              body: input,
              digestKey: runtime.idempotencySecret,
              execute: async (innerTx) => {
                const saved = await repo.createManualInsight(
                  innerTx,
                  ctx.workspaceId,
                  input,
                );
                return {
                  result: saved,
                  receiptMetadata: {
                    id: saved.id,
                    version: saved.version,
                    outcome: "created",
                  },
                  receiptSources: input.sources.map(
                    (source) => source.evidenceId,
                  ),
                };
              },
              saveSources: async (innerTx, receiptKey, sources) =>
                repo.saveReceiptSources(innerTx, receiptKey, sources),
              replay: async (innerTx, metadata) =>
                repo.getInsight(innerTx, ctx.workspaceId, String(metadata.id)),
            });
          },
          201,
        );
      }
      if (!insightId)
        return failure("NOT_FOUND", "Not found.", requestId(request), 404);
      let input: z.infer<typeof insightPatch>;
      try {
        input = await strictJson(request, insightPatch);
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor) => {
          if (!repo || !runtime?.idempotencySecret)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          const key = idempotencyKey(request);
          const { action, expectedVersion, ...fields } = input;
          const sources =
            "sources" in fields
              ? fields.sources.map((source) => source.evidenceId)
              : [];
          return executeIdempotently({
            store: createReceiptStore(repo, tx),
            key: {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: `insight.${action}`,
              key,
            },
            body: { insightId, ...input },
            digestKey: runtime.idempotencySecret,
            execute: async (innerTx) => {
              const saved =
                action === "accept"
                  ? await repo.acceptInsight(
                      innerTx,
                      ctx.workspaceId,
                      insightId,
                      expectedVersion,
                    )
                  : action === "archive"
                    ? await repo.archiveInsight(
                        innerTx,
                        ctx.workspaceId,
                        insightId,
                        expectedVersion,
                      )
                    : await repo.updateManualInsight(
                        innerTx,
                        ctx.workspaceId,
                        insightId,
                        expectedVersion,
                        fields as {
                          title: string;
                          body: string;
                          sources: Array<{
                            evidenceId: string;
                            revision: number;
                          }>;
                        },
                      );
              return {
                result: saved,
                receiptMetadata: {
                  id: insightId,
                  version: expectedVersion + 1,
                  outcome: action === "archive" ? "archived" : "updated",
                },
                receiptSources: sources,
              };
            },
            saveSources: async (innerTx, receiptKey, sourceIds) =>
              repo.saveReceiptSources(innerTx, receiptKey, sourceIds),
            replay: async (innerTx, metadata) =>
              action === "archive"
                ? metadata
                : repo.getInsight(innerTx, ctx.workspaceId, insightId),
          });
        },
      );
    },
  };
}

function repoTransaction(repo: IntelligenceRepository, tx: AppTxExecutor) {
  return Object.assign(Object.create(repo) as IntelligenceRepository, {
    lockWorkspace: (workspaceId: string) => repo.lockWorkspace(workspaceId, tx),
    listCompetitors: (workspaceId: string) =>
      repo.listCompetitors(workspaceId, tx),
    insertCompetitor: (
      workspaceId: string,
      row: Parameters<IntelligenceRepository["insertCompetitor"]>[1],
    ) => repo.insertCompetitor(workspaceId, row, tx),
  });
}

function createReceiptStore(repo: IntelligenceRepository, tx: AppTxExecutor) {
  return {
    withWorkspaceFence: async <T>(
      _workspaceId: string,
      fn: (innerTx: AppTxExecutor) => Promise<T>,
    ) => fn(tx),
    lockReceiptScope: (
      _tx: AppTxExecutor,
      key: Parameters<IntelligenceRepository["lockReceiptScope"]>[1],
    ) => repo.lockReceiptScope(tx, key),
    findReceipt: (
      _tx: AppTxExecutor,
      key: Parameters<IntelligenceRepository["findReceipt"]>[1],
      now: Date,
    ) => repo.findReceipt(tx, key, now),
    saveReceipt: (
      _tx: AppTxExecutor,
      receipt: Parameters<IntelligenceRepository["saveReceipt"]>[1],
    ) => repo.saveReceipt(tx, receipt),
  };
}
