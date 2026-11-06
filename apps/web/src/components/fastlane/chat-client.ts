import type { ChatSummary, SavedChat } from "@/modules/chat/model";
import { chatScope, readChats } from "./chat-storage";

export const chatUpdatedEvent = "slowlane:chats-updated";
export function notifyChatsChanged() {
  window.dispatchEvent(new Event(chatUpdatedEvent));
}
export async function chatFetch<T>(
  url: string,
  options?: RequestInit,
): Promise<T> {
  const response = await fetch(url, {
    ...options,
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...options?.headers },
  });
  if (!response.ok)
    throw new Error(
      (await response.text()) || "Chat history is temporarily unavailable.",
    );
  return response.json() as Promise<T>;
}
export const loadChat = (id: string, workspace: string) =>
  chatFetch<SavedChat>(
    `/api/chats/${encodeURIComponent(id)}?workspace=${encodeURIComponent(workspace)}`,
  );
export const listChats = (workspace: string) =>
  chatFetch<ChatSummary[]>(
    `/api/chats?workspace=${encodeURIComponent(workspace)}`,
  );
export const createChat = (workspace: string, text: string) =>
  chatFetch<SavedChat>("/api/chats", {
    method: "POST",
    body: JSON.stringify({
      workspace,
      id: crypto.randomUUID(),
      title: text
        .replace(/^\/posts\s*/i, "")
        .replace(/^Find reference X posts for:\s*/i, "")
        .slice(0, 60),
      pending: text,
    }),
  });
const migrations = new Map<string, Promise<string | undefined>>();
export function migrateBrowserChats(userId: string, workspace: string) {
  const scope = chatScope(userId, workspace);
  let pending = migrations.get(scope);
  if (!pending) {
    pending = (async () => {
      let failed = false;
      for (const chat of readChats(scope)) {
        const marker = `${scope}:imported:${chat.id}`;
        try {
          if (localStorage.getItem(marker)) continue;
          await chatFetch("/api/chats", {
            method: "POST",
            body: JSON.stringify({
              id: chat.id,
              title: chat.title.slice(0, 100),
              messages: chat.messages,
              pending: chat.pending,
              workspace,
            }),
          });
          localStorage.setItem(marker, "1");
        } catch {
          failed = true;
        }
      }
      return failed
        ? "Some browser chats couldn't be imported. They remain saved on this device."
        : undefined;
    })();
    migrations.set(scope, pending);
    void pending.then((warning) => {
      if (warning) migrations.delete(scope);
    });
  }
  return pending;
}
