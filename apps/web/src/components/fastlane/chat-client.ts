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
export async function chatChanged(
  id: string,
  workspace: string,
  version: number,
  busy: boolean,
) {
  const response = await fetch(
    `/api/chats/${encodeURIComponent(id)}?workspace=${encodeURIComponent(workspace)}`,
    { method: "HEAD", cache: "no-store" },
  );
  if (!response.ok) throw new Error("Chat status is temporarily unavailable.");
  return (
    response.headers.get("X-Chat-Library") === "true" ||
    response.headers.get("X-Chat-Version") !== String(version) ||
    response.headers.get("X-Chat-Busy") !== String(busy)
  );
}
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
      title: text.replace(/^\/posts\s*/i, "").slice(0, 60),
      pending: text,
    }),
  });
type Migration = {
  promise: Promise<string | undefined>;
  isCurrent: () => boolean;
};
const migrations = new Map<string, Migration>();
export type PersonalChatGuard = { key: string; isCurrent: () => boolean };
export function migrateBrowserChats(
  userId: string,
  workspace: string,
  guard?: PersonalChatGuard,
) {
  return migrateBrowserChatsAttempt(userId, workspace, guard, true);
}
async function migrateBrowserChatsAttempt(
  userId: string,
  workspace: string,
  guard: PersonalChatGuard | undefined,
  retryRetired: boolean,
): Promise<string | undefined> {
  const scope = chatScope(userId, workspace);
  const owner = guard ? JSON.stringify([scope, guard.key]) : scope;
  const check = () => {
    if (guard && !guard.isCurrent())
      throw new DOMException("Personal chat scope changed.", "AbortError");
  };
  check();
  let pending = migrations.get(owner);
  if (!pending) {
    const promise = (async () => {
      check();
      let failed = false;
      for (const chat of readChats(scope)) {
        check();
        const marker = `${scope}:imported:${chat.id}`;
        try {
          if (localStorage.getItem(marker)) continue;
          check();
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
          check();
          localStorage.setItem(marker, "1");
        } catch {
          check();
          failed = true;
        }
      }
      return failed
        ? "Some browser chats couldn't be imported. They remain saved on this device."
        : undefined;
    })();
    const entry: Migration = {
      promise,
      isCurrent: guard?.isCurrent ?? (() => true),
    };
    migrations.set(owner, entry);
    const release = () => {
      if (migrations.get(owner) === entry) migrations.delete(owner);
    };
    // Per-chat storage markers suppress repeats; settled view guards need no cache.
    void promise.then(release, release);
    pending = entry;
  }
  try {
    const warning = await pending.promise;
    check();
    return warning;
  } catch (error) {
    check();
    if (
      retryRetired &&
      error instanceof DOMException &&
      error.name === "AbortError" &&
      !pending.isCurrent()
    ) {
      // A mounted successor may have joined the retired view's import. Wait
      // for that attempt, then retry once with this caller's current guard.
      if (migrations.get(owner) === pending) migrations.delete(owner);
      return migrateBrowserChatsAttempt(userId, workspace, guard, false);
    }
    throw error;
  }
}
