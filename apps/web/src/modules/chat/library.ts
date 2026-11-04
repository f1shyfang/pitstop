import type { DatasetAnswer } from "@repo/datasets";
import type { UIMessage } from "ai";

export type LibraryReply = {
  workspaceId: string;
  workspaceName: string;
  purpose?: "answer" | "draft";
  reusedSources?: boolean;
  answer: DatasetAnswer;
};
export function libraryReply(message: UIMessage): LibraryReply | undefined {
  const part = message.parts.find((part) => part.type === "data-library");
  if (!part || !("data" in part)) return;
  const data = part.data as LibraryReply;
  if (
    typeof data?.workspaceId === "string" &&
    Array.isArray(data.answer?.sources) &&
    Array.isArray(data.answer?.statements)
  )
    return data;
}
export function libraryQuestion(text: string) {
  if (/^\/posts(?:\s|$)/i.test(text))
    return text.replace(/^\/posts\s*/i, "").trim();
  if (
    /\b(?:search|find|use|from|in)\b[\s\S]{0,60}\bpost library\b|\b233 posts\b|\b(?:search|find|look up|show|summarize|compare)\b[\s\S]{0,120}\b(?:posts?|tweets?)\b/i.test(
      text,
    )
  )
    return text.trim();
  return null;
}
export type ChatLibraryResult =
  | { kind: "general"; text: string }
  | { kind: "library"; reply: LibraryReply };
export interface ChatLibrary {
  respond?(
    user: string,
    messages: UIMessage[],
    signal: AbortSignal,
  ): Promise<ChatLibraryResult | undefined>;
  answer(
    user: string,
    question: string,
    signal: AbortSignal,
  ): Promise<LibraryReply>;
  read(user: string, reply: LibraryReply): Promise<LibraryReply>;
}
export async function authorizeLibraryHistory(
  user: string,
  messages: UIMessage[],
  library: ChatLibrary,
): Promise<UIMessage[]> {
  return Promise.all(
    messages.map(async (message) => {
      const reply = libraryReply(message);
      if (!reply) return message;
      try {
        return {
          ...message,
          parts: [
            {
              type: "data-library" as const,
              data: await library.read(user, reply),
            },
          ],
        };
      } catch {
        return {
          ...message,
          parts: [
            {
              type: "text" as const,
              text: "This post library answer is no longer available. Its sources or your access have changed.",
            },
          ],
        };
      }
    }),
  );
}

export function storedLibraryMessages(messages: UIMessage[]): UIMessage[] {
  return messages.flatMap<UIMessage>((message) => {
    const reply = libraryReply(message);
    return reply
      ? {
          ...message,
          parts: [
            {
              type: "data-library",
              data: {
                ...reply,
                answer: {
                  ...reply.answer,
                  sources: reply.answer.sources.map((source) => ({
                    ...source,
                    author: null,
                    body: "",
                  })),
                },
              },
            },
          ],
        }
      : (() => {
          const text = message.parts
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join("");
          return text
            ? [
                {
                  id: message.id,
                  role: message.role,
                  parts: [{ type: "text" as const, text }],
                },
              ]
            : [];
        })();
  });
}
