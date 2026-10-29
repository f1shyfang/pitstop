// Read-only compatibility for importing chats saved before database persistence.
import type { UIMessage } from "ai";

export type LegacyChat = {
  id: string;
  title: string;
  messages: UIMessage[];
  updatedAt: number;
  pending?: string;
};
export function chatScope(userId: string, workspace: string) {
  return `slowlane:chats:v1:${userId}:${workspace}`;
}
export function readChats(scope: string): LegacyChat[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(scope) || "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(
      (chat): chat is LegacyChat =>
        chat &&
        typeof chat.id === "string" &&
        typeof chat.title === "string" &&
        typeof chat.updatedAt === "number" &&
        Array.isArray(chat.messages) &&
        (chat.pending === undefined || typeof chat.pending === "string") &&
        chat.messages.every(
          (m: UIMessage) =>
            m &&
            typeof m.id === "string" &&
            (m.role === "user" || m.role === "assistant") &&
            Array.isArray(m.parts) &&
            m.parts.every(
              (p) => p && p.type === "text" && typeof p.text === "string",
            ),
        ),
    );
  } catch {
    return [];
  }
}
