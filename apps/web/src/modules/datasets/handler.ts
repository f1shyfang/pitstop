import { randomUUID } from "node:crypto";
import { DatasetError, filterSchema, id, roles } from "@repo/datasets";
import {
  corpusStats,
  correctPostAnalysis,
  type DatasetService,
  getPostAnalysis,
  librarySearch,
  listAnalysisJobs,
  queueAnalysis,
  resolveDuplicate,
  updateMembership,
} from "@repo/datasets-infrastructure";
import { z } from "zod";

export function createDatasetHandler(deps: {
  service: () => DatasetService;
  user: () => Promise<string | null>;
}) {
  return async (request: Request, path: string[]) => {
    const requestId = randomUUID();
    try {
      const user = await deps.user();
      if (!user)
        throw new DatasetError(
          "UNAUTHENTICATED",
          401,
          "Sign in to access datasets.",
        );
      if (!["GET", "HEAD"].includes(request.method)) {
        const origin = request.headers.get("origin");
        if (!origin || origin !== new URL(request.url).origin)
          throw new DatasetError(
            "INVALID_ORIGIN",
            403,
            "Mutation origin must match this application.",
          );
      }
      const s = deps.service(),
        url = new URL(request.url),
        [kind, resource, action] = path;
      const workspace = () => id.parse(url.searchParams.get("workspaceId"));
      const json = async () => {
        if (Number(request.headers.get("content-length") ?? 0) > 1024 * 1024)
          throw new DatasetError(
            "REQUEST_TOO_LARGE",
            413,
            "Request body too large.",
          );
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = request.body?.getReader();
        if (reader)
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.length;
            if (size > 1024 * 1024) {
              await reader.cancel();
              throw new DatasetError(
                "REQUEST_TOO_LARGE",
                413,
                "Request body too large.",
              );
            }
            chunks.push(chunk.value);
          }
        try {
          return JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          throw new DatasetError("INVALID_JSON", 400, "Expected a JSON body.");
        }
      };
      const key = () => request.headers.get("idempotency-key") ?? "";
      let result: unknown;
      let status = 200;
      if (resource && !["memberships"].includes(kind)) id.parse(resource);
      if (request.method === "GET") {
        if (kind === "workspaces") result = { items: await s.workspaces(user) };
        else if (kind === "library")
          result = await librarySearch(
            s,
            user,
            {
              workspaceId: workspace(),
              query: url.searchParams.get("query") ?? "",
              mode: z
                .enum(["keyword", "semantic", "hybrid"])
                .parse(url.searchParams.get("mode") ?? "keyword"),
              funnel: url.searchParams.get("funnel") ?? undefined,
              contentTypes: url.searchParams.get("contentTypes") ?? undefined,
              topic: url.searchParams.get("topic") ?? undefined,
              audience: url.searchParams.get("audience") ?? undefined,
              hook: url.searchParams.get("hook") ?? undefined,
              format: url.searchParams.get("format") ?? undefined,
              tone: url.searchParams.get("tone") ?? undefined,
              narrative: url.searchParams.get("narrative") ?? undefined,
              emotion: url.searchParams.get("emotion") ?? undefined,
              cta: url.searchParams.get("cta") ?? undefined,
              persuasion: url.searchParams.get("persuasion") ?? undefined,
              page: Number(url.searchParams.get("page") ?? 1),
              pageSize: Number(url.searchParams.get("pageSize") ?? 20),
            },
            request.signal,
          );
        else if (kind === "posts" && resource && action === "analysis")
          result = await getPostAnalysis(s, user, resource);
        else if (kind === "analysis-jobs" && !resource)
          result = await listAnalysisJobs(s, user, workspace());
        else if (kind === "corpora" && !resource) {
          const workspaceId = workspace();
          const sources = await s.readScope(
            user,
            workspaceId,
            "consumer",
            (db) =>
              db.query(
                "SELECT id FROM dataset_recordings WHERE workspace_id=$1 AND deleted_at IS NULL AND metadata->>'kind'='jsonl-corpus' ORDER BY created_at,id",
                [workspaceId],
              ),
          );
          result = {
            items: await Promise.all(
              sources.map((source) =>
                corpusStats(s, user, workspaceId, String(source.id)),
              ),
            ),
          };
        } else if (
          (kind === "recordings" && resource && action === "evidence") ||
          (kind === "exports" && resource && action === "download")
        ) {
          const out = await s.stream(
            user,
            kind === "exports" ? "export" : "evidence",
            resource,
            request.headers.get("range"),
            url.searchParams.get("frameId") ?? undefined,
          );
          const headers: Record<string, string> = {
            "Content-Type": out.type,
            "Cache-Control": "private, no-store",
            "Accept-Ranges": "bytes",
            "Content-Length": String(
              out.range ? out.range.end - out.range.start + 1 : out.size,
            ),
            "X-Content-Type-Options": "nosniff",
          };
          if (out.range)
            headers["Content-Range"] =
              `bytes ${out.range.start}-${out.range.end}/${out.size}`;
          if (kind === "exports")
            headers["Content-Disposition"] =
              `attachment; filename="dataset-${resource}.${out.type.startsWith("text/csv") ? "csv" : "jsonl"}"`;
          return new Response(out.body, {
            status: out.range ? 206 : 200,
            headers,
          });
        } else if (kind === "recordings" && resource)
          result = await s.recordingDetail(user, resource);
        else if (kind === "posts" && resource)
          result = await s.postDetail(user, resource);
        else if (["recordings", "posts", "exports"].includes(kind) && !resource)
          result = await s.list(
            user,
            workspace(),
            kind as "recordings" | "posts" | "exports",
            url.searchParams.get("cursor") ?? undefined,
          );
        else if (kind === "jobs" && resource) {
          const [job] = await s.db.query(
            "SELECT id,workspace_id,stage,status,result,error,attempt FROM dataset_jobs WHERE id=$1",
            [resource],
          );
          if (!job) throw new DatasetError("NOT_FOUND", 404, "Job not found.");
          await s.authorize(s.db, user, job.workspace_id as string, "curator");
          result = job;
        } else if (kind === "exports" && resource) {
          const [out] = await s.db.query(
            "SELECT id,workspace_id,requester_id,status,format,created_at,expires_at FROM dataset_exports WHERE id=$1",
            [resource],
          );
          if (!out)
            throw new DatasetError("NOT_FOUND", 404, "Export not found.");
          const role = await s.authorize(
            s.db,
            user,
            out.workspace_id as string,
            "consumer",
          );
          if (out.requester_id !== user && role !== "administrator")
            throw new DatasetError("NOT_FOUND", 404, "Export not found.");
          result = {
            ...out,
            downloadUrl: `/api/datasets/exports/${resource}/download`,
          };
        } else if (kind === "memberships") {
          const w = workspace();
          await s.authorize(s.db, user, w, "administrator");
          result = {
            items: await s.db.query(
              "SELECT user_id,role,enabled,version FROM dataset_memberships WHERE workspace_id=$1 ORDER BY user_id",
              [w],
            ),
          };
        } else throw new DatasetError("NOT_FOUND", 404, "Endpoint not found.");
      } else if (request.method === "POST") {
        if (kind === "recordings" && !resource) {
          result = await s.createRecording(user, await json(), key());
          status = 201;
        } else if (kind === "recordings" && resource && action === "upload-url")
          result = await s.uploadUrl(user, resource);
        else if (kind === "recordings" && resource && action === "complete") {
          result = await s.complete(user, resource);
          status = 202;
        } else if (
          kind === "recordings" &&
          resource &&
          (action === "cancel" || action === "reprocess")
        ) {
          const d = z
            .strictObject({
              expectedGeneration: z.number().int().positive(),
              stage: z
                .enum(["validate", "sample", "extract", "classify"])
                .optional(),
            })
            .parse(await json());
          if (action === "reprocess" && !d.stage)
            throw new DatasetError(
              "STAGE_REQUIRED",
              422,
              "Choose a processing stage.",
            );
          result = await s.control(
            user,
            resource,
            d.expectedGeneration,
            action === "reprocess" ? d.stage : undefined,
          );
          status = 202;
        } else if (kind === "posts" && resource && action === "review")
          result = await s.review(user, resource, await json());
        else if (kind === "search") result = await s.search(user, await json());
        else if (kind === "analyses" && !resource) {
          const d = z
            .strictObject({
              workspaceId: id,
              postIds: z.array(id).max(500).optional(),
            })
            .parse(await json());
          result = await queueAnalysis(s, user, d);
          status = 202;
        } else if (kind === "answers" && !resource)
          result = await s.answer(user, await json(), request.signal);
        else if (kind === "exports") {
          const d = z
            .strictObject({
              workspaceId: id,
              format: z.enum(["csv", "jsonl"]),
              filters: filterSchema.default({}),
            })
            .parse(await json());
          result = await s.createExport(user, d, key());
          status = 202;
        } else if (
          kind === "duplicate-candidates" &&
          resource &&
          action === "resolve"
        ) {
          const d = z
            .strictObject({
              decision: z.enum(["distinct", "merge"]),
              canonicalPostId: id.optional(),
              expectedLeftRevision: id,
              expectedRightRevision: id,
              reason: z.string().min(1).max(2000),
            })
            .parse(await json());
          result = await resolveDuplicate(s, user, resource, d);
        } else throw new DatasetError("NOT_FOUND", 404, "Endpoint not found.");
      } else if (request.method === "PATCH" && kind === "posts" && resource)
        result =
          action === "analysis"
            ? await correctPostAnalysis(s, user, resource, await json())
            : await s.patch(user, resource, await json());
      else if (
        request.method === "PUT" &&
        kind === "recordings" &&
        resource &&
        action === "upload"
      ) {
        if (!request.body)
          throw new DatasetError("EMPTY_UPLOAD", 400, "Upload body required.");
        result = await s.receive(user, resource, request.body);
      } else if (
        request.method === "PUT" &&
        kind === "recordings" &&
        resource &&
        action === "permissions"
      ) {
        const d = z
          .strictObject({
            expectedVersion: z.number().int().positive(),
            permissions: z.unknown(),
            reason: z.string().min(1).max(2000),
          })
          .parse(await json());
        result = await s.permissions(user, resource, d);
      } else if (
        request.method === "PUT" &&
        kind === "memberships" &&
        resource
      ) {
        const d = z
          .strictObject({
            expectedVersion: z.number().int().nonnegative(),
            role: z.enum(roles),
            enabled: z.boolean(),
          })
          .parse(await json());
        if (!/^user_[\w]+$/.test(resource))
          throw new DatasetError(
            "INVALID_USER",
            400,
            "Expected a Clerk user ID.",
          );
        result = await updateMembership(s, user, workspace(), resource, d);
      } else if (
        request.method === "DELETE" &&
        resource &&
        (kind === "recordings" || kind === "posts")
      ) {
        result = await s.remove(user, kind, resource);
        status = 202;
      } else
        throw new DatasetError(
          "METHOD_NOT_ALLOWED",
          405,
          "Unsupported dataset operation.",
        );
      return Response.json(
        { ...(result as object), requestId },
        { status, headers: { "Cache-Control": "private, no-store" } },
      );
    } catch (error) {
      const known = error instanceof DatasetError;
      return Response.json(
        {
          error: {
            code: known
              ? error.code
              : error instanceof z.ZodError
                ? "VALIDATION_FAILED"
                : "INTERNAL_ERROR",
            message: known
              ? error.message
              : error instanceof z.ZodError
                ? "Invalid dataset request or structured data."
                : "Dataset operation failed.",
            retryable: known ? error.retryable : false,
            requestId,
          },
        },
        {
          status: known
            ? error.status
            : error instanceof z.ZodError
              ? 400
              : 500,
          headers: { "Cache-Control": "private, no-store" },
        },
      );
    }
  };
}
