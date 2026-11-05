import { z } from "zod";
import { authorizeLibraryHistory, type ChatLibrary } from "./library";
import { ChatError, historySchema, workspaceSchema } from "./model";
import type { ChatRepository } from "./repository";

export async function readChatJson(request: Request) {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (reader)
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 256000) {
        await reader.cancel();
        throw new ChatError(
          413,
          "This conversation is too long. Start a new chat.",
        );
      }
      chunks.push(value);
    }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new ChatError(400, "Invalid chat request.");
  }
}
export function checkOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin)
    throw new ChatError(403, "Chat requests must come from this app.");
}
export function chatErrorResponse(error: unknown) {
  return new Response(
    error instanceof ChatError
      ? error.message
      : "Chat history is temporarily unavailable. Please try again.",
    {
      status: error instanceof ChatError ? error.status : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
const createSchema = z.object({
  workspace: workspaceSchema,
  id: z.uuid(),
  title: z.string().trim().min(1).max(100),
  messages: historySchema.default([]),
  pending: z.string().trim().min(1).max(12000).optional(),
});
export function createHistoryHandler(deps: {
  user: () => Promise<string | null>;
  repository: () => ChatRepository;
  library?: ChatLibrary;
}) {
  return async (request: Request, id?: string) => {
    try {
      const userId = await deps.user();
      if (!userId) throw new ChatError(401, "Sign in to access chat history.");
      if (request.method === "POST") {
        checkOrigin(request);
        const input = createSchema.safeParse(await readChatJson(request));
        if (!input.success) throw new ChatError(400, "Invalid chat history.");
        const { workspace, ...chat } = input.data;
        const saved = await deps
          .repository()
          .create({ userId, workspace }, chat);
        const visible = deps.library
          ? {
              ...saved,
              messages: await authorizeLibraryHistory(
                userId,
                saved.messages,
                deps.library,
              ),
            }
          : saved;
        return Response.json(visible, {
          status: 201,
          headers: { "Cache-Control": "no-store" },
        });
      }
      const workspace = workspaceSchema.safeParse(
        new URL(request.url).searchParams.get("workspace"),
      );
      if (!workspace.success || (id && !z.uuid().safeParse(id).success))
        throw new ChatError(400, "Invalid chat or workspace.");
      const scope = { userId, workspace: workspace.data };
      const repository = deps.repository();
      if (request.method === "HEAD" && id) {
        const status = await repository.status(scope, id);
        if (!status) throw new ChatError(404, "Chat unavailable.");
        return new Response(null, {
          headers: {
            "Cache-Control": "no-store",
            "X-Chat-Version": String(status.version),
            "X-Chat-Busy": String(status.busy),
            "X-Chat-Library": String(status.hasLibrary),
          },
        });
      }
      const result = id
        ? await repository.get(scope, id)
        : await repository.list(scope);
      if (!result) throw new ChatError(404, "Chat unavailable.");
      const visible =
        id && deps.library
          ? {
              ...result,
              messages: await authorizeLibraryHistory(
                userId,
                (result as import("./model").SavedChat).messages,
                deps.library,
              ),
            }
          : result;
      return Response.json(visible, {
        headers: { "Cache-Control": "no-store" },
      });
    } catch (error) {
      return chatErrorResponse(error);
    }
  };
}
